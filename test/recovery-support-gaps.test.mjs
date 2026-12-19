import test from 'node:test';
import assert from 'node:assert/strict';
import {handleUpdate} from '../src/app.mjs';
import {createPool,PostgresStore} from '../src/store/postgres.mjs';
import {OrderService} from '../src/order-service.mjs';
const id='edfbe96d-e597-4c67-a50d-9f2ca241a26d';
const other='71bf5625-fb88-49f5-ac6f-5d3a03b8d633';
const cb=(data,actor=42,type='private')=>({
  update_id:1,callback_query:{data,id:'c',from:{id:actor},message:{message_id:1,chat:{id:actor,type}}}
});
function harness() {
  const seen=[],pages=[];
  const c={ownerId:'42',store:{backup:async()=>({rows:['abc']}),state:async()=>({state:{},rows:[]})},
    orders:{
      failedNotificationPage:async(owner,{before})=>{
        pages.push([owner,before]);
        const item={id:before?other:id,recipient_role:'customer',attempts:8,max_attempts:8,created_at:'2026-12-18'};
        return {items:[item],next:before?null:id};
      }
    },
    api:{answerCallback:async()=>{},sendMessage:async(...x)=>seen.push(['message',...x]),
      editMessage:async(c,m,...x)=>seen.push(['message',c,...x]),
      sendDocument:async(...x)=>seen.push(['document',...x])}
  };
  return {c,seen,pages};
}
test('backup button sends a compatible archive but redirects an oversized archive to offline recovery',async()=>{
  const {c,seen}=harness();
  await handleUpdate(cb('backup'),c);
  assert.equal(seen.at(-1)[0],'document');
  // UTF-8 size, not character count, is the transport limit.
  c.store.backup=async()=>({text:'é'.repeat(8*1024*1024)});
  seen.length=0;
  await handleUpdate(cb('backup'),c);
  assert.equal(seen.some(x=>x[0]==='document'),false);
  assert.match(seen.at(-1)[2],/docs\/BACKUP-AND-RESTORE\.md/);
});
test('delivery status follows visible older, newest and home controls; nonprivate updates cannot page',async()=>{
  const {c,seen,pages}=harness();
  await handleUpdate(cb('owner:notifications'),c);
  const older=seen.at(-1)[3].inline_keyboard.flat().find(b=>/Older/.test(b.text));
  assert.ok(older); assert.ok(Buffer.byteLength(older.callback_data)<=64);
  await handleUpdate(cb(older.callback_data,42,'group'),c);
  assert.deepEqual(pages,[['42',null]]);
  await handleUpdate(cb(older.callback_data),c);
  const children=seen.at(-1)[3].inline_keyboard.flat();
  assert.ok(children.some(b=>b.callback_data==='notificationretry '+other));
  assert.ok(children.some(b=>b.callback_data==='owner:open'));
  await handleUpdate(cb(children.find(b=>/Newest/.test(b.text)).callback_data),c);
  assert.deepEqual(pages,[['42',null],['42',id],['42',null]]);
});
test('expired preview cleanup is scoped, releases encrypted payload, and keeps the upload watermark',async()=>{
  let saved;
  const store=new PostgresStore({connect:async()=>assert.fail('not needed'),query:async(q,p)=>{saved={q,p};return {rowCount:1};}},'a'.repeat(64));
  assert.equal(await store.purgeExpiredRestorePreviews(42),1);
  assert.deepEqual(saved.p,['42']);
  assert.match(saved.q,/archive=NULL/);
  assert.match(saved.q,/owner_id=\$1.+archive IS NOT NULL.+expires_at <= clock_timestamp/s);
  assert.doesNotMatch(saved.q,/update_id\s*=/);
});
test('PostgreSQL pages tied failed notifications and purges only expired previews', {
  skip: !process.env.TEST_DATABASE_URL,
},async()=>{
  const admin=await createPool(process.env.TEST_DATABASE_URL);
  const db='builda_recovery_pager_'+crypto.randomUUID().replaceAll('-','');
  const a='page-owner-'+crypto.randomUUID(),b='page-owner-'+crypto.randomUUID();
  let pool,created=false;
  try{
    // Schema migration takes DDL locks; keep this fixture isolated from
    // concurrent outbox/ledger suites.
    await admin.query('CREATE DATABASE '+db);
    created=true;
    const url=new URL(process.env.TEST_DATABASE_URL);url.pathname='/'+db;
    pool=await createPool(url.toString());
    const store=new PostgresStore(pool,'d'.repeat(64)),orders=new OrderService(store);
    await store.migrate();await orders.migrate();
    await pool.query(`INSERT INTO builda_notification_outbox
      (id,owner_id,notification_key,recipient_id,recipient_role,kind,payload,status,created_at)
      SELECT gen_random_uuid(),o,o||n,'fixture','owner','test','{}','failed','2026-12-01T00:00:00Z'
      FROM (VALUES ($1::text),($2::text)) AS owners(o) CROSS JOIN generate_series(1,21) AS n`,[a,b]);
    const first=await orders.failedNotificationPage(a);
    assert.equal(first.items.length,8);assert.ok(first.next);
    assert.equal(await orders.retryFailedNotification(a,first.next),true);
    const next=await orders.failedNotificationPage(a,{before:first.next});
    const tail=await orders.failedNotificationPage(a,{before:next.next});
    assert.equal(next.items.length,8); assert.equal(tail.items.length,5); assert.equal(tail.next,null);
    assert.equal(new Set([...first.items,...next.items,...tail.items].map(x=>x.id)).size,21);
    assert.deepEqual(await orders.failedNotificationPage(b,{before:first.next}),{items:[],next:null});
    await pool.query(`INSERT INTO builda_restore_previews(owner_id,update_id,token,expires_at,archive)
      VALUES ($1,99,gen_random_uuid(),clock_timestamp()-interval '1 minute','old staged preview'),
             ($2,100,gen_random_uuid(),clock_timestamp()+interval '3 minutes','active staged preview')`,[a,b]);
    assert.equal(await store.purgeExpiredRestorePreviews(a),1);
    const v=await pool.query('SELECT owner_id,update_id,token,archive FROM builda_restore_previews WHERE owner_id=ANY($1) ORDER BY update_id',[[a,b]]);
    assert.equal(String(v.rows[0].update_id),'99');
    assert.equal(v.rows[0].token,null);assert.equal(v.rows[0].archive,null);
    assert.ok(v.rows[1].token);assert.equal(v.rows[1].archive,'active staged preview');
  }finally{
    try{
      if(pool)await pool.end();
      if(created)await admin.query('DROP DATABASE '+db);
    }finally{await admin.end();}
  }
});
