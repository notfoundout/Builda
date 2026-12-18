import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createReadStream, createWriteStream } from 'node:fs';
import { access, link, mkdir, mkdtemp, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { createPool, PostgresStore } from '../src/store/postgres.mjs';
import { replay, dayAt } from '../builda-engine.mjs';

const execFileAsync=promisify(execFile);
const FORMAT='builda-full-postgres-v1';
const FORMAT_VERSION=1;
const AAD=Buffer.from(FORMAT);
const REQUIRED_TABLES=[
  'builda_ledger_heads','builda_events','builda_schema_migrations',
  'builda_carts','builda_cart_lines','builda_orders','builda_order_lines',
  'builda_inventory_reservations','builda_cart_actions','builda_order_actions',
  'builda_notification_outbox','builda_application_schema_migrations',
];

function required(name) {
  const value=process.env[name]?.trim();
  if(!value) throw new Error('Missing required environment variable: '+name);
  return value;
}
function keyFromEnv() {
  const value=required('BUILDA_BACKUP_KEY');
  if(!/^[a-f0-9]{64}$/i.test(value)) throw new Error('BUILDA_BACKUP_KEY must be 32 random bytes encoded as 64 hexadecimal characters.');
  return Buffer.from(value,'hex');
}
function ledgerKeyFromEnv() {
  const value=required('BUILDA_LEDGER_KEY');
  if(!/^[a-f0-9]{64}$/i.test(value)) throw new Error('BUILDA_LEDGER_KEY must be 32 random bytes encoded as 64 hexadecimal characters.');
  return value;
}
function parsedDatabaseUrl(value) {
  const url=new URL(value);
  if(!['postgres:','postgresql:'].includes(url.protocol)||!url.hostname||!url.pathname.slice(1))
    throw new Error('A valid PostgreSQL DATABASE_URL is required.');
  return url;
}
function connectionArgs(value) {
  const url=parsedDatabaseUrl(value);
  const args=['--host='+url.hostname,'--port='+(url.port||'5432')];
  if(url.username) args.push('--username='+decodeURIComponent(url.username));
  args.push('--dbname='+decodeURIComponent(url.pathname.slice(1)));
  return {args,env:{
    ...process.env,
    ...(url.password?{PGPASSWORD:decodeURIComponent(url.password)}:{}),
    ...(url.searchParams.get('sslmode')?{PGSSLMODE:url.searchParams.get('sslmode')}:{})
  }};
}
function databaseFingerprint(value) {
  const url=parsedDatabaseUrl(value);
  return createHash('sha256').update([
    url.hostname.toLowerCase(),url.port||'5432',decodeURIComponent(url.pathname.slice(1))
  ].join('|')).digest('hex');
}
async function run(program,args,env) {
  try { return await execFileAsync(program,args,{env,maxBuffer:8*1024*1024}); }
  catch(error) {
    const code=Number.isInteger(error.code)?error.code:'unknown';
    const firstError=String(error.stderr??'').split('\n').find(line=>/error:|fatal:/i.test(line))??'';
    const safeDetail=firstError.replace(/postgres(?:ql)?:\/\/[^\s]+/gi,'[redacted connection]')
      .replace(/(password\s*[=:]\s*)[^\s]+/gi,'$1[redacted]').slice(0,500);
    throw new Error(program+' failed (exit '+code+'). '+(safeDetail||'Check PostgreSQL client compatibility and database connectivity.'));
  }
}
async function runStreamingProcess(program,args,env,{input,output,key,iv,authTag}={}) {
  const child=spawn(program,args,{env,stdio:[input?'pipe':'ignore',output?'pipe':'ignore','pipe']});
  let stderr='';
  child.stderr.on('data',chunk=>{if(stderr.length<2048) stderr+=chunk.toString();});
  const exited=new Promise((resolve,reject)=>{
    child.once('error',reject);
    child.once('close',code=>resolve(code));
  });
  exited.catch(()=>{});
  try {
    if(output) {
      const nonce=randomBytes(12);
      const cipher=createCipheriv('aes-256-gcm',key,nonce);
      cipher.setAAD(AAD);
      await pipeline(child.stdout,cipher,createWriteStream(output,{flags:'wx',mode:0o600}));
      const code=await exited;
      if(code!==0) throw new Error(program+' failed (exit '+code+'). '+safeProcessError(stderr));
      return {iv:nonce.toString('hex'),authTag:cipher.getAuthTag().toString('hex')};
    }
    if(!/^[a-f0-9]{24}$/i.test(iv??'')||!/^[a-f0-9]{32}$/i.test(authTag??''))
      throw new Error('Backup encryption metadata is invalid.');
    const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(iv,'hex'));
    decipher.setAAD(AAD);
    decipher.setAuthTag(Buffer.from(authTag,'hex'));
    await pipeline(createReadStream(input),decipher,child.stdin);
    const code=await exited;
    if(code!==0) throw new Error(program+' failed (exit '+code+'). '+safeProcessError(stderr));
    return true;
  } catch(error) {
    child.kill('SIGTERM');
    await exited.catch(()=>{});
    if(output) await unlink(output).catch(()=>{});
    throw error;
  }
}
function safeProcessError(stderr) {
  const firstError=String(stderr??'').split('\n').find(line=>/error:|fatal:/i.test(line))??'';
  const safeDetail=firstError.replace(/postgres(?:ql)?:\/\/[^\s]+/gi,'[redacted connection]')
    .replace(/(password\s*[=:]\s*)[^\s]+/gi,'$1[redacted]').slice(0,500);
  return safeDetail||'Check PostgreSQL client compatibility and database connectivity.';
}
async function hashFile(file) {
  const hash=createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
function manifestMac(manifest,key) {
  const {hmac,...unsigned}=manifest;
  const macKey=createHmac('sha256',key).update('builda-backup-manifest-v1').digest();
  return createHmac('sha256',macKey).update(JSON.stringify(unsigned)).digest('hex');
}
async function encryptFile(source,destination,key) {
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(AAD);
  await pipeline(createReadStream(source),cipher,createWriteStream(destination,{flags:'wx',mode:0o600}));
  return {iv:iv.toString('hex'),authTag:cipher.getAuthTag().toString('hex')};
}
async function decryptFile(source,destination,key,ivHex,tagHex) {
  if(!/^[a-f0-9]{24}$/i.test(ivHex)||!/^[a-f0-9]{32}$/i.test(tagHex))
    throw new Error('Backup encryption metadata is invalid.');
  const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(ivHex,'hex'));
  decipher.setAAD(AAD);
  decipher.setAuthTag(Buffer.from(tagHex,'hex'));
  await pipeline(createReadStream(source),decipher,createWriteStream(destination,{flags:'wx',mode:0o600}));
}
function jsonSafe(value) {
  if(typeof value==='bigint') return value.toString();
  if(value===undefined) return null;
  if(typeof value==='number'&&!Number.isFinite(value)) return null;
  if(Array.isArray(value)) return value.map(jsonSafe);
  if(value&&typeof value==='object') {
    return Object.fromEntries(Object.keys(value).sort().map(key=>[key,jsonSafe(value[key])]));
  }
  return value;
}
function stableHash(value) {
  return createHash('sha256').update(JSON.stringify(jsonSafe(value))).digest('hex');
}
async function databaseSchema(client) {
  const tables=await client.query(`SELECT c.relname FROM pg_class c
    JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p')
    ORDER BY c.relname`);
  const names=tables.rows.map(row=>row.relname);
  const missing=REQUIRED_TABLES.filter(name=>!names.includes(name));
  if(missing.length) throw new Error('Full database backup requires completed Builda migrations. Missing tables: '+missing.join(', '));
  const ledger=await client.query('SELECT version FROM builda_schema_migrations ORDER BY version');
  const app=await client.query('SELECT version FROM builda_application_schema_migrations ORDER BY version');
  const schemaVersions={
    ledger:ledger.rows.map(row=>Number(row.version)),
    application:app.rows.map(row=>Number(row.version)),
  };
  if(JSON.stringify(schemaVersions.ledger)!==JSON.stringify([1])||
      JSON.stringify(schemaVersions.application)!==JSON.stringify([1,2]))
    throw new Error('Database schema migration versions are incomplete or unsupported by this application revision.');
  return {names,schemaVersions};
}
async function captureSnapshot(client,store,asOfDate) {
  const {names,schemaVersions}=await databaseSchema(client);
  const tableCounts={};
  for(const name of REQUIRED_TABLES) {
    const count=await client.query('SELECT COUNT(*)::text AS count FROM '+name);
    tableCounts[name]=Number(count.rows[0].count);
  }
  const owners=(await client.query('SELECT owner_id,revision FROM builda_ledger_heads ORDER BY owner_id')).rows;
  const ownerSnapshots=[];
  for(const owner of owners) {
    const ownerId=owner.owner_id;
    const rows=await store.events(ownerId,client);
    const revision=Number(owner.revision);
    if(rows.length!==revision) throw new Error('Ledger revision mismatch during backup for an owner.');
    const state=replay(rows,asOfDate);
    const orders=(await client.query(`SELECT status,COUNT(*)::text AS count FROM builda_orders
      WHERE owner_id=$1 GROUP BY status ORDER BY status`,[ownerId])).rows;
    const reservations=(await client.query(`SELECT order_id,product_id,quantity_nanograms::text AS quantity
      FROM builda_inventory_reservations WHERE owner_id=$1 AND status='active'
      ORDER BY order_id,product_id`,[ownerId])).rows;
    const orderRows=(await client.query(`SELECT id,customer_id,customer_name,status,payment_status,total_cents::text,
      expires_at::text,idempotency_key,sale_event_ids::text FROM builda_orders
      WHERE owner_id=$1 ORDER BY id`,[ownerId])).rows;
    const orderIds=orderRows.map(row=>row.id);
    const orderLines=orderIds.length?(await client.query(`SELECT order_id,line_no,product_id,product_name,
      category_id,category_name,attributes::text,quantity::text,unit,quantity_nanograms::text,
      unit_price_cents::text,line_total_cents::text,pricing_snapshot::text
      FROM builda_order_lines WHERE order_id=ANY($1::uuid[]) ORDER BY order_id,line_no`,[orderIds])).rows:[];
    const carts=(await client.query(`SELECT customer_id,updated_at::text FROM builda_carts
      WHERE owner_id=$1 ORDER BY customer_id`,[ownerId])).rows;
    const cartLines=(await client.query(`SELECT customer_id,product_id,quantity::text,unit FROM builda_cart_lines
      WHERE owner_id=$1 ORDER BY customer_id,product_id`,[ownerId])).rows;
    const cartActions=(await client.query(`SELECT update_key,customer_id,action FROM builda_cart_actions
      WHERE owner_id=$1 ORDER BY update_key`,[ownerId])).rows;
    const orderActions=(await client.query(`SELECT update_key,order_id,action FROM builda_order_actions
      WHERE owner_id=$1 ORDER BY update_key`,[ownerId])).rows;
    const notifications=(await client.query(`SELECT notification_key,order_id,recipient_role,kind,payload::text,
      status,attempts,max_attempts,next_attempt_at::text,lease_until::text,failure_code,delivered_at::text
      FROM builda_notification_outbox WHERE owner_id=$1 ORDER BY notification_key`,[ownerId])).rows;
    const inventory=(state.products??[]).map(p=>({
      id:p.id,weight:p.weight,cost:p.cost,inventoryUnit:p.inventoryUnit??'g',
      active:p.active,categoryId:p.categoryId,attributes:p.attributes??{},pricing:p.pricing??null
    })).sort((a,b)=>String(a.id).localeCompare(String(b.id)));
    const customerBalances=(state.customers??[]).map(c=>({
      id:c.id,creditBalance:c.creditBalance??null,stamps:c.stamps??null,
      rewardsEarned:c.rewardsEarned??null,rewardsIssued:c.rewardsIssued??null
    })).sort((a,b)=>String(a.id).localeCompare(String(b.id)));
    const credits=[...(state.customerCredits??[])].sort((a,b)=>String(a.id).localeCompare(String(b.id)));
    const loyalty={
      stamps:state.loyaltyStamps??[],entitlements:state.loyaltyEntitlements??[],
      exceptions:state.loyaltyExceptions??[],adjustments:state.loyaltyAdjustments??[],rewardValue:state.rewardValue??null
    };
    ownerSnapshots.push({
      ownerFingerprint:stableHash(ownerId),
      revision,
      ledgerEventsHash:stableHash(rows),
      productCount:inventory.length,
      customerCount:customerBalances.length,
      inventoryHash:stableHash(inventory),
      lotProvenanceHash:stableHash(state.batches??[]),
      customerBalancesHash:stableHash(customerBalances),
      customerCreditsHash:stableHash(credits),
      loyaltyStateHash:stableHash(loyalty),
      activeReservationsHash:stableHash(reservations),
      orderStatesHash:stableHash(orders),
      orderRecordsHash:stableHash(orderRows),
      orderLineSnapshotsHash:stableHash(orderLines),
      cartsHash:stableHash({carts,cartLines}),
      idempotencyHash:stableHash({cartActions,orderActions}),
      notificationStateHash:stableHash(notifications),
      customerCreditLiability:state.summary?.customerCreditLiability??null,
      loyaltyRewardPayable:state.summary?.loyaltyRewardPayable??null,
      financialSummaryHash:stableHash(state.summary??null),
    });
  }
  return {schemaVersions,tableCounts,owners:ownerSnapshots};
}
async function serverMajor(pool) {
  const r=await pool.query("SELECT current_setting('server_version_num')::integer AS version");
  return Math.floor(Number(r.rows[0].version)/10000);
}
async function postgresTool(name,major) {
  const versioned='/usr/lib/postgresql/'+major+'/bin/'+name;
  try { await access(versioned); return versioned; } catch {}
  const suffixed=name+'-'+major;
  try { await execFileAsync(suffixed,['--version'],{env:process.env}); return suffixed; } catch {}
  return name;
}
function clientMajor(version) {
  const match=String(version).match(/\(PostgreSQL\)\s+(\d+)/i);
  return match?Number(match[1]):null;
}
async function ensureEmptyDatabase(pool) {
  const result=await pool.query(`SELECT COUNT(*)::integer AS count FROM pg_class c
    JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname NOT IN ('pg_catalog','information_schema')
      AND c.relkind IN ('r','p','S','v','m','f')`);
  if(result.rows[0].count!==0) throw new Error('Restore target is not empty. Restore only into a separate, empty PostgreSQL database.');
}
async function createDatabaseBackup({databaseUrl=required('DATABASE_URL'),outputPath,backupKey=keyFromEnv(),ledgerKey=ledgerKeyFromEnv()}={}) {
  if(!outputPath) throw new Error('Specify an output path for the encrypted database backup.');
  const absolute=path.resolve(outputPath);
  const directory=path.dirname(absolute);
  await mkdir(directory,{recursive:true});
  try { await access(absolute); throw new Error('Backup output already exists; refusing to overwrite it.'); } catch(error) { if(error.code!=='ENOENT') throw error; }
  const manifestPath=absolute+'.manifest.json';
  try { await access(manifestPath); throw new Error('Backup manifest already exists; refusing to overwrite it.'); } catch(error) { if(error.code!=='ENOENT') throw error; }
  const temporary=await mkdtemp(path.join(directory,'.builda-backup-'));
  const encryptedPath=path.join(temporary,'database.dump.enc');
  let pool;
  let client;
  let backupPublished=false;
  try {
    pool=await createPool(databaseUrl);
    const major=await serverMajor(pool);
    const pgDump=await postgresTool('pg_dump',major);
    const pgDumpVersion=(await run(pgDump,['--version'],process.env)).stdout.trim();
    if(clientMajor(pgDumpVersion)!==major)
      throw new Error('pg_dump major version must match PostgreSQL '+major+'. Install the matching PostgreSQL client package.');
    client=await pool.connect();
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const snapshot=(await client.query('SELECT pg_export_snapshot() AS id')).rows[0].id;
    const {args,env}=connectionArgs(databaseUrl);
    const encryption=await runStreamingProcess(pgDump,[...args,'--format=custom','--no-owner','--no-acl','--lock-wait-timeout=30s','--snapshot='+snapshot],env,{output:encryptedPath,key:backupKey});
    const asOfDate=dayAt(Date.now());
    const store=new PostgresStore(pool,ledgerKey);
    const snapshotData=await captureSnapshot(client,store,asOfDate);
    await client.query('COMMIT');
    const encryptedStat=await stat(encryptedPath);
    if(encryptedStat.size===0) throw new Error('PostgreSQL produced an empty backup archive.');
    const manifest={
      format:FORMAT,formatVersion:FORMAT_VERSION,createdAt:new Date().toISOString(),
      asOfDate,sourceDatabaseFingerprint:databaseFingerprint(databaseUrl),
      postgresMajor:major,pgDumpVersion,
      encryptedFile:path.basename(absolute),encryptedBytes:encryptedStat.size,
      ciphertextSha256:await hashFile(encryptedPath),encryption,
      ...snapshotData,
    };
    manifest.hmac=manifestMac(manifest,backupKey);
    const manifestTemp=path.join(temporary,'manifest.json');
    await writeFile(manifestTemp,JSON.stringify(manifest,null,2)+'\n',{mode:0o600,flag:'wx'});
    await link(encryptedPath,absolute);
    backupPublished=true;
    try { await link(manifestTemp,manifestPath); }
    catch(error) { await unlink(absolute).catch(()=>{}); backupPublished=false; throw error; }
    return {backupPath:absolute,manifestPath,encryptedBytes:manifest.encryptedBytes,owners:manifest.owners.length,tableCounts:manifest.tableCounts};
  } catch(error) {
    if(client) await client.query('ROLLBACK').catch(()=>{});
    if(backupPublished) await unlink(absolute).catch(()=>{});
    throw error;
  } finally {
    client?.release();
    await pool?.end();
    await rm(temporary,{recursive:true,force:true});
  }
}
async function restoreDatabaseBackup({databaseUrl=required('RESTORE_DATABASE_URL'),backupPath,manifestPath=backupPath+'.manifest.json',backupKey=keyFromEnv(),ledgerKey=ledgerKeyFromEnv()}={}) {
  if(!backupPath) throw new Error('Specify the encrypted backup file to restore.');
  const manifest=JSON.parse(await readFile(manifestPath,'utf8'));
  if(manifest.format!==FORMAT||manifest.formatVersion!==FORMAT_VERSION||!Array.isArray(manifest.owners)||!manifest.tableCounts)
    throw new Error('Backup format is unsupported or incomplete.');
  const expectedMac=manifestMac(manifest,backupKey);
  if(typeof manifest.hmac!=='string'||! /^[a-f0-9]{64}$/i.test(manifest.hmac)||
      !timingSafeEqual(Buffer.from(manifest.hmac,'hex'),Buffer.from(expectedMac,'hex')))
    throw new Error('Backup manifest authentication failed.');
  if(JSON.stringify(manifest.schemaVersions?.ledger)!==JSON.stringify([1])||
      JSON.stringify(manifest.schemaVersions?.application)!==JSON.stringify([1,2]))
    throw new Error('Backup schema migration versions are unsupported by this application revision.');
  if(databaseFingerprint(databaseUrl)===manifest.sourceDatabaseFingerprint)
    throw new Error('Restore target resolves to the source database. A separate database is required.');
  if(await hashFile(backupPath)!==manifest.ciphertextSha256)
    throw new Error('Backup integrity check failed: encrypted archive checksum mismatch.');
  const pool=await createPool(databaseUrl);
  try {
    await ensureEmptyDatabase(pool);
    const major=await serverMajor(pool);
    if(major!==manifest.postgresMajor)
      throw new Error('PostgreSQL major version mismatch. Restore requires PostgreSQL '+manifest.postgresMajor+'.');
    const pgRestore=await postgresTool('pg_restore',major);
    const pgRestoreVersion=(await run(pgRestore,['--version'],process.env)).stdout.trim();
    if(clientMajor(pgRestoreVersion)!==major)
      throw new Error('pg_restore major version must match PostgreSQL '+major+'. Install the matching PostgreSQL client package.');
    const {args,env}=connectionArgs(databaseUrl);
    await runStreamingProcess(pgRestore,['--list'],env,{
      input:backupPath,key:backupKey,iv:manifest.encryption?.iv,authTag:manifest.encryption?.authTag
    });
    await runStreamingProcess(pgRestore,[...args,'--exit-on-error','--single-transaction','--no-owner','--no-acl'],env,{
      input:backupPath,key:backupKey,iv:manifest.encryption?.iv,authTag:manifest.encryption?.authTag
    });
    const store=new PostgresStore(pool,ledgerKey);
    const client=await pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const restored=await captureSnapshot(client,store,manifest.asOfDate);
      await client.query('COMMIT');
      if(JSON.stringify(restored.schemaVersions)!==JSON.stringify(manifest.schemaVersions))
        throw new Error('Restored database schema versions do not match the backup manifest.');
      if(JSON.stringify(restored.tableCounts)!==JSON.stringify(manifest.tableCounts))
        throw new Error('Restored database table counts do not match the backup manifest.');
      if(JSON.stringify(restored.owners)!==JSON.stringify(manifest.owners))
        throw new Error('Restored ledger, inventory, reservation, order, customer-credit, loyalty, or financial integrity checks do not match the backup.');
      return {restored:true,owners:restored.owners.length,tableCounts:restored.tableCounts};
    } finally { client.release(); }
  } catch(error) {
    throw error;
  } finally {
    await pool.end();
  }
}
export { createDatabaseBackup, restoreDatabaseBackup, encryptFile, decryptFile, databaseFingerprint, captureSnapshot, manifestMac, runStreamingProcess };

if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const [operation,...args]=process.argv.slice(2);
  if(operation==='backup') {
    const outputPath=args[0]??('builda-'+new Date().toISOString().replace(/[:.]/g,'-')+'.dump.enc');
    const result=await createDatabaseBackup({outputPath});
    process.stdout.write(JSON.stringify(result,null,2)+'\n');
  } else if(operation==='restore') {
    if(!args[0]) throw new Error('Usage: node scripts/database-backup.mjs restore <backup.dump.enc> [manifest.json]');
    const result=await restoreDatabaseBackup({backupPath:args[0],manifestPath:args[1]});
    process.stdout.write(JSON.stringify(result,null,2)+'\n');
  } else {
    throw new Error('Usage: node scripts/database-backup.mjs backup <output.dump.enc> | restore <backup.dump.enc> [manifest.json]');
  }
}
