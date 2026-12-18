import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createPool, PostgresStore } from '../src/store/postgres.mjs';
import { OrderService, checkoutFingerprint } from '../src/order-service.mjs';
import { quotePrice } from '../builda-catalog.mjs';
import { dayAt } from '../builda-engine.mjs';

const enabled=Boolean(process.env.TEST_DATABASE_URL);

test('customer orders reserve stock atomically and fulfill through the existing sale ledger', {skip:!enabled}, async()=>{
  const pool=await createPool(process.env.TEST_DATABASE_URL);
  const store=new PostgresStore(pool,'c'.repeat(64));
  const orders=new OrderService(store);
  const owner='order-test-'+randomUUID();
  const date=dayAt(Date.now());
  const categoryId=randomUUID(),productId=randomUUID(),product2Id=randomUUID(),product3Id=randomUUID();
  try {
    await store.migrate();
    await orders.migrate();
    await store.append(owner,{kind:'account',date,name:'Business Cash',domain:'business',amount:'1000.00'},{requestKey:'account'});
    await store.append(owner,{kind:'customer',date,customerId:'telegram:customer-101',name:'Customer One',contact:'',note:''},{requestKey:'customer-one'});
    const customerCredit=await store.append(owner,{kind:'creditIssue',date,customer:'Customer One',customerId:'telegram:customer-101',creditType:'goodwill',amount:'20.00',reason:'integration test'},{requestKey:'credit-one'});
    await store.append(owner,{kind:'categoryCreate',date,categoryId,name:'Flower',fields:[]},{requestKey:'category'});
    await store.append(owner,{kind:'product',date,productId,categoryId,name:'Flower',attributes:{}},{requestKey:'product'});
    const productSnapshot={productId,name:'Flower',categoryId,categoryName:'Flower',attributes:{}};
    await store.append(owner,{kind:'openingStock',date,product:'Flower',productId,productSnapshot,quantity:'10',unit:'g',enteredQuantity:'10',enteredUnit:'g',amount:'100.00'},{requestKey:'stock'});
    await store.append(owner,{kind:'productPricing',date,product:'Flower',pricing:{unitPrices:{g:'10.00',eighth:'70.00'},quantityDiscounts:[]}},{requestKey:'pricing'});
    await store.append(owner,{kind:'product',date,productId:product2Id,categoryId,name:'Trim',attributes:{}},{requestKey:'product-2'});
    const product2Snapshot={productId:product2Id,name:'Trim',categoryId,categoryName:'Flower',attributes:{}};
    await store.append(owner,{kind:'openingStock',date,product:'Trim',productId:product2Id,productSnapshot:product2Snapshot,quantity:'10',unit:'g',enteredQuantity:'10',enteredUnit:'g',amount:'50.00'},{requestKey:'stock-2'});
    await store.append(owner,{kind:'productPricing',date,product:'Trim',pricing:{unitPrices:{g:'10.00'},quantityDiscounts:[]}},{requestKey:'pricing-2'});
    await store.append(owner,{kind:'product',date,productId:product3Id,categoryId,name:'Concurrent Test',attributes:{}},{requestKey:'product-3'});
    const product3Snapshot={productId:product3Id,name:'Concurrent Test',categoryId,categoryName:'Flower',attributes:{}};
    await store.append(owner,{kind:'openingStock',date,product:'Concurrent Test',productId:product3Id,productSnapshot:product3Snapshot,quantity:'10',unit:'g',enteredQuantity:'10',enteredUnit:'g',amount:'50.00'},{requestKey:'stock-3'});
    await store.append(owner,{kind:'productPricing',date,product:'Concurrent Test',pricing:{unitPrices:{eighth:'70.00'},quantityDiscounts:[]}},{requestKey:'pricing-3'});
    await orders.add(owner,'cart-retail-unit-test',product3Id,'1','eighth','retail-cart-add-1');
    await orders.add(owner,'cart-retail-unit-test',product3Id,'1','eighth','retail-cart-add-2');
    assert.equal((await orders.cart(owner,'cart-retail-unit-test'))[0].quantity,'2',
      'cart quantity must remain in the selected retail unit, not be rewritten as grams');
    await orders.remove(owner,'cart-retail-unit-test',product3Id,'retail-cart-remove');
    await orders.add(owner,'race-customer-a',product3Id,'2','eighth','race-add-a');
    await orders.add(owner,'race-customer-b',product3Id,'2','eighth','race-add-b');
    const race=await Promise.allSettled([
      orders.submit(owner,'race-customer-a','Race A','race-submit-a'),
      orders.submit(owner,'race-customer-b','Race B','race-submit-b'),
    ]);
    const raceWinners=race.filter(x=>x.status==='fulfilled');
    const raceLosers=race.filter(x=>x.status==='rejected');
    assert.equal(raceWinners.length,1);
    assert.equal(raceLosers.length,1);
    assert.match(raceLosers[0].reason.message,/Stock changed/);
    const raceReservation=await pool.query("SELECT SUM(quantity_nanograms)::text AS quantity FROM builda_inventory_reservations WHERE owner_id=$1 AND product_id=$2 AND status='active'",[owner,product3Id]);
    assert.equal(raceReservation.rows[0].quantity,'7000000000');
    const raceWinnerCustomer=race[0].status==='fulfilled'?'race-customer-a':'race-customer-b';
    await orders.cancelCustomer(owner,raceWinners[0].value.id,raceWinnerCustomer,'race-cancel');

    // Concurrent stock adjustments must serialize against a live customer reservation.
    await orders.add(owner,'reservation-adjustment-customer',product3Id,'2','eighth','reservation-adjustment-cart');
    const adjustmentOrder=await orders.submit(owner,'reservation-adjustment-customer','Reservation Adjustment','reservation-adjustment-submit');
    const adjustments=await Promise.allSettled([
      store.append(owner,{kind:'sale',date,product:'Concurrent Test',productId:product3Id,productSnapshot:product3Snapshot,quantity:'2',unit:'g',amount:'20.00',received:'20.00',method:'pickup',account:'Business Cash',customer:'Walk-in'},{requestKey:'concurrent-stock-adjustment-a'}),
      store.append(owner,{kind:'sale',date,product:'Concurrent Test',productId:product3Id,productSnapshot:product3Snapshot,quantity:'2',unit:'g',amount:'20.00',received:'20.00',method:'pickup',account:'Business Cash',customer:'Walk-in'},{requestKey:'concurrent-stock-adjustment-b'}),
    ]);
    assert.equal(adjustments.filter(item=>item.status==='fulfilled').length,1);
    assert.equal(adjustments.filter(item=>item.status==='rejected').length,1);
    const protectedReservation=await pool.query("SELECT SUM(quantity_nanograms)::text AS quantity FROM builda_inventory_reservations WHERE order_id=$1 AND status='active'",[adjustmentOrder.id]);
    assert.equal(protectedReservation.rows[0].quantity,'7000000000');
    assert.equal((await store.state(owner,date)).state.products.find(item=>item.id===product3Id).weight,8_000_000_000);
    await orders.cancelCustomer(owner,adjustmentOrder.id,'reservation-adjustment-customer','reservation-adjustment-cancel');

    await assert.rejects(orders.add(owner,'cart-overstock',product2Id,'11','g','cart-overstock-add'),/available/i);
    assert.equal((await orders.cart(owner,'cart-overstock')).length,0);
    await orders.add(owner,'cart-quantity-test',product2Id,'1','g','cart-add-1');
    await orders.add(owner,'cart-quantity-test',product2Id,'1','g','cart-add-2');
    assert.equal((await orders.cart(owner,'cart-quantity-test'))[0].quantity,'2');
    await orders.decrease(owner,'cart-quantity-test',product2Id,'cart-decrease');
    assert.equal((await orders.cart(owner,'cart-quantity-test'))[0].quantity,'1');
    await orders.add(owner,'cart-fraction-test',product2Id,'2.5','g','cart-fraction-add');
    await orders.decrease(owner,'cart-fraction-test',product2Id,'cart-fraction-decrease');
    assert.equal((await orders.cart(owner,'cart-fraction-test'))[0].quantity,'1.5',
      'fractional quantities must be reduced exactly without binary floating-point arithmetic');

    await orders.add(owner,'customer-101',productId,'6','g');
    await orders.add(owner,'customer-202',productId,'2','eighth');
    await orders.add(owner,'customer-303',productId,'1','g');
    await orders.add(owner,'customer-303',product2Id,'5','g');
    const submitted=await orders.submit(owner,'customer-101','Customer One','submit-101');
    assert.equal(submitted.duplicate,false);
    assert.equal(submitted.totalCents,6000);
    // Old active orders remain visible even behind many more recent closed orders.
    await pool.query(`INSERT INTO builda_orders(id,owner_id,customer_id,customer_name,status,total_cents,expires_at,idempotency_key,created_at)
      SELECT gen_random_uuid(),$1,'closed-customer','Closed','cancelled',0,NOW()+INTERVAL '1 minute','closed-'||n,NOW()+INTERVAL '1 minute'
      FROM generate_series(1,35) n`,[owner]);
    assert.ok((await orders.list(owner,null,{activeOnly:true})).some(x=>x.id===submitted.id));
    const history=await orders.list(owner,null,{paged:true});
    assert.equal(history.length,31);
    assert.ok((await orders.list(owner,null,{paged:true,after:history[29].id})).some(x=>x.id===submitted.id));
    const repeated=await orders.submit(owner,'customer-101','Customer One','submit-101');
    assert.equal(repeated.duplicate,true);
    assert.equal(repeated.id,submitted.id);
    const oldPrice={unitPrices:{g:'10.00'},quantityDiscounts:[]};
    await orders.add(owner,'quoted-checkout',productId,'1','g','quoted-cart');
    const oldQuote=checkoutFingerprint(owner,'quoted-checkout',[{productId,quantity:'1',unit:'g',pricing:quotePrice(oldPrice,'g','1')}],(await orders.cart(owner,'quoted-checkout'))[0].generation);
    // Later catalog price edits must not alter the submitted order snapshot.
    await store.append(owner,{kind:'productPricing',date,product:'Flower',pricing:{unitPrices:{g:'99.00',eighth:'70.00'},quantityDiscounts:[]}},{requestKey:'pricing-after-checkout'});
    assert.deepEqual(await orders.submit(owner,'quoted-checkout','Quote customer','old-quote-submit',oldQuote),{needsReview:true});
    assert.equal((await orders.cart(owner,'quoted-checkout')).length,1);
    assert.equal((await orders.list(owner,'quoted-checkout')).length,0);
    await orders.remove(owner,'quoted-checkout',productId,'quoted-cart-remove');
    await store.append(owner,{kind:'sale',date,product:'Trim',productId:product2Id,productSnapshot:product2Snapshot,quantity:'6',unit:'g',amount:'60.00',received:'60.00',method:'pickup',account:'Business Cash',customer:'Walk-in'},{requestKey:'trim-sale'});

    await assert.rejects(
      orders.submit(owner,'customer-202','Customer Two','submit-202'),
      /Stock changed/,
    );
    // The second line is now short of stock. The first line must not be reserved
    // partially when the multi-line checkout fails.
    await assert.rejects(
      orders.submit(owner,'customer-303','Customer Three','submit-303'),
      /Stock changed/,
    );
    const activeReservations=await pool.query("SELECT product_id,COUNT(*)::int AS count FROM builda_inventory_reservations WHERE owner_id=$1 AND status='active' GROUP BY product_id",[owner]);
    assert.equal(activeReservations.rows.length,1);
    assert.equal(activeReservations.rows[0].product_id,productId);
    await assert.rejects(
      store.append(owner,{kind:'sale',date,product:'Flower',productId,productSnapshot,quantity:'5',unit:'g',amount:'50.00',received:'50.00',method:'pickup',account:'Business Cash',customer:'Walk-in'},{requestKey:'oversell-reservation'}),
      /reserved for customer orders/,
    );

    await orders.transition(owner,submitted.id,'accepted','accept-101');
    let reservationState=await pool.query("SELECT status FROM builda_inventory_reservations WHERE order_id=$1",[submitted.id]);
    assert.equal(reservationState.rows[0].status,'active');
    await orders.transition(owner,submitted.id,'processing','processing-101');
    reservationState=await pool.query("SELECT status FROM builda_inventory_reservations WHERE order_id=$1",[submitted.id]);
    assert.equal(reservationState.rows[0].status,'active');
    const restartedOrders=new OrderService(store);
    await restartedOrders.transition(owner,submitted.id,'ready','ready-101');
    await assert.rejects(restartedOrders.transition(owner,submitted.id,'completed','invalid-completion'),/not allowed/);
    await assert.rejects(restartedOrders.fulfill(owner,submitted.id,{account:'Business Cash',method:'pickup',cashReceived:'59.99'}),/full order total/);
    assert.equal((await restartedOrders.detail(owner,submitted.id)).order.payment_status,'unpaid');

    reservationState=await pool.query("SELECT status FROM builda_inventory_reservations WHERE order_id=$1",[submitted.id]);
    assert.equal(reservationState.rows[0].status,'active');
    await assert.rejects(
      restartedOrders.fulfill(owner,submitted.id,{account:'Missing Account',method:'pickup',cashReceived:'40.00',creditId:customerCredit.id,creditApplied:'20.00',requestKey:'fulfill-101-failed'}),
      /account/i,
    );
    assert.equal((await restartedOrders.detail(owner,submitted.id)).order.status,'ready');
    reservationState=await pool.query("SELECT status FROM builda_inventory_reservations WHERE order_id=$1",[submitted.id]);
    assert.equal(reservationState.rows[0].status,'active','failed fulfillment must not consume stock reservations');
    const fulfilled=await restartedOrders.fulfill(owner,submitted.id,{account:'Business Cash',method:'pickup',cashReceived:'40.00',creditId:customerCredit.id,creditApplied:'20.00',requestKey:'fulfill-101'});
    assert.equal(fulfilled.duplicate,false);
    assert.equal(fulfilled.sales.length,1);
    const duplicateFulfillment=await restartedOrders.fulfill(owner,submitted.id,{account:'Business Cash',method:'pickup',requestKey:'fulfill-101'});
    assert.equal(duplicateFulfillment.duplicate,true);

    const detail=await orders.detail(owner,submitted.id);
    assert.equal(detail.order.status,'completed');
    assert.equal(detail.order.payment_status,'paid');
    assert.equal(detail.lines[0].pricing_snapshot.unitPrice,'10.00');
    assert.equal(detail.lines[0].pricing_snapshot.totalCents,6000);
    const final=await store.state(owner,date);
    assert.equal(final.state.sales.find(s=>s.productId===productId).pricingSnapshot,null);
    assert.equal(final.state.products.find(p=>p.id===productId).weight,4_000_000_000);
    assert.equal(final.state.products.find(p=>p.id===product2Id).weight,4_000_000_000);
    assert.equal(final.state.sales.length,3,'one stock-adjustment sale, one Trim sale, and one fulfilled order sale are recorded');
    assert.equal(final.state.sales.filter(s=>s.orderId===submitted.id).length,1,'fulfillment must create exactly one order sale');
    assert.equal(final.state.sales.find(s=>s.productId===productId).revenue,6000);
    assert.equal(final.state.customers.find(x=>x.id==='telegram:customer-101').id,'telegram:customer-101');
    assert.equal(final.state.customers.find(x=>x.id==='telegram:customer-101').creditBalance,0);
    assert.equal(final.state.customerCredits.find(x=>x.id===customerCredit.id).remaining,0);
    assert.equal(final.state.summary.businessCash,112000,'opening cash plus the successful adjustment sale, Trim sale, and fulfillment cash must reconcile');

    // Distinct Telegram users can share a display name without sharing a
    // customer ledger identity or customer-credit balance.
    await orders.add(owner,'customer-duplicate-name',product3Id,'1','eighth','duplicate-name-add');
    const duplicateNameOrder=await orders.submit(owner,'customer-duplicate-name','Customer One','duplicate-name-submit');
    await orders.transition(owner,duplicateNameOrder.id,'accepted','duplicate-name-accept');
    await orders.transition(owner,duplicateNameOrder.id,'processing','duplicate-name-processing');
    await orders.transition(owner,duplicateNameOrder.id,'ready','duplicate-name-ready');
    await orders.fulfill(owner,duplicateNameOrder.id,{account:'Business Cash',method:'pickup',cashReceived:'70.00',requestKey:'duplicate-name-fulfill'});
    const duplicateNameState=await store.state(owner,date);
    const originalCustomer=duplicateNameState.state.customers.find(x=>x.id==='telegram:customer-101');
    const secondCustomer=duplicateNameState.state.customers.find(x=>x.id==='telegram:customer-duplicate-name');
    assert.equal(originalCustomer.sales,1);
    assert.equal(secondCustomer.sales,1);
    assert.equal(secondCustomer.name,'Customer One (Telegram customer-duplicate-name)');
    assert.notEqual(originalCustomer.id,secondCustomer.id);

    await orders.add(owner,'customer-606',productId,'1','g');
    await orders.add(owner,'customer-606',product2Id,'1','g');
    const multi=await orders.submit(owner,'customer-606','Customer Six','submit-606');
    assert.equal(multi.totalCents,10900);
    await orders.transition(owner,multi.id,'accepted','accept-606');
    await orders.transition(owner,multi.id,'processing','processing-606');
    await orders.transition(owner,multi.id,'ready','ready-606');
    const multiFulfilled=await orders.fulfill(owner,multi.id,{account:'Business Cash',method:'pickup',cashReceived:'109.00',requestKey:'fulfill-606'});
    assert.equal(multiFulfilled.sales.length,2);
    const multiDetail=await orders.detail(owner,multi.id);
    assert.equal(multiDetail.order.status,'completed');
    assert.equal(multiDetail.order.payment_status,'paid');
    const consumed=await pool.query("SELECT COUNT(*)::int AS count FROM builda_inventory_reservations WHERE order_id=$1 AND status='consumed'",[multi.id]);
    assert.equal(consumed.rows[0].count,2);
    const afterMulti=await store.state(owner,date);
    assert.equal(afterMulti.state.products.find(p=>p.id===productId).weight,3_000_000_000);
    assert.equal(afterMulti.state.products.find(p=>p.id===product2Id).weight,3_000_000_000);
    assert.equal(afterMulti.state.sales.length,6,'three initial sales, one duplicate-name customer order, and two multi-line order sales');
    assert.equal(afterMulti.state.summary.businessCash,129900,'cash must reconcile all six sales including mixed tender and multi-line fulfillment');

    await orders.add(owner,'customer-404',productId,'1','g');
    const cancelled=await orders.submit(owner,'customer-404','Customer Four','submit-404');
    await orders.cancelCustomer(owner,cancelled.id,'customer-404','cancel-404');
    assert.equal((await orders.detail(owner,cancelled.id)).order.status,'cancelled');
    const released=await pool.query("SELECT status FROM builda_inventory_reservations WHERE order_id=$1",[cancelled.id]);
    assert.equal(released.rows[0].status,'released');

    await orders.add(owner,'customer-decline',product2Id,'1','g');
    const declined=await orders.submit(owner,'customer-decline','Customer Decline','submit-decline');
    await orders.transition(owner,declined.id,'declined','decline-order');
    assert.equal((await orders.detail(owner,declined.id)).order.status,'declined');
    const declinedReservation=await pool.query("SELECT status FROM builda_inventory_reservations WHERE order_id=$1",[declined.id]);
    assert.equal(declinedReservation.rows[0].status,'released');

    await orders.add(owner,'customer-505',productId,'1','g');
    const expiring=await orders.submit(owner,'customer-505','Customer Five','submit-505');
    await pool.query("UPDATE builda_orders SET expires_at=NOW()-INTERVAL '1 minute' WHERE id=$1",[expiring.id]);
    await orders.expire(owner);
    assert.equal((await orders.detail(owner,expiring.id)).order.status,'expired');
    const expiredReservation=await pool.query("SELECT status FROM builda_inventory_reservations WHERE order_id=$1",[expiring.id]);
    assert.equal(expiredReservation.rows[0].status,'released');

    await orders.add(owner,'archived-category-customer',productId,'1','g');
    await store.append(owner,{kind:'categoryArchive',date,categoryId},{requestKey:'archive-category'});
    await assert.rejects(
      orders.submit(owner,'archived-category-customer','Archived Category Customer','submit-archived-category'),
      /no longer published/,
    );
    await store.append(owner,{kind:'categoryRestore',date,categoryId},{requestKey:'restore-category'});
    await orders.add(owner,'archived-product-customer',product3Id,'1','eighth');
    await store.append(owner,{kind:'productArchive',date,product:'Concurrent Test'},{requestKey:'archive-product'});
    await assert.rejects(
      orders.submit(owner,'archived-product-customer','Archived Product Customer','submit-archived-product'),
      /no longer published/,
    );
    const jarId=randomUUID();
    await store.append(owner,{kind:'product',date,productId:jarId,categoryId,name:'Jar',attributes:{}},{requestKey:'jar'});
    await store.append(owner,{kind:'productUnit',date,product:'Jar',inventoryUnit:'unit'},{requestKey:'jar-unit'});
    const jarSnapshot={productId:jarId,name:'Jar',categoryId,categoryName:'Flower',attributes:{}};
    await store.append(owner,{kind:'openingStock',date,product:'Jar',productId:jarId,productSnapshot:jarSnapshot,quantity:'3',unit:'unit',enteredQuantity:'3',enteredUnit:'unit',amount:'30.00'},{requestKey:'jar-stock'});
    await store.append(owner,{kind:'productPricing',date,product:'Jar',pricing:{unitPrices:{unit:'15.00'},quantityDiscounts:[]}},{requestKey:'jar-price'});
    await orders.add(owner,'jar-customer',jarId,'1','unit','jar-add-1');
    await orders.add(owner,'jar-customer',jarId,'1','unit','jar-add-2');
    const jarQuote=quotePrice({unitPrices:{unit:'15.00'},quantityDiscounts:[]},'unit','2');
    const jarToken=checkoutFingerprint(owner,'jar-customer',[{productId:jarId,unit:'unit',quantity:'2',pricing:jarQuote}],(await orders.cart(owner,'jar-customer'))[0].generation);
    const jarOrder=await orders.submit(owner,'jar-customer','Jar Customer','jar-submit',jarToken);
    assert.equal(jarOrder.totalCents,3000);
    assert.equal((await orders.detail(owner,jarOrder.id)).lines[0].quantity_nanograms,'2000000000');
    await orders.cancelCustomer(owner,jarOrder.id,'jar-customer','jar-cancel');
    await orders.add(owner,'jar-customer',jarId,'2','unit','jar-rebuild');
    assert.deepEqual(await orders.submit(owner,'jar-customer','Jar Customer','jar-stale-submit',jarToken),{needsReview:true});
    assert.equal((await orders.cart(owner,'jar-customer'))[0].quantity,'2');
  } finally {
    await pool.query('DELETE FROM builda_ledger_heads WHERE owner_id=$1',[owner]).catch(()=>{});
    await pool.query('DELETE FROM builda_orders WHERE owner_id=$1',[owner]).catch(()=>{});
    await pool.query('DELETE FROM builda_carts WHERE owner_id=$1',[owner]).catch(()=>{});
    await pool.query('DELETE FROM builda_cart_actions WHERE owner_id=$1',[owner]).catch(()=>{});
    await pool.query('DELETE FROM builda_order_actions WHERE owner_id=$1',[owner]).catch(()=>{});
    await pool.end();
  }
});
