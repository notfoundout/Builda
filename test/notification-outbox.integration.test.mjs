import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createPool, PostgresStore } from '../src/store/postgres.mjs';
import { OrderService } from '../src/order-service.mjs';

const enabled=Boolean(process.env.TEST_DATABASE_URL);

test('outbox delivery claims one notification immediately before each send', async()=>{
  const service=Object.create(OrderService.prototype);
  const claimSizes=[];
  const delivered=[];
  const queue=[
    {id:'first',recipient_id:'1',payload:{text:'first'}},
    {id:'second',recipient_id:'2',payload:{text:'second'}},
  ];
  service.claimNotifications=async(_owner,limit)=>{
    claimSizes.push(limit);
    return queue.length?[queue.shift()]:[];
  };
  service.markNotificationDelivered=async id=>{delivered.push(id);return true;};
  service.markNotificationFailed=async()=>null;
  const sends=[];
  const result=await service.deliverNotifications({sendMessage:async(id,message)=>{sends.push([id,message]);}},'owner',2);
  assert.deepEqual(claimSizes,[1,1]);
  assert.deepEqual(delivered,['first','second']);
  assert.deepEqual(sends,[['1','first'],['2','second']]);
  assert.deepEqual(result,{claimed:2,delivered:2,retryable:0,failed:0});
});


test('durable notification outbox survives retries, deduplicates expiry, and serializes concurrent workers', {skip:!enabled}, async()=>{
  const pool=await createPool(process.env.TEST_DATABASE_URL);
  const store=new PostgresStore(pool,'d'.repeat(64));
  const orders=new OrderService(store);
  const restartedOrders=new OrderService(store);
  const owner='notification-test-'+randomUUID();
  const orderId=randomUUID();
  try {
    await store.migrate();
    await store.migrate();
    const ledgerVersions=await pool.query('SELECT version FROM builda_schema_migrations ORDER BY version');
    assert.deepEqual(ledgerVersions.rows.map(row=>Number(row.version)),[1]);
    await orders.migrate();
    await pool.query(`ALTER TABLE builda_notification_outbox
      DROP CONSTRAINT builda_notification_outbox_status_check;
      ALTER TABLE builda_notification_outbox
      ADD CONSTRAINT builda_notification_outbox_status_check
      CHECK(status IN ('pending','sending','delivered','failed'));
      DROP INDEX builda_notification_due;
      CREATE INDEX builda_notification_due
      ON builda_notification_outbox(owner_id,next_attempt_at,created_at) WHERE status='pending';
      DELETE FROM builda_application_schema_migrations WHERE version=2;`);
    await orders.migrate();
    await orders.migrate();
    const versions=await pool.query('SELECT version FROM builda_application_schema_migrations ORDER BY version');
    assert.deepEqual(versions.rows.map(row=>Number(row.version)),[1,2]);
    const constraint=await pool.query(`SELECT pg_get_constraintdef(oid) AS definition
      FROM pg_constraint WHERE conrelid='builda_notification_outbox'::regclass
        AND conname='builda_notification_outbox_status_check'`);
    assert.match(constraint.rows[0].definition,/retryable/);
    await pool.query('INSERT INTO builda_ledger_heads(owner_id,revision) VALUES($1,0) ON CONFLICT DO NOTHING',[owner]);
    await pool.query(`INSERT INTO builda_orders
      (id,owner_id,customer_id,customer_name,status,total_cents,expires_at,idempotency_key)
      VALUES($1,$2,'900001','Customer','pending',100,NOW()-INTERVAL '1 minute','notification-expiry')`,
      [orderId,owner]);
    await pool.query(`INSERT INTO builda_inventory_reservations
      (owner_id,order_id,product_id,quantity_nanograms,status)
      VALUES($1,$2,'product-notification',100,'active')`,[owner,orderId]);

    const expired=await orders.expire(owner);
    assert.equal(expired.length,1);
    assert.equal(expired[0].id,orderId);
    assert.equal((await orders.expire(owner)).length,0);

    const outbox=await pool.query('SELECT notification_key,status FROM builda_notification_outbox WHERE owner_id=$1 ORDER BY notification_key',[owner]);
    assert.equal(outbox.rowCount,2);
    assert.ok(outbox.rows.every((row)=>row.status==='pending'));
    assert.ok(outbox.rows.some((row)=>row.notification_key==='order-expired:'+orderId+':customer'));
    assert.ok(outbox.rows.some((row)=>row.notification_key==='order-expired:'+orderId+':owner'));

    const reservation=await pool.query('SELECT status FROM builda_inventory_reservations WHERE order_id=$1',[orderId]);
    assert.equal(reservation.rows[0].status,'released');
    const order=await pool.query('SELECT status FROM builda_orders WHERE id=$1',[orderId]);
    assert.equal(order.rows[0].status,'expired');
    const head=await pool.query('SELECT revision FROM builda_ledger_heads WHERE owner_id=$1',[owner]);
    assert.equal(Number(head.rows[0].revision),0,'expiry notifications must not create financial ledger events');

    const [workerA,workerB]=await Promise.all([
      orders.claimNotifications(owner,1),
      restartedOrders.claimNotifications(owner,1),
    ]);
    assert.equal(workerA.length,1);
    assert.equal(workerB.length,1);
    assert.notEqual(workerA[0].id,workerB[0].id,'concurrent workers must claim distinct notifications');

    const retry=await orders.markNotificationFailed(workerA[0].id,{status:503});
    assert.equal(retry.status,'retryable');
    const permanent=await orders.markNotificationFailed(workerB[0].id,{status:400});
    assert.equal(permanent.status,'failed','non-rate-limit Telegram 4xx failures are permanent');
    await pool.query('UPDATE builda_notification_outbox SET next_attempt_at=NOW() WHERE id=$1',[workerA[0].id]);

    let sends=0;
    const delivered=await restartedOrders.deliverNotifications({sendMessage:async()=>{sends++;}},owner);
    assert.equal(delivered.claimed,1);
    assert.equal(delivered.delivered,1);
    assert.equal(sends,1);
    const final=await pool.query('SELECT status,attempts FROM builda_notification_outbox WHERE id=$1',[workerA[0].id]);
    assert.equal(final.rows[0].status,'delivered');
    assert.equal(Number(final.rows[0].attempts),2);

    const failed=await orders.failedNotifications(owner);
    assert.equal(failed.length,1);
    assert.equal(failed[0].failure_code,'TELEGRAM_HTTP_400');
    assert.equal(await orders.retryFailedNotification(owner,failed[0].id),true);
    const firstClaim=await orders.claimNotifications(owner,1);
    assert.equal(firstClaim.length,1);
    await pool.query("UPDATE builda_notification_outbox SET lease_until=NOW()-INTERVAL '1 second' WHERE id=$1",[firstClaim[0].id]);
    const recoveredClaim=await restartedOrders.claimNotifications(owner,1);
    assert.equal(recoveredClaim.length,1,'a restarted worker must reclaim an expired delivery lease');
    assert.equal(recoveredClaim[0].id,firstClaim[0].id);
    assert.equal(Number(recoveredClaim[0].attempts),2);
  } finally {
    await pool.query('DELETE FROM builda_ledger_heads WHERE owner_id=$1',[owner]).catch(()=>{});
    await pool.end();
  }
});
