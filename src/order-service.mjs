import { resolveLedgerCustomer } from './customer-identity.mjs';
import { enqueueOrderNotice } from './order-outbox.mjs';
import { ownerNotificationKeyboard } from './owner-support.mjs';
import { createHash, randomUUID } from 'node:crypto';

import { readSettlement, sealSettlement } from './settlement-draft.mjs';
import { replay, dayAt, BuildaError } from '../builda-engine.mjs';
import { RETAIL_UNITS, quantityInNanograms, quotePrice } from '../builda-catalog.mjs';
import { catalogVisibleProducts } from './catalog-presentation.mjs';

export function checkoutFingerprint(ownerId, customerId, lines, cartGeneration = 'legacy') {
  const canonical = lines.map(({ productId, unit, quantity, pricing }) => [
    productId, unit, displayQuantity(quantity), pricing.unitPrice, pricing.grossCents,
    pricing.discountCents, pricing.discountPercent, pricing.totalCents,
  ]).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
  return createHash('sha256').update(JSON.stringify([String(ownerId),String(customerId),cartGeneration,canonical])).digest('base64url');
}

export function checkoutCredits(state, customerId, total, lineCount) {
  return (state.customerCredits??[]).filter(x=>x.customerId===customerId&&x.remaining>0&&
    (x.type!=='reward'||(lineCount===1&&x.remaining===x.original&&x.remaining<=total)))
    .map(x=>({id:x.id,type:x.type,amount:Math.min(total,x.remaining)}));
}

const TRANSITIONS = {
  pending: new Set(['accepted','declined','cancelled']),
  accepted: new Set(['processing','declined','cancelled']),
  processing: new Set(['ready','declined','cancelled']),
  ready: new Set(['cancelled']),
};
const safe = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0,120);
const displayQuantity = (value) => { const [whole,fraction='']=String(value).split('.'); const trimmed=fraction.replace(/0+$/,''); return trimmed ? whole+'.'+trimmed : whole; };
const decimalUnits = value => { const [whole,fraction='']=String(value).split('.'); if(!/^\d+$/.test(whole)||!/^\d{0,9}$/.test(fraction)) throw new BuildaError('Invalid cart quantity precision.'); return BigInt(whole)*1000000000n+BigInt(fraction.padEnd(9,'0')); };
const decimalString = value => { const whole=(value/1000000000n).toString(),fraction=(value%1000000000n).toString().padStart(9,'0').replace(/0+$/,''); return fraction?whole+'.'+fraction:whole; };
const subtractDecimal = (a,b) => { const result=decimalUnits(a)-decimalUnits(b); return result>0n?decimalString(result):'0'; };


async function enqueueExpiryNotifications(client,ownerId,orderId,customerId) {
  const notifications=[
    {role:'customer',recipient:String(customerId),key:'order-expired:'+orderId+':customer',
      text:'Your pending order expired. Its reserved inventory has been released.'},
    {role:'owner',recipient:String(ownerId),key:'order-expired:'+orderId+':owner',
      text:'CUSTOMER ORDER EXPIRED\\nOrder: '+orderId+'\\nCustomer Telegram ID: '+customerId+'\\nInventory reservation released.'},
  ];
  for(const item of notifications) await client.query(`INSERT INTO builda_notification_outbox
    (id,owner_id,notification_key,order_id,recipient_id,recipient_role,kind,payload,status)
    VALUES($1,$2,$3,$4,$5,$6,'order_expired',$7::jsonb,'pending')
    ON CONFLICT(owner_id,notification_key) DO NOTHING`,
    [randomUUID(),String(ownerId),item.key,orderId,item.recipient,item.role,JSON.stringify({text:item.text})]);
}

export class OrderService {
  constructor(store,{expiryMinutes=30}={}) { this.store = store; this.pool = store.pool; this.secret = store.secret; if(!Number.isInteger(expiryMinutes)||expiryMinutes<5||expiryMinutes>1440) throw new TypeError('Order expiry must be 5–1440 minutes.'); this.expiryMinutes=expiryMinutes; }

  async migrate() {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(746271, 1)');
      await client.query(`
      CREATE TABLE IF NOT EXISTS builda_carts (
        owner_id TEXT NOT NULL, customer_id TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY(owner_id,customer_id)
      );
      CREATE TABLE IF NOT EXISTS builda_cart_lines (
        owner_id TEXT NOT NULL, customer_id TEXT NOT NULL, product_id TEXT NOT NULL,
        quantity NUMERIC(24,9) NOT NULL CHECK(quantity > 0), unit TEXT NOT NULL,
        PRIMARY KEY(owner_id,customer_id,product_id),
        FOREIGN KEY(owner_id,customer_id) REFERENCES builda_carts(owner_id,customer_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS builda_orders (
        id UUID PRIMARY KEY, owner_id TEXT NOT NULL, customer_id TEXT NOT NULL,
        customer_name TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN
          ('pending','accepted','processing','ready','completed','declined','cancelled','expired')),
        payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK(payment_status IN ('unpaid','partially_paid','paid')),
        total_cents BIGINT NOT NULL CHECK(total_cents >= 0), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), expires_at TIMESTAMPTZ NOT NULL,
        idempotency_key TEXT NOT NULL, sale_event_ids UUID[] NOT NULL DEFAULT '{}',
        UNIQUE(owner_id,customer_id,idempotency_key)
      );
      CREATE TABLE IF NOT EXISTS builda_settlement_drafts (
        owner_id TEXT NOT NULL, order_id UUID NOT NULL REFERENCES builda_orders(id) ON DELETE CASCADE,
        token UUID NOT NULL UNIQUE, selection TEXT NOT NULL,
        PRIMARY KEY(owner_id,order_id)
      );
      CREATE INDEX IF NOT EXISTS builda_orders_owner_status ON builda_orders(owner_id,status,created_at DESC);
      CREATE INDEX IF NOT EXISTS builda_orders_customer ON builda_orders(owner_id,customer_id,created_at DESC);
      CREATE TABLE IF NOT EXISTS builda_order_lines (
        order_id UUID NOT NULL REFERENCES builda_orders(id) ON DELETE CASCADE,
        line_no INTEGER NOT NULL, product_id TEXT NOT NULL, product_name TEXT NOT NULL,
        category_id TEXT, category_name TEXT NOT NULL, attributes JSONB NOT NULL DEFAULT '{}',
        quantity NUMERIC(24,9) NOT NULL CHECK(quantity > 0), unit TEXT NOT NULL,
        quantity_nanograms NUMERIC(30,0) NOT NULL CHECK(quantity_nanograms > 0),
        unit_price_cents BIGINT NOT NULL CHECK(unit_price_cents >= 0),
        line_total_cents BIGINT NOT NULL CHECK(line_total_cents >= 0),
        pricing_snapshot JSONB NOT NULL, PRIMARY KEY(order_id,line_no)
      );
      ALTER TABLE builda_order_lines ADD COLUMN IF NOT EXISTS category_id TEXT;
      CREATE TABLE IF NOT EXISTS builda_inventory_reservations (
        owner_id TEXT NOT NULL, order_id UUID NOT NULL REFERENCES builda_orders(id) ON DELETE CASCADE,
        product_id TEXT NOT NULL, quantity_nanograms NUMERIC(30,0) NOT NULL CHECK(quantity_nanograms > 0),
        status TEXT NOT NULL CHECK(status IN ('active','consumed','released')),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY(order_id,product_id)
      );
      CREATE INDEX IF NOT EXISTS builda_reservations_active ON builda_inventory_reservations(owner_id,product_id) WHERE status='active';
      CREATE TABLE IF NOT EXISTS builda_cart_actions (
        owner_id TEXT NOT NULL, update_key TEXT NOT NULL, customer_id TEXT NOT NULL,
        action TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY(owner_id,update_key)
      );
      CREATE TABLE IF NOT EXISTS builda_order_actions (
        owner_id TEXT NOT NULL, update_key TEXT NOT NULL, order_id UUID NOT NULL,
        action TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY(owner_id,update_key)
      );
      CREATE TABLE IF NOT EXISTS builda_notification_outbox (
        id UUID PRIMARY KEY, owner_id TEXT NOT NULL, notification_key TEXT NOT NULL,
        order_id UUID, recipient_id TEXT NOT NULL,
        recipient_role TEXT NOT NULL CHECK(recipient_role IN ('customer','owner')),
        kind TEXT NOT NULL, payload JSONB NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('pending','sending','delivered','failed','retryable')),
        attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts >= 0),
        max_attempts INTEGER NOT NULL DEFAULT 8 CHECK(max_attempts > 0),
        next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), lease_until TIMESTAMPTZ,
        failure_code TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), delivered_at TIMESTAMPTZ,
        UNIQUE(owner_id,notification_key)
      );
      CREATE INDEX IF NOT EXISTS builda_notification_due
        ON builda_notification_outbox(owner_id,next_attempt_at,created_at)
        WHERE status IN ('pending','retryable');
      CREATE INDEX IF NOT EXISTS builda_notification_failed
        ON builda_notification_outbox(owner_id,created_at DESC)
        WHERE status='failed';
      CREATE TABLE IF NOT EXISTS builda_application_schema_migrations (
        version INTEGER PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE builda_carts ADD COLUMN IF NOT EXISTS generation UUID NOT NULL DEFAULT gen_random_uuid();
      INSERT INTO builda_application_schema_migrations(version) VALUES (1) ON CONFLICT DO NOTHING;
      DO $builda$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM builda_application_schema_migrations WHERE version=2) THEN
          ALTER TABLE builda_notification_outbox
            DROP CONSTRAINT IF EXISTS builda_notification_outbox_status_check;
          ALTER TABLE builda_notification_outbox
            ADD CONSTRAINT builda_notification_outbox_status_check
            CHECK(status IN ('pending','sending','delivered','failed','retryable'));
          DROP INDEX IF EXISTS builda_notification_due;
          CREATE INDEX builda_notification_due
            ON builda_notification_outbox(owner_id,next_attempt_at,created_at)
            WHERE status IN ('pending','retryable');
          INSERT INTO builda_application_schema_migrations(version) VALUES (2);
        END IF;
      END;
      $builda$;
      `);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async #lockedState(ownerId, client) {
    const owner=String(ownerId);
    await client.query('INSERT INTO builda_ledger_heads(owner_id,revision) VALUES($1,0) ON CONFLICT(owner_id) DO NOTHING',[owner]);
    const head=await client.query('SELECT revision FROM builda_ledger_heads WHERE owner_id=$1 FOR UPDATE',[owner]);
    const expired=await client.query("UPDATE builda_orders SET status='expired',updated_at=NOW() WHERE owner_id=$1 AND status='pending' AND expires_at<=clock_timestamp() RETURNING id,customer_id",[owner]);
    for(const item of expired.rows) {
      await client.query("UPDATE builda_inventory_reservations SET status='released',updated_at=NOW() WHERE order_id=$1 AND status='active'",[item.id]);
      await enqueueExpiryNotifications(client,owner,item.id,item.customer_id);
    }
    const rows=await this.store.events(owner,client);
    if(rows.length!==Number(head.rows[0].revision)) throw new Error('Ledger revision does not match its event history.');
    return replay(rows,dayAt(Date.now()));
  }
  async #reserved(ownerId, productId, client) {
    const r=await client.query("SELECT COALESCE(SUM(quantity_nanograms),0)::text AS quantity FROM builda_inventory_reservations WHERE owner_id=$1 AND product_id=$2 AND status='active'",[String(ownerId),productId]);
    return BigInt(r.rows[0].quantity);
  }
  async catalog(ownerId) {
    return (await this.catalogLayout(ownerId)).items;
  }
  async catalogLayout(ownerId) {
    await this.expire(ownerId);
    const client=await this.pool.connect();
    let state,reserved;
    try{
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      ({state}=await this.store.state(ownerId,dayAt(Date.now()),{client}));
      reserved=await client.query("SELECT product_id,COALESCE(SUM(quantity_nanograms),0)::text AS quantity FROM builda_inventory_reservations WHERE owner_id=$1 AND status='active' GROUP BY product_id",[String(ownerId)]);
      await client.query('COMMIT');
    }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}finally{client.release();}
    const organization=state.catalogOrganization??[];
    const visible=organization.length?catalogVisibleProducts(state,organization):null;
    const held=new Map(reserved.rows.map(x=>[x.product_id,BigInt(x.quantity)]));
    const factors=RETAIL_UNITS;
    const items=state.products.filter(p=>p.active!==false&&p.published!==false&&(!visible||visible.has(p.id))).flatMap(p=>{
      const category=state.categories.find(x=>x.id===p.categoryId);
      if(!category||category.archived) return [];
      const available=BigInt(p.weight??0)-(held.get(p.id)??0n);
      if(available<=0n) return [];
      const pricing=p.pricing??{unitPrices:{}};
      return Object.entries(pricing.unitPrices??{}).filter(([unit,price])=>factors[unit]&&((p.inventoryUnit??'g')==='unit'?unit==='unit':unit!=='unit')&&available>=BigInt(factors[unit])&&Number(price)>0).map(([unit,price])=>({
        id:p.id,name:p.name,description:p.description??'',categoryId:category.id,category:category.name,attributes:p.attributes??{},pricing,unit,price,availableNanograms:available.toString(),
      }));
    });
    return {state,items,organization};
  }
  async cart(ownerId, customerId) {
    const r=await this.pool.query(`SELECT l.product_id,l.quantity::text,l.unit,c.generation
      FROM builda_cart_lines l JOIN builda_carts c USING(owner_id,customer_id)
      WHERE l.owner_id=$1 AND l.customer_id=$2 ORDER BY l.product_id`,[String(ownerId),String(customerId)]);
    return r.rows.map(row=>({...row,quantity:displayQuantity(row.quantity)}));
  }
  async #bumpCart(client, ownerId, customerId) {
    await client.query('UPDATE builda_carts SET generation=$3,updated_at=NOW() WHERE owner_id=$1 AND customer_id=$2',
      [String(ownerId),String(customerId),randomUUID()]);
  }
  async add(ownerId, customerId, productId, quantity, unit, updateKey=randomUUID()) {
    const client=await this.pool.connect();
    try {
      await client.query('BEGIN');
      const state=await this.#lockedState(ownerId,client);
      const prior=await client.query('SELECT 1 FROM builda_cart_actions WHERE owner_id=$1 AND update_key=$2',[String(ownerId),String(updateKey)]);
      if(prior.rowCount){await client.query('COMMIT');return this.cart(ownerId,customerId);}
      const p=state.products.find(x=>x.id===productId&&x.active!==false&&x.published!==false);
      const category=p&&state.categories.find(x=>x.id===p.categoryId&&!x.archived);
      if(!p||!category||(state.catalogOrganization?.length&&!catalogVisibleProducts(state,state.catalogOrganization).has(p.id))) throw new BuildaError('That product is no longer available.');
      if((p.inventoryUnit??'g')!==(unit==='unit'?'unit':'g'))throw new BuildaError((p.inventoryUnit??'g')==='unit'?'This product is sold by count. Choose unit.':'This product is sold by weight. Choose a weight unit.');
      if(!Object.hasOwn(p.pricing?.unitPrices??{},unit)||Number(p.pricing.unitPrices[unit])<=0) throw new BuildaError('That selling unit is not currently published.');
      const q=quantityInNanograms(String(quantity),unit), ng=BigInt(q);
      const reserved=await this.#reserved(ownerId,productId,client);
      if(ng+reserved>BigInt(p.weight)) throw new BuildaError('That quantity is no longer available.');
      const existing=await client.query('SELECT quantity::text,unit FROM builda_cart_lines WHERE owner_id=$1 AND customer_id=$2 AND product_id=$3',[String(ownerId),String(customerId),productId]);
      let totalNanograms=ng;
      let totalQuantity=decimalUnits(String(quantity));
      if(existing.rowCount) {
        if(existing.rows[0].unit!==unit) throw new BuildaError('Remove this item before changing its unit.');
        totalNanograms+=BigInt(quantityInNanograms(existing.rows[0].quantity,unit));
        totalQuantity+=decimalUnits(existing.rows[0].quantity);
      }
      if(totalNanograms+reserved>BigInt(p.weight)) throw new BuildaError('Your cart quantity exceeds current availability.');
      await client.query('INSERT INTO builda_carts(owner_id,customer_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[String(ownerId),String(customerId)]);
      await client.query(`INSERT INTO builda_cart_lines(owner_id,customer_id,product_id,quantity,unit) VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(owner_id,customer_id,product_id) DO UPDATE SET quantity=EXCLUDED.quantity,unit=EXCLUDED.unit`,
        [String(ownerId),String(customerId),productId,decimalString(totalQuantity),unit]);
      await client.query('INSERT INTO builda_cart_actions(owner_id,update_key,customer_id,action) VALUES($1,$2,$3,$4)',[String(ownerId),String(updateKey),String(customerId),'add']);
      await this.#bumpCart(client,ownerId,customerId);
      await client.query('COMMIT');
      return this.cart(ownerId,customerId);
    } catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;} finally{client.release();}
  }
  async decrease(ownerId,customerId,productId,updateKey=randomUUID()) {
    const client=await this.pool.connect();
    try {
      await client.query('BEGIN');
      await this.#lockedState(ownerId,client);
      const prior=await client.query('SELECT 1 FROM builda_cart_actions WHERE owner_id=$1 AND update_key=$2',[String(ownerId),String(updateKey)]);
      if(prior.rowCount){await client.query('COMMIT');return this.cart(ownerId,customerId);}
      const line=await client.query('SELECT quantity::text FROM builda_cart_lines WHERE owner_id=$1 AND customer_id=$2 AND product_id=$3 FOR UPDATE',[String(ownerId),String(customerId),productId]);
      if(line.rowCount) {
        const next=subtractDecimal(line.rows[0].quantity,'1');
        if(next==='0') await client.query('DELETE FROM builda_cart_lines WHERE owner_id=$1 AND customer_id=$2 AND product_id=$3',[String(ownerId),String(customerId),productId]);
        else await client.query('UPDATE builda_cart_lines SET quantity=$4 WHERE owner_id=$1 AND customer_id=$2 AND product_id=$3',[String(ownerId),String(customerId),productId,next]);
      }
      await client.query('INSERT INTO builda_cart_actions(owner_id,update_key,customer_id,action) VALUES($1,$2,$3,$4)',[String(ownerId),String(updateKey),String(customerId),'decrease']);
      await this.#bumpCart(client,ownerId,customerId);
      await client.query('COMMIT');
      return this.cart(ownerId,customerId);
    } catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;} finally{client.release();}
  }
  async remove(ownerId,customerId,productId,updateKey=randomUUID()) {
    const client=await this.pool.connect();
    try {
      await client.query('BEGIN');
      await this.#lockedState(ownerId,client);
      const prior=await client.query('SELECT 1 FROM builda_cart_actions WHERE owner_id=$1 AND update_key=$2',[String(ownerId),String(updateKey)]);
      if(prior.rowCount){await client.query('COMMIT');return this.cart(ownerId,customerId);}
      await client.query('DELETE FROM builda_cart_lines WHERE owner_id=$1 AND customer_id=$2 AND product_id=$3',[String(ownerId),String(customerId),productId]);
      await client.query('INSERT INTO builda_cart_actions(owner_id,update_key,customer_id,action) VALUES($1,$2,$3,$4)',[String(ownerId),String(updateKey),String(customerId),'remove']);
      await this.#bumpCart(client,ownerId,customerId);
      await client.query('COMMIT');
      return this.cart(ownerId,customerId);
    } catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;} finally{client.release();}
  }
  async submit(ownerId,customerId,customerName,idempotencyKey, expectedQuote = null) {
    const client=await this.pool.connect();
    try {
      await client.query('BEGIN');
      const owner=String(ownerId),customer=String(customerId);
      const state=await this.#lockedState(owner,client);
      const prior=await client.query('SELECT id,status,total_cents FROM builda_orders WHERE owner_id=$1 AND customer_id=$2 AND idempotency_key=$3',[owner,customer,idempotencyKey]);
      if(prior.rowCount){await client.query('COMMIT');return {id:prior.rows[0].id,duplicate:true,totalCents:Number(prior.rows[0].total_cents)};}
      const cart=await client.query('SELECT product_id,quantity::text,unit FROM builda_cart_lines WHERE owner_id=$1 AND customer_id=$2 ORDER BY product_id FOR UPDATE',[owner,customer]);
      if(!cart.rowCount) throw new BuildaError('Your cart is empty.');
      const lines=[];let total=0;
      const visible=state.catalogOrganization?.length?catalogVisibleProducts(state,state.catalogOrganization):null;
      for(const line of cart.rows){
        const p=state.products.find(x=>x.id===line.product_id&&x.active!==false&&x.published!==false);
        const c=p&&state.categories.find(x=>x.id===p.categoryId&&!x.archived);
        if(!p||!c||(visible&&!visible.has(p.id))) throw new BuildaError('A product in your cart is no longer published.');
        if((p.inventoryUnit??'g')!==(line.unit==='unit'?'unit':'g'))throw new BuildaError('Product inventory measure mismatch. Remove it and add it again.');
        const ng=BigInt(quantityInNanograms(line.quantity,line.unit));
        const reserved=await this.#reserved(owner,p.id,client);
        if(ng+reserved>BigInt(p.weight)) throw new BuildaError('Stock changed. Your cart was not submitted; review availability.');
        const quote=quotePrice(p.pricing,line.unit,line.quantity);
        const lineCents=quote.totalCents;
        if(lineCents<=0) throw new BuildaError('Products must have a positive configured price before they can be ordered.');
        total+=lineCents;
        if(!Number.isSafeInteger(total)) throw new BuildaError('Order total exceeds Builda’s supported financial precision.');
        lines.push({productId:p.id,name:p.name,category:c.name,attributes:p.attributes??{},quantity:line.quantity,unit:line.unit,nanograms:ng.toString(),unitPriceCents:Math.round(Number(quote.unitPrice)*100),lineTotalCents:lineCents,pricing:{...quote,unitPrices:p.pricing.unitPrices,quantityDiscounts:p.pricing.quantityDiscounts}});
      }
      const cartState=await client.query('SELECT generation FROM builda_carts WHERE owner_id=$1 AND customer_id=$2 FOR UPDATE',[owner,customer]);
      if(expectedQuote!==null && expectedQuote!==checkoutFingerprint(owner,customer,lines,cartState.rows[0]?.generation??'legacy')) {
        await client.query('ROLLBACK');
        return {needsReview:true};
      }
      const id=randomUUID();
      await client.query(`INSERT INTO builda_orders(id,owner_id,customer_id,customer_name,status,total_cents,expires_at,idempotency_key)
        VALUES($1,$2,$3,$4,'pending',$5,NOW()+($7 * INTERVAL '1 minute'),$6)`,
        [id,owner,customer,safe(customerName)||'Telegram customer',total,idempotencyKey,this.expiryMinutes]);
      for(let i=0;i<lines.length;i++){
        const x=lines[i];
        await client.query(`INSERT INTO builda_order_lines(order_id,line_no,product_id,product_name,category_id,category_name,attributes,quantity,unit,quantity_nanograms,unit_price_cents,line_total_cents,pricing_snapshot)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [id,i+1,x.productId,x.name,state.products.find(p=>p.id===x.productId).categoryId,x.category,JSON.stringify(x.attributes),x.quantity,x.unit,x.nanograms,x.unitPriceCents,x.lineTotalCents,JSON.stringify(x.pricing)]);
        await client.query(`INSERT INTO builda_inventory_reservations(owner_id,order_id,product_id,quantity_nanograms,status) VALUES($1,$2,$3,$4,'active')`,
          [owner,id,x.productId,x.nanograms]);
      }
      await enqueueOrderNotice(client,{owner,orderId:id,key:'order-submitted:'+id,recipient:owner,role:'owner',kind:'order_submitted',
        text:'NEW ORDER\nCustomer: '+(safe(customerName)||'Telegram customer')+'\nOpen Orders to review.'});
      await client.query('DELETE FROM builda_cart_lines WHERE owner_id=$1 AND customer_id=$2',[owner,customer]);
      await this.#bumpCart(client,owner,customer);
      await client.query('COMMIT');
      return {id,duplicate:false,totalCents:total};
    } catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;} finally{client.release();}
  }
  async list(ownerId, customerId=null, { activeOnly=false, after=null, paged=false }={}) {
    const args=[String(ownerId)];
    let where='owner_id=$1';
    if(customerId!==null){args.push(String(customerId));where+=' AND customer_id=$2';}
    if(activeOnly) where+=" AND status IN ('pending','accepted','processing','ready')";
    if(after!==null){
      if(!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(after)) throw new BuildaError('That orders page is no longer available.');
      args.push(after);
      where+=' AND (created_at,id) < (SELECT created_at,id FROM builda_orders WHERE owner_id=$1 AND id=$'+args.length+(customerId!==null?' AND customer_id=$2':'')+')';
    }
    const r=await this.pool.query(`SELECT id,customer_id,customer_name,status,payment_status,total_cents,created_at,expires_at FROM builda_orders WHERE ${where} ORDER BY created_at DESC,id DESC LIMIT ${activeOnly||paged||after!==null?31:30}`,args);
    return r.rows;
  }
  async detail(ownerId,id) {
    const o=await this.pool.query('SELECT * FROM builda_orders WHERE owner_id=$1 AND id=$2',[String(ownerId),id]);
    if(!o.rowCount) throw new BuildaError('Order not found.');
    const lines=await this.pool.query('SELECT * FROM builda_order_lines WHERE order_id=$1 ORDER BY line_no',[id]);
    return {order:o.rows[0],lines:lines.rows};
  }
  async customerDetail(ownerId,id,customerId) {
    const o=await this.pool.query(
      'SELECT * FROM builda_orders WHERE owner_id=$1 AND id=$2 AND customer_id=$3',
      [String(ownerId),id,String(customerId)],
    );
    if(!o.rowCount) throw new BuildaError('Order not found.');
    const lines=await this.pool.query('SELECT * FROM builda_order_lines WHERE order_id=$1 ORDER BY line_no',[id]);
    return {order:o.rows[0],lines:lines.rows};
  }
  async transition(ownerId,id,next,updateKey,{expectedStatus}={}) {
    const client=await this.pool.connect();
    try{
      await client.query('BEGIN');
      await this.#lockedState(ownerId,client);
      const prior=await client.query('SELECT 1 FROM builda_order_actions WHERE owner_id=$1 AND update_key=$2',[String(ownerId),String(updateKey)]);
      if(prior.rowCount){await client.query('COMMIT');return {duplicate:true};}
      const r=await client.query('SELECT status,customer_id FROM builda_orders WHERE owner_id=$1 AND id=$2 FOR UPDATE',[String(ownerId),id]);
      if(!r.rowCount) throw new BuildaError('Order not found.');
      const old=r.rows[0].status;
      if(expectedStatus!==undefined&&old!==expectedStatus)throw new BuildaError('The order changed after your review. Nothing was canceled or declined.');
      if(!TRANSITIONS[old]?.has(next)) throw new BuildaError('That order status transition is not allowed.');
      if(next==='declined'||next==='cancelled'){
        await client.query("UPDATE builda_inventory_reservations SET status='released',updated_at=NOW() WHERE order_id=$1 AND status='active'",[id]);
      }
      await client.query('UPDATE builda_orders SET status=$3,updated_at=NOW() WHERE owner_id=$1 AND id=$2',[String(ownerId),id,next]);
      await client.query('INSERT INTO builda_order_actions(owner_id,update_key,order_id,action) VALUES($1,$2,$3,$4)',[String(ownerId),String(updateKey),id,next]);
      await enqueueOrderNotice(client,{owner:ownerId,orderId:id,key:'order-transition:'+id+':'+next,
        recipient:r.rows[0].customer_id,role:'customer',kind:'order_status',
        text:'Your order is now '+next+'.'+(['declined','cancelled'].includes(next)?' Reserved items were released.':'')});
      await client.query('COMMIT');return {duplicate:false,status:next};
    }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
  }
  async cancelCustomer(ownerId,orderId,customerId,updateKey) {
    const client=await this.pool.connect();
    try {
      await client.query('BEGIN');
      await this.#lockedState(ownerId,client);
      const prior=await client.query('SELECT 1 FROM builda_order_actions WHERE owner_id=$1 AND update_key=$2',[String(ownerId),String(updateKey)]);
      if(prior.rowCount){await client.query('COMMIT');return {duplicate:true};}
      const r=await client.query('SELECT status FROM builda_orders WHERE owner_id=$1 AND id=$2 AND customer_id=$3 FOR UPDATE',[String(ownerId),orderId,String(customerId)]);
      if(!r.rowCount) throw new BuildaError('Order not found.');
      if(!['pending','accepted','processing','ready'].includes(r.rows[0].status)) throw new BuildaError('This order can no longer be cancelled.');
      await client.query("UPDATE builda_inventory_reservations SET status='released',updated_at=NOW() WHERE order_id=$1 AND status='active'",[orderId]);
      await client.query("UPDATE builda_orders SET status='cancelled',updated_at=NOW() WHERE owner_id=$1 AND id=$2",[String(ownerId),orderId]);
      await client.query('INSERT INTO builda_order_actions(owner_id,update_key,order_id,action) VALUES($1,$2,$3,$4)',[String(ownerId),String(updateKey),orderId,'cancelled']);
      await enqueueOrderNotice(client,{owner:ownerId,orderId,key:'order-cancelled-by-customer:'+orderId,
        recipient:ownerId,role:'owner',kind:'order_cancelled',text:'A customer cancelled an order. Its reserved inventory was released.'});
      await client.query('COMMIT');return {duplicate:false};
    } catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;} finally{client.release();}
  }
  async openSettlement(ownerId,orderId) {
    const lookup=await this.pool.query(`SELECT d.* FROM builda_settlement_drafts d
      JOIN builda_orders o ON o.id=d.order_id AND o.owner_id=d.owner_id
      WHERE d.owner_id=$1 AND d.order_id=$2 AND o.status='ready' AND o.payment_status='unpaid'`,[String(ownerId),orderId]);
    if(lookup.rowCount){
      const old=lookup.rows[0],selection=await readSettlement(this.secret,old);
      if(selection.creditRules===1)return {...old,selection};
      await this.pool.query('DELETE FROM builda_settlement_drafts WHERE owner_id=$1 AND order_id=$2 AND token=$3',
        [String(ownerId),orderId,old.token]);
    }
    const {order,lines}=await this.detail(ownerId,orderId);
    const total=Number(order.total_cents);
    if(order.status!=='ready'||order.payment_status!=='unpaid'||!Number.isSafeInteger(total)||total<=0)
      throw new BuildaError('This order is no longer ready for settlement.');
    const {state}=await this.store.state(ownerId);
    const accounts=state.accounts.filter(x=>x.domain==='business').map(x=>x.name);
    const effectiveCustomer=await resolveLedgerCustomer(this.pool,ownerId,order.customer_id);
    const credits=checkoutCredits(state,effectiveCustomer,total,lines.length);
    if(!accounts.length)throw new BuildaError('Add a business cash account before completing this order.');
    const token=randomUUID();
    const selection=await sealSettlement(this.secret,ownerId,orderId,token,{total,accounts,credits,customerId:effectiveCustomer,creditRules:1});
    const result=await this.pool.query(`INSERT INTO builda_settlement_drafts(owner_id,order_id,token,selection)
      SELECT $1,$2,$3,$4 FROM builda_orders WHERE owner_id=$1 AND id=$2 AND status='ready' AND payment_status='unpaid' FOR UPDATE
      ON CONFLICT(owner_id,order_id) DO UPDATE SET token=builda_settlement_drafts.token RETURNING *`,
      [String(ownerId),orderId,token,selection]);
    if(!result.rowCount)throw new BuildaError('This order is no longer ready for settlement.');
    return {...result.rows[0],selection:await readSettlement(this.secret,result.rows[0])};
  }
  async changeSettlement(ownerId,token,action,index) {
    const args=[String(ownerId),token];
    const get=await this.pool.query(`SELECT * FROM builda_settlement_drafts WHERE owner_id=$1 AND token=$2`,args);
    if(!get.rowCount)throw new BuildaError('This settlement screen is no longer current. Reopen the order.');
    const draft=get.rows[0], s=await readSettlement(this.secret,draft);
    if(action==='x'){
      const removed=await this.pool.query('DELETE FROM builda_settlement_drafts WHERE owner_id=$1 AND token=$2',args);
      if(!removed.rowCount)throw new BuildaError('This settlement screen is no longer current. Reopen the order.');
      return null;
    }
    if(s.creditRules!==1)throw new BuildaError('Settlement rules were updated. Reopen the order to review current options.');
    if(action==='p')return {...draft,selection:s};
    if(action==='a'&&s.account===undefined&&Object.hasOwn(s.accounts,index)) s.account=s.accounts[index];
    else if(action==='m'&&s.account&&s.method===undefined&&index<2) s.method=['pickup','delivery'][index];
    else if(action==='c'&&s.method&&s.credit===undefined&&s.selectedCredit===undefined&&(index===0||Object.hasOwn(s.credits,index-1))) {
      if(index===0)s.credit=null;
      else if(s.credits[index-1].type==='reward')s.credit={...s.credits[index-1]};
      else {s.selectedCredit=s.credits[index-1];s.amountDigits='';}
    }else if(['d','r','f','v'].includes(action)&&s.selectedCredit&&s.credit===undefined){
      if(action==='d'&&index<10&&s.amountDigits.length<12)s.amountDigits=(s.amountDigits+index).replace(/^0+/,'');
      else if(action==='r')s.amountDigits=s.amountDigits.slice(0,-1);
      else if(action==='f')s.credit={...s.selectedCredit};
      else if(action==='v'&&Number(s.amountDigits)>0&&Number(s.amountDigits)<=s.selectedCredit.amount)
        s.credit={...s.selectedCredit,amount:Number(s.amountDigits)};
      else throw new BuildaError('Enter a credit amount between one cent and the available amount.');
    }else if(action==='b'){
      if(s.credit!==undefined)delete s.credit;
      else if(s.selectedCredit!==undefined){delete s.selectedCredit;delete s.amountDigits;}
      else if(s.method!==undefined)delete s.method;
      else delete s.account;
    }else throw new BuildaError('This settlement choice is no longer available. Reopen the order.');
    const nextToken=randomUUID();
    const selection=await sealSettlement(this.secret,ownerId,draft.order_id,nextToken,s);
    const result=await this.pool.query('UPDATE builda_settlement_drafts SET token=$3,selection=$4 WHERE owner_id=$1 AND token=$2 RETURNING *',
      [...args,nextToken,selection]);
    if(!result.rowCount)throw new BuildaError('This settlement screen is no longer current. Reopen the order.');
    return {...result.rows[0],selection:s};
  }
  async confirmSettlement(ownerId,token) {
    const result=await this.pool.query('SELECT order_id FROM builda_settlement_drafts WHERE owner_id=$1 AND token=$2',[String(ownerId),token]);
    if(!result.rowCount)throw new BuildaError('This settlement screen is no longer current. Reopen the order to check its status.');
    return {orderId:result.rows[0].order_id,...await this.store.fulfillOrder(ownerId,result.rows[0].order_id,{settlementToken:token})};
  }
  async fulfill(ownerId,orderId,details) { return this.store.fulfillOrder(ownerId,orderId,details); }
  async expire(ownerId) {
    const client=await this.pool.connect();
    try {
      await client.query('BEGIN');
      const owner=String(ownerId);
      await client.query('INSERT INTO builda_ledger_heads(owner_id,revision) VALUES($1,0) ON CONFLICT(owner_id) DO NOTHING',[owner]);
      await client.query('SELECT revision FROM builda_ledger_heads WHERE owner_id=$1 FOR UPDATE',[owner]);
      const expired=await client.query("UPDATE builda_orders SET status='expired',updated_at=NOW() WHERE owner_id=$1 AND status='pending' AND expires_at<=clock_timestamp() RETURNING id,customer_id",[owner]);
      for(const item of expired.rows) {
        await client.query("UPDATE builda_inventory_reservations SET status='released',updated_at=NOW() WHERE order_id=$1 AND status='active'",[item.id]);
        await enqueueExpiryNotifications(client,owner,item.id,item.customer_id);
      }
      await client.query('COMMIT');
      return expired.rows;
    } catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;} finally{client.release();}
  }

  async claimNotifications(ownerId,limit=20,leaseSeconds=60) {
    const client=await this.pool.connect();
    try {
      await client.query('BEGIN');
      const owner=String(ownerId);
      await client.query(`UPDATE builda_notification_outbox
        SET status=CASE WHEN attempts>=max_attempts THEN 'failed' ELSE 'retryable' END,
            lease_until=NULL,next_attempt_at=NOW(),updated_at=NOW(),
            failure_code=CASE WHEN attempts>=max_attempts THEN COALESCE(failure_code,'DELIVERY_LEASE_EXPIRED') ELSE failure_code END
        WHERE owner_id=$1 AND status='sending' AND lease_until<=NOW()`,[owner]);
      const claimed=await client.query(`WITH due AS (
          SELECT id FROM builda_notification_outbox
          WHERE owner_id=$1 AND status IN ('pending','retryable') AND next_attempt_at<=NOW()
          ORDER BY created_at,id LIMIT $2 FOR UPDATE SKIP LOCKED
        )
        UPDATE builda_notification_outbox AS n
        SET status='sending',attempts=n.attempts+1,
            lease_until=NOW()+make_interval(secs=>$3),updated_at=NOW()
        FROM due WHERE n.id=due.id
        RETURNING n.id,n.recipient_id,n.payload,n.attempts,n.max_attempts`,
        [owner,Math.max(1,Math.min(100,limit)),Math.max(15,leaseSeconds)]);
      await client.query('COMMIT');
      return claimed.rows;
    } catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;} finally{client.release();}
  }

  async markNotificationDelivered(id) {
    const result=await this.pool.query(`UPDATE builda_notification_outbox
      SET status='delivered',delivered_at=NOW(),lease_until=NULL,failure_code=NULL,updated_at=NOW()
      WHERE id=$1 AND status='sending'`,[id]);
    return result.rowCount===1;
  }

  async markNotificationFailed(id,error) {
    const status=Number(error?.status ?? error?.statusCode ?? error?.response?.status);
    const code=Number.isInteger(status)?'TELEGRAM_HTTP_'+status:
      (typeof error?.code==='string'&&/^[A-Z0-9_]{1,48}$/.test(error.code)?error.code:'TELEGRAM_DELIVERY_FAILED');
    const permanent=Number.isInteger(status)&&status>=400&&status<500&&status!==429;
    const result=await this.pool.query(`UPDATE builda_notification_outbox
      SET status=CASE WHEN attempts>=max_attempts OR $3::boolean THEN 'failed' ELSE 'retryable' END,
          next_attempt_at=NOW()+make_interval(secs=>LEAST(3600,30*power(2,GREATEST(attempts-1,0))::integer)),
          lease_until=NULL,failure_code=$2,updated_at=NOW()
      WHERE id=$1 AND status='sending'
      RETURNING status,attempts,max_attempts`,[id,code,permanent]);
    return result.rows[0] ?? null;
  }

  async deliverNotifications(api,ownerId,limit=20) {
    const result={claimed:0,delivered:0,retryable:0,failed:0};
    // Claim one row immediately before sending. Claiming a batch and then
    // sending sequentially can let later leases expire while waiting in memory.
    for(let index=0;index<Math.max(1,Math.min(100,limit));index++) {
      const [item]=await this.claimNotifications(ownerId,1);
      if(!item) break;
      result.claimed++;
      try {
        const body=String(item.payload?.text ?? 'Builda notification');
        if(item.recipient_role==='owner'&&String(item.recipient_id)===String(ownerId)) {
          await api.sendMessage(item.recipient_id,body,ownerNotificationKeyboard);
        } else {
          await api.sendMessage(item.recipient_id,body);
        }
        if(await this.markNotificationDelivered(item.id)) result.delivered++;
      } catch(error) {
        const state=await this.markNotificationFailed(item.id,error);
        if(state?.status==='failed') result.failed++;
        else if(state) result.retryable++;
      }
    }
    return result;
  }

  async failedNotifications(ownerId,limit=20) {
    const result=await this.pool.query(`SELECT id,order_id,recipient_role,kind,attempts,max_attempts,failure_code,created_at
      FROM builda_notification_outbox WHERE owner_id=$1 AND status='failed'
      ORDER BY created_at DESC LIMIT $2`,[String(ownerId),Math.max(1,Math.min(50,limit))]);
    return result.rows;
  }

  async failedNotificationPage(ownerId,{before=null}={}) {
    if(before!==null&&!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(before))
      throw new BuildaError('That notification page is no longer available.');
    const result=await this.pool.query(`SELECT id,order_id,recipient_role,kind,attempts,max_attempts,failure_code,created_at
      FROM builda_notification_outbox WHERE owner_id=$1 AND status='failed'
      AND ($2::uuid IS NULL OR (created_at,id) < (
        SELECT created_at,id FROM builda_notification_outbox WHERE owner_id=$1 AND id=$2))
      ORDER BY created_at DESC,id DESC LIMIT 9`,[String(ownerId),before]);
    const items=result.rows.slice(0,8);
    return {items,next:result.rows.length>8?items.at(-1).id:null};
  }

  async retryFailedNotification(ownerId,id) {
    const result=await this.pool.query(`UPDATE builda_notification_outbox
      SET status='pending',attempts=0,max_attempts=8,next_attempt_at=NOW(),
          lease_until=NULL,failure_code=NULL,updated_at=NOW()
      WHERE owner_id=$1 AND id=$2 AND status='failed' RETURNING id`,[String(ownerId),id]);
    return result.rowCount===1;
  }

}
