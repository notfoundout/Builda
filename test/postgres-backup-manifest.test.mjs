import test from 'node:test';
import assert from 'node:assert/strict';
import { ledgerKey, seal } from '../builda-crypto.mjs';
import { PostgresStore } from '../src/store/postgres.mjs';
const owner='55', secret='bc'.repeat(32);
const key=await ledgerKey(secret);
const rows=await Promise.all([1,2].map(async seq=>{const id=crypto.randomUUID(), created=100+seq;return {seq,id,created,request_key:'update:'+seq,event:await seal(key,{admin:owner,id,created},{kind:'account', date:'2026-12-16', name:'Cash '+seq, domain:'business', amount:'1.00'})}}));
function pool(data=[],head=data.length) {
  const statements=[], inserts=[];
  return {statements,inserts,connect:async()=>({release(){},async query(q,p) {
    statements.push(q);
    if (q.startsWith('SELECT revision')) return {rows:[{revision:head}]};
    if(q.startsWith('SELECT seq,id,created,request_key,event')) return {rows:data};
    if(q.startsWith('INSERT INTO builda_events')) inserts.push(p);
    return {rows:[]};
  }})};
}
const src=pool(rows), archive=await new PostgresStore(src,secret).backup(owner);
test('backup uses one repeatable read snapshot and does not expose request keys',()=>{
  assert.equal(src.statements[0],'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  assert.equal(src.statements.at(-1),'COMMIT');
  assert.ok(!JSON.stringify(archive).includes('update:'));
});
test('v2 restore inserts original request keys and sequence', async()=>{
  const dest=pool();
  assert.deepEqual(await new PostgresStore(dest,secret).restore(owner,archive),{restored:2});
  assert.deepEqual(dest.inserts.map(row=>[row[1],row[4]]),[[1,'update:1'],[2,'update:2']]);
});
test('reject invalid copies before destination writes',async()=>{
  const truncated={...archive,revision:1,events:archive.events.slice(0,1)};
  const reseq={...archive,events:archive.events.map((_,i)=>({...archive.events[1-i],seq:i+1}))};
  const stale={...archive,exportedAt:'2026-12-17T12:00:00Z'};
  const v1={...archive,format:'builda-encrypted-ledger-v1'};
  for(const candidate of [truncated,reseq,stale,v1]){
    const dest=pool();
    await assert.rejects(new PostgresStore(dest,secret).restore(owner,candidate),/integrity|Legacy/);
    assert.deepEqual(dest.statements,[]);
  }
});
test('valid backup cannot overwrite existing ledger',async()=>{
  const dest=pool(rows);
  await assert.rejects(new PostgresStore(dest,secret).restore(owner,archive),/empty Builda ledger/);
  assert.deepEqual(dest.inserts,[]);
  assert.equal(dest.statements.at(-1),'ROLLBACK');
});
