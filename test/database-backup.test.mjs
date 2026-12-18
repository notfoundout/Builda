import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { access, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createPool, PostgresStore } from '../src/store/postgres.mjs';
import { OrderService } from '../src/order-service.mjs';
import { createDatabaseBackup, restoreDatabaseBackup, encryptFile, decryptFile, manifestMac, runStreamingProcess } from '../scripts/database-backup.mjs';
import { dayAt } from '../builda-engine.mjs';

const enabled=Boolean(process.env.TEST_DATABASE_URL);
const backupKey=Buffer.alloc(32,0x42);
const ledgerKey='a'.repeat(64);

function databaseUrl(name) {
  const url=new URL(process.env.TEST_DATABASE_URL);
  url.pathname='/'+name;
  return url.toString();
}

test('full PostgreSQL backup encryption detects tampering and incomplete ciphertext', async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'builda-crypto-test-'));
  const source=path.join(directory,'source.dump');
  const encrypted=path.join(directory,'source.dump.enc');
  const restored=path.join(directory,'restored.dump');
  try {
    await writeFile(source,Buffer.from('Builda full database archive test payload'));
    const meta=await encryptFile(source,encrypted,backupKey);
    await decryptFile(encrypted,restored,backupKey,meta.iv,meta.authTag);
    assert.deepEqual(await readFile(restored),await readFile(source));
    const damaged=path.join(directory,'damaged.dump.enc');
    const bytes=await readFile(encrypted);
    bytes[bytes.length-1]^=0x01;
    await writeFile(damaged,bytes);
    await assert.rejects(decryptFile(damaged,path.join(directory,'bad.dump'),backupKey,meta.iv,meta.authTag));
    await assert.rejects(decryptFile(encrypted,path.join(directory,'wrong-key.dump'),Buffer.alloc(32,0x43),meta.iv,meta.authTag));
  } finally { await rm(directory,{recursive:true,force:true}); }
});

test('interrupted dump and restore streams leave no partial archive or plaintext recovery file', async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'builda-stream-interrupt-'));
  const source=path.join(directory,'archive.source');
  const encrypted=path.join(directory,'archive.enc');
  const partial=path.join(directory,'partial.enc');
  try {
    await writeFile(source,'private operational archive fixture');
    const metadata=await encryptFile(source,encrypted,backupKey);
    await assert.rejects(runStreamingProcess(
      process.execPath,['-e',"process.stdout.write('partial archive'); process.exit(1)"],
      process.env,{output:partial,key:backupKey}
    ),/failed/);
    await assert.rejects(access(partial));
    await assert.rejects(runStreamingProcess(
      process.execPath,['-e',"process.stdin.resume(); process.stdin.on('end',()=>process.exit(1));"],
      process.env,{input:encrypted,key:backupKey,iv:metadata.iv,authTag:metadata.authTag}
    ),/failed/);
    assert.deepEqual((await readdir(directory)).sort(),['archive.enc','archive.source']);
  } finally { await rm(directory,{recursive:true,force:true}); }
});

test('encrypted PostgreSQL restore stream feeds the archive to process stdin without a filename', async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'builda-stream-success-'));
  const source=path.join(directory,'archive.source');
  const encrypted=path.join(directory,'archive.enc');
  try {
    const payload=Buffer.from('valid custom archive input fixture');
    await writeFile(source,payload);
    const metadata=await encryptFile(source,encrypted,backupKey);
    const result=await runStreamingProcess(
      process.execPath,['-e',"let data=''; process.stdin.setEncoding('utf8'); process.stdin.on('data',chunk=>data+=chunk); process.stdin.on('end',()=>{ if(data !== 'valid custom archive input fixture') process.exit(9); process.stdout.write('consumed'); });"],
      process.env,{input:encrypted,key:backupKey,iv:metadata.iv,authTag:metadata.authTag}
    );
    assert.equal(result,true);
  } finally { await rm(directory,{recursive:true,force:true}); }
});

test('complete PostgreSQL backup restores ledger and operational state into a separate database', {skip:!enabled}, async()=>{
  const suffix=randomUUID().replaceAll('-','').slice(0,18);
  const sourceName='builda_backup_src_'+suffix;
  const targetName='builda_backup_dst_'+suffix;
  const sourceUrl=databaseUrl(sourceName);
  const targetUrl=databaseUrl(targetName);
  const admin=await createPool(process.env.TEST_DATABASE_URL);
  const directory=await mkdtemp(path.join(tmpdir(),'builda-full-backup-'));
  const backupPath=path.join(directory,'builda.dump.enc');
  let sourcePool;
  let targetPool;
  try {
    await admin.query('CREATE DATABASE '+sourceName);
    await admin.query('CREATE DATABASE '+targetName);
    sourcePool=await createPool(sourceUrl);
    const store=new PostgresStore(sourcePool,ledgerKey);
    const orders=new OrderService(store);
    await store.migrate();
    await orders.migrate();
    const owner='backup-owner-'+suffix;
    const date=dayAt(Date.now());
    const categoryId=randomUUID(),productId=randomUUID();
    await store.append(owner,{kind:'account',date,name:'Business Cash',domain:'business',amount:'1000.00'},{requestKey:'backup-account'});
    await store.append(owner,{kind:'categoryCreate',date,categoryId,name:'Backup Category',fields:[]},{requestKey:'backup-category'});
    await store.append(owner,{kind:'product',date,productId,categoryId,name:'Backup Product',attributes:{}},{requestKey:'backup-product'});
    const productSnapshot={productId,name:'Backup Product',categoryId,categoryName:'Backup Category',attributes:{}};
    await store.append(owner,{kind:'openingStock',date,product:'Backup Product',productId,productSnapshot,quantity:'1000',unit:'g',enteredQuantity:'1000',enteredUnit:'g',amount:'1000.00'},{requestKey:'backup-stock'});
    await store.append(owner,{kind:'productPricing',date,product:'Backup Product',pricing:{unitPrices:{g:'10.00'},quantityDiscounts:[]}},{requestKey:'backup-price'});
    await store.append(owner,{kind:'customer',date,customerId:'telegram:900001',name:'Backup Customer',contact:'',note:''},{requestKey:'backup-customer'});
    await orders.add(owner,'900001',productId,'2','g','backup-cart-add');
    const submitted=await orders.submit(owner,'900001','Backup Customer','backup-order-submit');
    for(let index=1;index<=10;index++) await store.append(owner,{
      kind:'sale',date,product:'Backup Product',productId,productSnapshot,quantity:'10',unit:'g',amount:'100.00',
      received:'100.00',settled:true,method:'pickup',account:'Business Cash',
      customer:'Backup Customer',customerId:'telegram:900001',orderId:'backup-sale-'+index,closeOrder:true
    },{requestKey:'backup-sale-'+index});
    await store.append(owner,{kind:'creditIssue',date,customer:'Backup Customer',customerId:'telegram:900001',
      creditType:'goodwill',amount:'20.00',reason:'Backup recovery fixture'},{requestKey:'backup-credit'});
    await sourcePool.query(`INSERT INTO builda_notification_outbox
      (id,owner_id,notification_key,order_id,recipient_id,recipient_role,kind,payload,status)
      VALUES($1,$2,$3,$4,'900001','customer','test',$5::jsonb,'pending')`,
      [randomUUID(),owner,'backup-test:'+submitted.id,submitted.id,JSON.stringify({text:'test'})]);

    const before=await store.state(owner,date);
    assert.equal(before.state.products[0].weight,900_000_000_000);
    const backup=await createDatabaseBackup({databaseUrl:sourceUrl,outputPath:backupPath,backupKey,ledgerKey});
    assert.equal(backup.owners,1);
    assert.ok(backup.tableCounts.builda_orders>=1);
    assert.equal(before.state.summary.customerCreditLiability,2000);
    assert.equal(before.state.summary.loyaltyRewardPayable,0,'no monetary reward payable is booked before owner approval');
    assert.equal(before.state.rewardValue,null,'reward value remains explicitly unapproved');
    assert.equal(before.state.loyaltyEntitlements.length,1);
    assert.equal(before.state.customers[0].creditBalance,2000);
    assert.equal(before.state.customers[0].rewardsEarned,1);
    const manifestPath=backupPath+'.manifest.json';
    const incompatibleManifest=JSON.parse(await readFile(manifestPath,'utf8'));
    incompatibleManifest.schemaVersions.ledger=[99];
    incompatibleManifest.hmac=manifestMac(incompatibleManifest,backupKey);
    const incompatiblePath=path.join(directory,'incompatible.manifest.json');
    await writeFile(incompatiblePath,JSON.stringify(incompatibleManifest));
    await assert.rejects(
      restoreDatabaseBackup({databaseUrl:targetUrl,backupPath,manifestPath:incompatiblePath,backupKey,ledgerKey}),
      /schema migration versions are unsupported/,
    );
    const interruptedPath=path.join(directory,'interrupted.dump.enc');
    const unavailableUrl=new URL(sourceUrl);
    unavailableUrl.pathname='/missing_builda_database_'+suffix;
    await assert.rejects(createDatabaseBackup({
      databaseUrl:unavailableUrl.toString(),outputPath:interruptedPath,backupKey,ledgerKey
    }));
    await assert.rejects(access(interruptedPath));
    assert.equal((await readdir(directory)).some(name=>name.startsWith('.builda-backup-')),false,
      'failed backup setup must clean its temporary workspace');

    await sourcePool.end();
    sourcePool=null;

    targetPool=await createPool(targetUrl);
    await targetPool.end();
    targetPool=null;
    const restored=await restoreDatabaseBackup({databaseUrl:targetUrl,backupPath,backupKey,ledgerKey});
    assert.equal(restored.restored,true);
    targetPool=await createPool(targetUrl);
    const restoredStore=new PostgresStore(targetPool,ledgerKey);
    const after=await restoredStore.state(owner,date);
    assert.equal(after.version,before.version);
    assert.equal(after.state.products[0].weight,before.state.products[0].weight);
    assert.equal(after.state.summary.businessCash,before.state.summary.businessCash);
    assert.equal(after.state.summary.customerCreditLiability,2000);
    assert.equal(after.state.summary.loyaltyRewardPayable,0,'no monetary reward payable is booked before owner approval');
    assert.equal(after.state.rewardValue,null,'unapproved reward value remains explicitly unapproved after restore');
    assert.equal(after.state.loyaltyEntitlements.length,1);
    assert.equal(after.state.customers[0].creditBalance,2000);
    assert.equal(after.state.customers[0].rewardsEarned,1);
    const orderRows=await targetPool.query('SELECT status FROM builda_orders WHERE owner_id=$1',[owner]);
    assert.equal(orderRows.rows[0].status,'pending');
    const reservationRows=await targetPool.query("SELECT status,quantity_nanograms::text AS quantity FROM builda_inventory_reservations WHERE owner_id=$1 AND status='active'",[owner]);
    assert.equal(reservationRows.rows[0].status,'active');
    assert.equal(reservationRows.rows[0].quantity,'2000000000');
    const outbox=await targetPool.query('SELECT status FROM builda_notification_outbox WHERE owner_id=$1',[owner]);
    assert.equal(outbox.rows[0].status,'pending');
    await assert.rejects(
      restoreDatabaseBackup({databaseUrl:targetUrl,backupPath,backupKey,ledgerKey}),
      /not empty/,
    );
    const truncated=path.join(directory,'truncated.dump.enc');
    const bytes=await readFile(backupPath);
    await writeFile(truncated,bytes.subarray(0,Math.max(1,bytes.length-8)));
    await assert.rejects(
      restoreDatabaseBackup({databaseUrl:databaseUrl('builda_backup_other_'+suffix),backupPath:truncated,manifestPath,backupKey,ledgerKey}),
      /checksum mismatch/,
    );
  } finally {
    await sourcePool?.end().catch(()=>{});
    await targetPool?.end().catch(()=>{});
    await admin.query('DROP DATABASE IF EXISTS '+sourceName+' WITH (FORCE)').catch(()=>{});
    await admin.query('DROP DATABASE IF EXISTS '+targetName+' WITH (FORCE)').catch(()=>{});
    await admin.end();
    await rm(directory,{recursive:true,force:true});
  }
});
