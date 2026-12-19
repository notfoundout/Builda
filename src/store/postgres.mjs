import { CUSTOMER_IDENTITY_SCHEMA, resolveLedgerCustomer, protectLinkedCustomers } from '../customer-identity.mjs';
import { enqueueOrderNotice } from '../order-outbox.mjs';
import { OWNER_FORM_SCHEMA } from '../owner-form-store.mjs';
import { migrateAccountingDrafts } from '../accounting-drafts.mjs';
const INITIAL_SCHEMA = `
CREATE TABLE IF NOT EXISTS builda_ledger_heads (
  owner_id TEXT PRIMARY KEY,
  revision BIGINT NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS builda_events (
  owner_id TEXT NOT NULL,
  seq BIGINT NOT NULL CHECK (seq > 0),
  id UUID NOT NULL,
  created BIGINT NOT NULL,
  request_key TEXT,
  event TEXT NOT NULL,
  PRIMARY KEY (owner_id, seq),
  UNIQUE (owner_id, id),
  UNIQUE (owner_id, request_key),
  FOREIGN KEY (owner_id) REFERENCES builda_ledger_heads(owner_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS builda_events_owner_date ON builda_events(owner_id, seq DESC);
CREATE TABLE IF NOT EXISTS builda_schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO builda_schema_migrations(version) VALUES (1) ON CONFLICT DO NOTHING;
`;
// This short-lived workflow table is additive; full archives from before it remain compatible.
const RESTORE_PREVIEW_SCHEMA = `
CREATE TABLE IF NOT EXISTS builda_restore_previews (
  owner_id TEXT PRIMARY KEY,
  update_id BIGINT NOT NULL,
  staged_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  token UUID,
  expires_at TIMESTAMPTZ,
  archive TEXT
);
`;
import { checkPeriodWrite, periodEnd, periodStatus } from '../period-close.mjs';
import { readSettlement } from '../settlement-draft.mjs';
const OWNER_DASHBOARD_SCHEMA = `
CREATE TABLE IF NOT EXISTS builda_owner_dashboard (
  owner_id TEXT PRIMARY KEY,
  message_id BIGINT CHECK (message_id > 0),
  creation_ticket UUID,
  creation_started_at TIMESTAMPTZ
);
`;
import { ledgerKey, seal, unseal, unsealAuthenticated } from '../../builda-crypto.mjs';
import { replay, dayAt, BuildaError, correctionEdits } from '../../builda-engine.mjs';
import { rewardReview } from '../../builda-loyalty.mjs';
import { gramsStringFromNanograms } from '../../builda-catalog.mjs';

async function backupDigest(events) {
  // Hash a fixed tuple representation, not untrusted property ordering.
  const rows = events.map(r => [r.seq,r.id,r.created,r.event]);
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(rows)));
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2,'0')).join('');
}

function cents(value) {
  if (typeof value !== 'string' || !/^\d{1,9}(\.\d{1,2})?$/.test(value)) throw new BuildaError('Enter a valid USD amount.');
  const [whole, fraction = ''] = value.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}
function validateCatalogLabel(value, kind) {
  if (typeof value !== 'string' || !value.trim() || value.length > 100 || /[|\u0000-\u001F\u007F]/.test(value))
    throw new BuildaError(kind + ' must be 1–100 characters and cannot contain pipes or line breaks.');
}
function validateNewEvent(input, eventId) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BuildaError('Invalid ledger event.');
  const event = structuredClone(input);
  const validateProductTransaction = (transaction) => {
    if (!transaction || !['openingStock', 'purchase', 'sale'].includes(transaction.kind)) return;
    if (typeof transaction.productId !== 'string' || !transaction.productId.trim() ||
        !transaction.productSnapshot || typeof transaction.productSnapshot !== 'object' ||
        Array.isArray(transaction.productSnapshot) ||
        transaction.productSnapshot.productId !== transaction.productId) {
      throw new BuildaError('New inventory transactions require an immutable product ID and matching classification snapshot.');
    }
  };
  const validateSale = (sale, fallbackOrderId) => {
    if (!sale || sale.kind !== 'sale') return;
    const received = cents(sale.received);
    const applied = sale.creditApplied == null || sale.creditApplied === '' ? 0 : cents(sale.creditApplied);
    if (received + applied !== cents(sale.amount))
      throw new BuildaError('New customer sales must be fully settled by cash and/or one customer credit.');
    sale.settled = true;
    if (typeof sale.orderId !== 'string' || !sale.orderId.trim()) {
      sale.orderId = fallbackOrderId;
      sale.closeOrder = true;
    }
  };
  if (['refund', 'returnStock'].includes(event.kind))
    throw new BuildaError('New refund and physical-return records are disabled; issue customer credit instead.');
  validateProductTransaction(event);
  if (event.kind === 'sale') validateSale(event, eventId);
  if (event.kind === 'customer' && (typeof event.customerId !== 'string' || !event.customerId.trim()))
    throw new BuildaError('New customer records require an immutable customer ID.');
  if (event.kind === 'categoryCreate') {
    validateCatalogLabel(event.name, 'Category name');
    if (typeof event.categoryId !== 'string' || !event.categoryId.trim())
      throw new BuildaError('New categories require a stable category ID.');
  }
  if (event.kind === 'categoryRename') validateCatalogLabel(event.name, 'Category name');
  if (event.kind === 'product') validateCatalogLabel(event.name, 'Product name');
  if (event.kind === 'product' &&
      (typeof event.categoryId !== 'string' || !event.categoryId.trim() ||
       typeof event.productId !== 'string' || !event.productId.trim()))
    throw new BuildaError('New products require a category and immutable product ID.');
  if (event.kind === 'correct' || event.kind === 'correctGroup') {
    for (const edit of correctionEdits(event)) {
      if (edit.replacement && ['refund', 'returnStock'].includes(edit.replacement.kind))
        throw new BuildaError('Corrections cannot introduce refunds or physical returns.');
      if (edit.replacement && ['creditIssue', 'creditAdjustment', 'rewardIssue', 'rewardValueApproved', 'loyaltyAdjustment'].includes(edit.replacement.kind))
        throw new BuildaError('Credit and loyalty liability events must be appended directly with their dedicated commands.');
      if (edit.replacement && ['openingStock', 'purchase', 'sale'].includes(edit.replacement.kind) &&
          (edit.replacement.productId != null || edit.replacement.productSnapshot != null))
        validateProductTransaction(edit.replacement);
      if (edit.replacement?.kind === 'sale') validateSale(edit.replacement, edit.target);
      if (edit.replacement?.kind === 'customer' &&
        (typeof edit.replacement.customerId !== 'string' || !edit.replacement.customerId.trim()))
        throw new BuildaError('Corrected customer records require an immutable customer ID.');
      if (edit.replacement?.kind === 'categoryCreate') {
        validateCatalogLabel(edit.replacement.name, 'Category name');
        if (typeof edit.replacement.categoryId !== 'string' || !edit.replacement.categoryId.trim())
          throw new BuildaError('Corrected new categories require a stable category ID.');
      }
      if (edit.replacement?.kind === 'categoryRename') validateCatalogLabel(edit.replacement.name, 'Category name');
      if (edit.replacement?.kind === 'product') validateCatalogLabel(edit.replacement.name, 'Product name');
      if (edit.replacement?.kind === 'product' &&
          (typeof edit.replacement.categoryId !== 'string' || !edit.replacement.categoryId.trim() ||
           typeof edit.replacement.productId !== 'string' || !edit.replacement.productId.trim()))
        throw new BuildaError('Corrected new products require a category and immutable product ID.');
    }
  }
  return event;
}

export class PostgresStore {
  constructor(pool, secret) {
    if (!pool || typeof pool.connect !== 'function') throw new TypeError('A PostgreSQL pool is required.');
    this.pool = pool;
    this.secret = secret;
  }

  async migrate() {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(746271, 1)');
      await client.query(INITIAL_SCHEMA);
      await client.query(RESTORE_PREVIEW_SCHEMA);
      await client.query(OWNER_DASHBOARD_SCHEMA);
      await client.query(OWNER_FORM_SCHEMA);
      await client.query(CUSTOMER_IDENTITY_SCHEMA);
      await migrateAccountingDrafts(client);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async ownerDashboard(ownerId) {
    const { rows } = await this.pool.query(
      `SELECT message_id,creation_ticket,(creation_started_at <= clock_timestamp()-interval '2 minutes') AS reset_ready
         FROM builda_owner_dashboard WHERE owner_id=$1`,
      [String(ownerId)],
    );
    return { messageId: rows[0]?.message_id == null ? null : Number(rows[0].message_id),
      pending: rows[0]?.creation_ticket != null,
      ...(rows[0]?.reset_ready && rows[0]?.creation_ticket ? { resetTicket: rows[0].creation_ticket } : {}) };
  }

  async adoptDashboard(ownerId, messageId) {
    const result = await this.pool.query(
      `INSERT INTO builda_owner_dashboard(owner_id,message_id) VALUES($1,$2)
        ON CONFLICT(owner_id) DO UPDATE SET message_id=EXCLUDED.message_id
        WHERE builda_owner_dashboard.message_id IS NULL AND builda_owner_dashboard.creation_ticket IS NULL`,
      [String(ownerId), messageId],
    );
    return result.rowCount === 1;
  }

  async claimDashboard(ownerId, expectedMessageId, ticket) {
    const owner = String(ownerId);
    const result = expectedMessageId === null ? await this.pool.query(
      `INSERT INTO builda_owner_dashboard(owner_id,creation_ticket,creation_started_at) VALUES($1,$2,clock_timestamp())
        ON CONFLICT(owner_id) DO UPDATE SET creation_ticket=EXCLUDED.creation_ticket,creation_started_at=EXCLUDED.creation_started_at
        WHERE builda_owner_dashboard.message_id IS NULL AND builda_owner_dashboard.creation_ticket IS NULL`,
      [owner, ticket],
    ) : await this.pool.query(
      'UPDATE builda_owner_dashboard SET creation_ticket=$3,creation_started_at=clock_timestamp() WHERE owner_id=$1 AND message_id=$2 AND creation_ticket IS NULL',
      [owner, expectedMessageId, ticket],
    );
    return result.rowCount === 1;
  }

  async finishDashboard(ownerId, ticket, messageId) {
    const result = await this.pool.query(
      'UPDATE builda_owner_dashboard SET message_id=$3,creation_ticket=NULL,creation_started_at=NULL WHERE owner_id=$1 AND creation_ticket=$2',
      [String(ownerId), ticket, messageId],
    );
    return result.rowCount === 1;
  }

  async abandonDashboardClaim(ownerId, ticket) {
    const result = await this.pool.query(
      `UPDATE builda_owner_dashboard SET creation_ticket=NULL,creation_started_at=NULL
       WHERE owner_id=$1 AND creation_ticket=$2 AND creation_started_at <= clock_timestamp()-interval '2 minutes'`,
      [String(ownerId), ticket],
    );
    return result.rowCount === 1;
  }

  async events(ownerId, client = this.pool) {
    const { rows } = await client.query(
      'SELECT owner_id, seq, id, created, event FROM builda_events WHERE owner_id=$1 ORDER BY seq ASC',
      [String(ownerId)],
    );
    return this.decodeRows(rows);
  }

  async decodeRows(rows) {
    const key = await ledgerKey(this.secret);
    return Promise.all(rows.map(async (row) => ({
      seq: Number(row.seq),
      id: row.id,
      created: Number(row.created),
      event: await unseal(key, { admin: row.owner_id, id: row.id, created: Number(row.created), event: row.event }),
    })));
  }

  async state(ownerId, today = dayAt(Date.now()), {asOf=today,client=this.pool}={}) {
    // A single PostgreSQL statement sees one MVCC snapshot. Separate pool
    // reads can pair a committed head with pre-commit events or vice versa.
    const { rows: snapshot } = await client.query(
      `SELECT h.revision, e.owner_id, e.seq, e.id, e.created, e.event
         FROM builda_ledger_heads h
         LEFT JOIN builda_events e ON e.owner_id=h.owner_id
        WHERE h.owner_id=$1
        ORDER BY e.seq ASC`,
      [String(ownerId)],
    );
    const revision = Number(snapshot[0]?.revision ?? 0);
    const eventRows = snapshot.filter((row) => row.seq != null);
    if (!Number.isSafeInteger(revision) || revision !== eventRows.length ||
        eventRows.some((row, index) => Number(row.seq) !== index + 1))
      throw new Error('Ledger revision does not match its event history.');
    const rows = await this.decodeRows(eventRows);
    const state = replay(rows, today, {asOf});
    return { version: revision, state, rows };
  }

  async monthStatus(ownerId, month) {
    const today=dayAt(Date.now());
    const snapshot=await this.state(ownerId,today);
    return periodStatus(snapshot.rows,month,today);
  }

  async reconcileMonthAccount(ownerId, month, accountName, statementCents, expectedRevision, statementRef, requestKey) {
    const today=dayAt(Date.now()), date=periodEnd(month,today);
    if(!Number.isSafeInteger(statementCents) || Math.abs(statementCents)>99_999_999_999 ||
       typeof statementRef!=='string' || !statementRef.trim() || statementRef.length>120)
      throw new BuildaError('Enter a valid statement balance and a short statement reference.');
    return this.append(ownerId,{kind:'reconcile',date,account:accountName,
      amount:(statementCents/100).toFixed(2),note:'Month-end statement checked',
      statementRef:statementRef.trim(),managedPeriod:true},{expectedRevision,requestKey});
  }

  async closeMonth(ownerId, month, expectedRevision, requestKey) {
    return this.append(ownerId,{kind:'monthClose',date:dayAt(Date.now()),period:month,
      managedPeriod:true,note:'Owner confirmed completed month'},{expectedRevision,requestKey});
  }

  async reopenMonth(ownerId, month, reason, expectedRevision, requestKey) {
    if(typeof reason!=='string'||!reason.trim()||reason.length>100)
      throw new BuildaError('Enter a short reason for reopening.');
    return this.append(ownerId,{kind:'monthReopen',date:dayAt(Date.now()),period:month,
      managedPeriod:true,note:reason.trim()},{expectedRevision,requestKey});
  }

  async findRecordedRequest(ownerId, requestKey) {
    const {rows}=await this.pool.query('SELECT 1 FROM builda_events WHERE owner_id=$1 AND request_key=$2',[String(ownerId),requestKey]);
    return rows.length>0;
  }

  async recordedRequestEvent(ownerId, requestKey) {
    const {rows}=await this.pool.query(
      'SELECT owner_id,seq,id,created,event FROM builda_events WHERE owner_id=$1 AND request_key=$2',
      [String(ownerId),requestKey],
    );
    return rows.length?(await this.decodeRows(rows))[0].event:null;
  }

  async protectedOrderSaleIds(ownerId, candidates, client=this.pool) {
    const ids=[...new Set(candidates.filter(id=>typeof id==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)))];
    if(!ids.length)return new Set();
    const table=await client.query("SELECT to_regclass('builda_orders') IS NOT NULL AS available");
    if(!table.rows[0]?.available)return new Set();
    const {rows}=await client.query(`
      SELECT DISTINCT line.sale_id::text
      FROM builda_orders AS orders
      CROSS JOIN LATERAL unnest(orders.sale_event_ids) AS line(sale_id)
      WHERE orders.owner_id=$1 AND (orders.status='completed' OR orders.payment_status='paid')
        AND orders.sale_event_ids && $2::uuid[] AND line.sale_id=ANY($2::uuid[])
    `,[String(ownerId),ids]);
    return new Set(rows.map(row=>row.sale_id));
  }

  async append(ownerId, event, {id=crypto.randomUUID(), ...options}={}) {
    return this.#appendEntries(ownerId,[{id,event}],options);
  }

  async appendManualSale(ownerId, events, options={}) {
    if(!Array.isArray(events)||events.length<2||events.length>8||!events[0]?.orderId||
      events.some((e,i)=>e?.kind!=='sale'||e.settled!==true||e.orderId!==events[0].orderId||
        e.account!==events[0].account||e.method!==events[0].method||e.date!==events[0].date||
        e.customerId!==events[0].customerId||e.customer!==events[0].customer||e.closeOrder!==(i===events.length-1)))
      throw new BuildaError('Confirm a settled sale with two to eight product lines.');
    return this.#appendEntries(ownerId,events.map(event=>({id:crypto.randomUUID(),event})),options);
  }

  async #appendEntries(ownerId, entries, { requestKey = crypto.randomUUID(), created = Date.now(), expectedRevision } = {}) {
    const owner = String(ownerId);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        'INSERT INTO builda_ledger_heads(owner_id,revision) VALUES($1,0) ON CONFLICT(owner_id) DO NOTHING',
        [owner],
      );
      const head = await client.query(
        'SELECT revision FROM builda_ledger_heads WHERE owner_id=$1 FOR UPDATE',
        [owner],
      );
      const duplicate = await client.query(
        'SELECT seq,id FROM builda_events WHERE owner_id=$1 AND request_key=$2',
        [owner, requestKey],
      );
      if (duplicate.rowCount) {
        await client.query('COMMIT');
        return { duplicate: true, seq: Number(duplicate.rows[0].seq), id: duplicate.rows[0].id };
      }
      const seq = Number(head.rows[0].revision) + 1;
      const current = await this.events(owner, client);
      if (current.length !== Number(head.rows[0].revision)) throw new Error('Ledger revision does not match its event history.');
      const candidates=entries.map(({id,event},i)=>({seq:seq+i,id,created,event:validateNewEvent(event,id)}));
      const [{id,event:validatedEvent}]=candidates;
      const today = dayAt(Date.now());
      const isPeriodAction = validatedEvent.managedPeriod===true;
      if (expectedRevision!==undefined || isPeriodAction) {
        if (!Number.isSafeInteger(expectedRevision) || expectedRevision!==seq-1)
          throw Object.assign(new BuildaError('The ledger changed. Review the latest records before confirming.'),{code:'STALE_LEDGER_REVISION'});
      }
      for(const c of candidates)checkPeriodWrite(current,c.event);
      const edits=correctionEdits(validatedEvent);
      if(edits && (await this.protectedOrderSaleIds(owner,edits.map(edit=>edit.target),client)).size)
        throw new BuildaError('This sale settles a completed order. Generic corrections cannot reverse it.');

      if(isPeriodAction && validatedEvent.kind==='reconcile') {
        const status=periodStatus(current,validatedEvent.date.slice(0,7),today);
        const account=status.accounts.find(a=>a.name===validatedEvent.account);
        const amount=String(validatedEvent.amount);
        const statement=amount.startsWith('-')?-cents(amount.slice(1)):cents(amount);
        if(!account || account.ledgerCents!==statement)
          throw new BuildaError('Statement balance differs. Record a documented correction before reconciling.');
      }
      if(isPeriodAction && validatedEvent.kind==='monthClose') {
        const status=periodStatus(current,validatedEvent.period,today);
        if(!status.accounts.length || status.accounts.some(a=>!a.reconciled))
          throw new BuildaError('Reconcile each cash account at month-end before closing.');
      }
      if (validatedEvent.kind === 'rewardValueApproved') {
        if (validatedEvent.date !== today) throw new BuildaError('Fixed reward-value approval must be recorded on the current business date.');
        const currentState = replay(current, today);
        if (currentState.rewardValue !== null) throw new BuildaError('The fixed reward value has already been approved and cannot be changed.');
        const review = rewardReview(currentState, today);
        const proposed = cents(validatedEvent.amount);
        if (review.recommendedMaximum === null || proposed > review.recommendedMaximum)
          throw new BuildaError('Reward value exceeds available evidence or the evidence-based financial ceiling. Run /rewardreview.');
      }
      const candidateState = replay([...current, ...candidates], today);
      if(edits)await protectLinkedCustomers(client,owner,candidateState);
      // Reservations are committed claims on stock. Every ledger write shares this
      // owner-head lock, so a sale, loss, correction or adjustment cannot consume
      // quantities already promised to active customer orders.
      const reservationTable = await client.query("SELECT to_regclass('builda_inventory_reservations') AS name");
      if (reservationTable.rows[0].name) {
        const reservations = await client.query(
          "SELECT product_id, COALESCE(SUM(quantity_nanograms),0)::text AS quantity FROM builda_inventory_reservations WHERE owner_id=$1 AND status='active' GROUP BY product_id",
          [owner],
        );
        for (const reservation of reservations.rows) {
          const product = candidateState.products.find((item) => item.id === reservation.product_id);
          const remaining = BigInt(product?.weight ?? 0);
          if (BigInt(reservation.quantity) > remaining)
            throw new BuildaError('This ledger change would consume inventory reserved for customer orders. Review /orders first.');
        }
      }
      const key = await ledgerKey(this.secret);
      for(const [index, row] of candidates.entries()) {
        const encrypted=await seal(key,{admin:owner,id:row.id,created},row.event);
        await client.query('INSERT INTO builda_events(owner_id,seq,id,created,request_key,event) VALUES($1,$2,$3,$4,$5,$6)',
          [owner,row.seq,row.id,created,index===0?requestKey:requestKey+':line:'+String(index+1),encrypted]);
      }
      await client.query(
        'UPDATE builda_ledger_heads SET revision=$2,updated_at=NOW() WHERE owner_id=$1',
        [owner, candidates.at(-1).seq],
      );
      await client.query('COMMIT');
      return { duplicate: false, seq, id };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      if (error instanceof BuildaError) throw error;
      throw error;
    } finally {
      client.release();
    }
  }

  async fulfillOrder(ownerId, orderId, { account, method, cashReceived, creditId = '', creditApplied = '0', requestKey = 'fulfill:' + orderId, settlementToken = null } = {}) {
    if (!settlementToken && (!account || !['pickup','delivery'].includes(method))) throw new BuildaError('Choose a business cash account and pickup or delivery.');
    const owner=String(ownerId), client=await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('INSERT INTO builda_ledger_heads(owner_id,revision) VALUES($1,0) ON CONFLICT(owner_id) DO NOTHING',[owner]);
      const head=await client.query('SELECT revision FROM builda_ledger_heads WHERE owner_id=$1 FOR UPDATE',[owner]);
      const orderResult=await client.query('SELECT * FROM builda_orders WHERE owner_id=$1 AND id=$2 FOR UPDATE',[owner,orderId]);
      if(!orderResult.rowCount) throw new BuildaError('Order not found.');
      const order=orderResult.rows[0];
      if(order.status==='completed') {
        if (order.payment_status !== 'paid' || !Array.isArray(order.sale_event_ids) || !order.sale_event_ids.length)
          throw new BuildaError('This historical order is marked completed without a verified settlement. Review its ledger history before correcting it.');
        await client.query('COMMIT');
        return {duplicate:true,sales:order.sale_event_ids};
      }
      if(order.status!=='ready') throw new BuildaError('Only ready orders can be fulfilled.');
      if(order.payment_status==='paid') throw new BuildaError('This order is already paid.');
      let selectionLedgerCustomer;
      if(settlementToken){
        const draft=await client.query('SELECT owner_id,order_id,token,selection FROM builda_settlement_drafts WHERE owner_id=$1 AND order_id=$2 AND token=$3 FOR UPDATE',[owner,orderId,settlementToken]);
        const selection=await readSettlement(this.secret,draft.rows[0]);
        if(selection?.creditRules!==1||!selection.account||!['pickup','delivery'].includes(selection.method)||selection.credit===undefined||
           selection.total!==Number(order.total_cents)) throw new BuildaError('This settlement screen is no longer current. Reopen the order.');
        selectionLedgerCustomer=selection.customerId;
        account=selection.account;method=selection.method;creditId=selection.credit?.id??'';
        const applied=selection.credit?.amount??0;
        creditApplied=(applied/100).toFixed(2);
        cashReceived=((selection.total-applied)/100).toFixed(2);
      }
      const lines=await client.query('SELECT * FROM builda_order_lines WHERE order_id=$1 ORDER BY line_no',[orderId]);
      if(!lines.rowCount) throw new BuildaError('Order has no line items.');
      const reservations=await client.query("SELECT product_id,quantity_nanograms::text FROM builda_inventory_reservations WHERE order_id=$1 AND status='active' FOR UPDATE",[orderId]);
      const reservationMap=new Map(reservations.rows.map(x=>[x.product_id,BigInt(x.quantity_nanograms)]));
      if(reservationMap.size!==lines.rowCount || lines.rows.some(line=>reservationMap.get(line.product_id)!==BigInt(line.quantity_nanograms)))
        throw new BuildaError('The order reservation does not match its immutable line quantities. Fulfillment was stopped.');
      const creditCents=cents(String(creditApplied));
      const cashCents=cents(String(cashReceived));
      const totalCents=Number(order.total_cents);
      if(!Number.isSafeInteger(totalCents)||creditCents>totalCents||cashCents+creditCents!==totalCents) throw new BuildaError('Cash received plus customer credit must equal the full order total.');
      if(creditCents>0&&!creditId) throw new BuildaError('A customer credit ID is required when applying credit.');
      if(creditId&&creditCents<=0) throw new BuildaError('Enter a positive credit amount when supplying a credit ID.');
      let creditRemaining=creditCents;
      const current=await this.events(owner,client);
      if(current.length!==Number(head.rows[0].revision)) throw new Error('Ledger revision does not match its event history.');
      const today=dayAt(Date.now());
      checkPeriodWrite(current,{kind:'sale',date:today});
      const state=replay(current,today);
      // Telegram identity is immutable. Never merge two Telegram users merely
      // because their display names match an existing customer record.
      const customerId=await resolveLedgerCustomer(client,owner,order.customer_id);
      if(settlementToken && (selectionLedgerCustomer??'telegram:'+order.customer_id)!==customerId)
        throw new BuildaError('The customer link changed. Reopen settlement before continuing.');
      const existingTelegramCustomer=state.customers.find(x=>x.id===customerId);
      if(customerId!=='telegram:'+order.customer_id&&!existingTelegramCustomer)
        throw new BuildaError('The linked customer profile is unavailable. Settlement stopped.');
      const normalizedName=String(order.customer_name).normalize('NFKC').trim().toLocaleLowerCase('en-US');
      const nameCollision=state.customers.some(x=>
        x.id!==customerId&&x.name.normalize('NFKC').trim().toLocaleLowerCase('en-US')===normalizedName
      );
      const customerName=existingTelegramCustomer?.name??(
        nameCollision?String(order.customer_name)+' (Telegram '+order.customer_id+')':String(order.customer_name)
      );
      const ids=[];
      let candidateRows=current.slice(), seq=Number(head.rows[0].revision);
      for(let i=0;i<lines.rows.length;i++) {
        const line=lines.rows[i], id=crypto.randomUUID(), created=Date.now();
        const lineCents=Number(line.line_total_cents);
        const lineCredit=Math.min(lineCents,creditRemaining);
        creditRemaining-=lineCredit;
        const amount=(lineCents/100).toFixed(2);
        const received=((lineCents-lineCredit)/100).toFixed(2);
        const saleQuantity=gramsStringFromNanograms(line.quantity_nanograms), saleUnit=line.unit==='unit'?'unit':'g';
        const currentProduct=state.products.find(x=>x.id===line.product_id);
        const currentCategory=currentProduct&&state.categories.find(x=>x.id===currentProduct.categoryId);
        if(!currentProduct||!currentCategory) throw new BuildaError('The ordered product no longer exists in the catalog.');
        // The order line remains an immutable checkout snapshot. The ledger sale
        // uses the catalog identity at the sale's ledger position, as required by
        // the existing replay validator.
        const productSnapshot={productId:currentProduct.id,name:currentProduct.name,categoryId:currentProduct.categoryId,categoryName:currentCategory.name,attributes:currentProduct.attributes??{}};
        const event=validateNewEvent({
          kind:'sale',date:today,product:currentProduct.name,productId:line.product_id,productSnapshot,
          quantity:saleQuantity,unit:saleUnit,enteredQuantity:String(line.quantity),enteredUnit:line.unit,
          amount,received,settled:true,method,account,
          customer:customerName,customerId,creditId:lineCredit>0?creditId:'',creditApplied:(lineCredit/100).toFixed(2),orderId:String(order.id),closeOrder:i===lines.rows.length-1,
        },id);
        const row={seq:++seq,id,created,event};
        candidateRows.push(row);
        const nextState=replay(candidateRows,today);
        const other=await client.query("SELECT COALESCE(SUM(quantity_nanograms),0)::text AS quantity FROM builda_inventory_reservations WHERE owner_id=$1 AND product_id=$2 AND status='active' AND order_id<>$3",[owner,line.product_id,orderId]);
        const product=nextState.products.find(x=>x.id===line.product_id);
        if(BigInt(product?.weight??0)<BigInt(other.rows[0].quantity)) throw new BuildaError('Other customer reservations would be affected. Fulfillment was stopped.');
        const key=await ledgerKey(this.secret);
        const encrypted=await seal(key,{admin:owner,id,created},event);
        await client.query('INSERT INTO builda_events(owner_id,seq,id,created,request_key,event) VALUES($1,$2,$3,$4,$5,$6)',[owner,seq,id,created,requestKey+':'+line.line_no,encrypted]);
        ids.push(id);
      }
      if(creditRemaining!==0) throw new BuildaError('Credit allocation did not reconcile to the order total.');
      await client.query('UPDATE builda_ledger_heads SET revision=$2,updated_at=NOW() WHERE owner_id=$1',[owner,seq]);
      await client.query("UPDATE builda_inventory_reservations SET status='consumed',updated_at=NOW() WHERE order_id=$1 AND status='active'",[orderId]);
      await client.query("UPDATE builda_orders SET status='completed',payment_status='paid',sale_event_ids=$3,updated_at=NOW() WHERE owner_id=$1 AND id=$2",[owner,orderId,ids]);
      await client.query('INSERT INTO builda_order_actions(owner_id,update_key,order_id,action) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[owner,requestKey,orderId,'completed']);
      await client.query('DELETE FROM builda_settlement_drafts WHERE owner_id=$1 AND order_id=$2',[owner,orderId]);
      await enqueueOrderNotice(client,{owner,orderId,key:'order-fulfilled:'+orderId,
        recipient:order.customer_id,role:'customer',kind:'order_fulfilled',text:'Your order is complete. Payment and fulfillment are recorded.'});
      await client.query('COMMIT');
      return {duplicate:false,sales:ids};
    } catch(error) { await client.query('ROLLBACK').catch(()=>{}); throw error; }
    finally { client.release(); }
  }

  async backup(ownerId) {
    const owner = String(ownerId);
    const client = await this.pool.connect();
    let rows, revision;
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const head = await client.query('SELECT revision FROM builda_ledger_heads WHERE owner_id=$1', [owner]);
      revision = Number(head.rows[0]?.revision ?? 0);
      ({ rows } = await client.query(
        'SELECT seq,id,created,request_key,event FROM builda_events WHERE owner_id=$1 ORDER BY seq', [owner],
      ));
      if (!Number.isSafeInteger(revision) || revision !== rows.length) throw new Error('Ledger revision does not match its event history.');
      await client.query('COMMIT');
    } catch(error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    const events = rows.map(r => ({seq:Number(r.seq), id:r.id, created:Number(r.created), event:r.event}));
    if (events.some((r, i) => r.seq !== i + 1 || !Number.isSafeInteger(r.created)))
      throw new BuildaError('Ledger history is incomplete; no backup was created.');
    if (events.some(r => typeof r.event !== 'string' || !r.event.startsWith('v1.')))
      throw new BuildaError('Legacy unencrypted records require a verified offline migration before backup.');
    const exportedAt = new Date().toISOString();
    const manifest = await seal(await ledgerKey(this.secret), {admin:owner, id:'builda-backup-manifest-v2', created:exportedAt}, {
      revision, digest: await backupDigest(events), requestKeys: rows.map(r => r.request_key),
    });
    return {format:'builda-encrypted-ledger-v2', ownerId:owner, revision, exportedAt, events, manifest};
  }

  async validateRestore(owner, backup) {
    if (backup?.format === 'builda-encrypted-ledger-v1')
      throw new BuildaError('Legacy backup has no authenticated manifest. Use an independently verified offline recovery procedure.');
    if (!backup || backup.format !== 'builda-encrypted-ledger-v2' || backup.ownerId !== owner ||
        !Array.isArray(backup.events) || !Number.isSafeInteger(backup.revision) || backup.revision !== backup.events.length ||
        typeof backup.exportedAt !== 'string' || typeof backup.manifest !== 'string')
      throw new BuildaError('Backup format, revision or owner does not match this account.');
    // Use the exact rows validated below even if the caller retains its upload object.
    backup = structuredClone(backup);
    const key = await ledgerKey(this.secret);
    const decoded = [];
    let manifest;
    try {
      manifest = await unsealAuthenticated(key, {admin:owner,id:'builda-backup-manifest-v2',created:backup.exportedAt,event:backup.manifest});
      if (manifest.revision !== backup.revision || !Array.isArray(manifest.requestKeys) ||
          manifest.requestKeys.length !== backup.revision || manifest.digest !== await backupDigest(backup.events))
        throw new Error('Manifest mismatch');
      const keys = new Set();
      const ids = new Set();
      for (let i=0; i<backup.events.length; i++) {
        const row = backup.events[i], requestKey = manifest.requestKeys[i];
        if (row.seq !== i+1 || !Number.isSafeInteger(row.created) || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(row.id) ||
            ids.has(row.id.toLowerCase()) || (requestKey !== null && (typeof requestKey !== 'string' || keys.has(requestKey))))
          throw new Error('Invalid backup row');
        ids.add(row.id.toLowerCase());
        if (requestKey !== null) keys.add(requestKey);
        const event = await unsealAuthenticated(key, {admin:owner,id:row.id,created:row.created,event:row.event});
        decoded.push({seq:row.seq,id:row.id,created:row.created,event});
      }
      replay(decoded, dayAt(Date.now()));
    } catch {
      throw new BuildaError('Backup integrity could not be verified. No records were restored.');
    }
    return { backup, manifest };
  }

  async writeValidatedRestore(client, owner, { backup, manifest }) {
    await client.query('INSERT INTO builda_ledger_heads(owner_id,revision) VALUES($1,0) ON CONFLICT(owner_id) DO NOTHING', [owner]);
    const head = await client.query('SELECT revision FROM builda_ledger_heads WHERE owner_id=$1 FOR UPDATE', [owner]);
    if (Number(head.rows[0].revision) !== 0) throw new BuildaError('Restore requires an empty Builda ledger.');
    for (let i=0; i<backup.events.length; i++) {
      const row = backup.events[i];
      await client.query('INSERT INTO builda_events(owner_id,seq,id,created,request_key,event) VALUES($1,$2,$3,$4,$5,$6)',
        [owner,row.seq,row.id,row.created,manifest.requestKeys[i],row.event]);
    }
    await client.query('UPDATE builda_ledger_heads SET revision=$2,updated_at=NOW() WHERE owner_id=$1', [owner,backup.revision]);
    return {restored:backup.revision};
  }

  async restore(ownerId, backup) {
    const owner = String(ownerId);
    const validated = await this.validateRestore(owner, backup);
    return this.restoreTransaction(client => this.writeValidatedRestore(client, owner, validated));
  }

  async restoreTransaction(write) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await write(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async stageRestore(ownerId, backup, updateId) {
    const owner = String(ownerId);
    if (!Number.isSafeInteger(updateId) || updateId < 0) throw new BuildaError('Restore request is not current.');
    const validated = await this.validateRestore(owner, backup);
    // Keep encrypted rows and the encrypted manifest only; never persist decrypted balances.
    const {format,ownerId:archiveOwner,revision,exportedAt,events,manifest} = validated.backup;
    const archive = JSON.stringify({format,ownerId:archiveOwner,revision,exportedAt,manifest,
      events:events.map(({seq,id,created,event})=>({seq,id,created,event}))});
    const token = crypto.randomUUID();
    const {rows} = await this.pool.query(`
      INSERT INTO builda_restore_previews(owner_id,update_id,token,expires_at,archive)
      VALUES($1,$2,$3,clock_timestamp() + interval '15 minutes',$4)
      ON CONFLICT(owner_id) DO UPDATE SET update_id=EXCLUDED.update_id,staged_at=EXCLUDED.staged_at,token=EXCLUDED.token,
        expires_at=EXCLUDED.expires_at,archive=EXCLUDED.archive
      WHERE builda_restore_previews.update_id < EXCLUDED.update_id
        OR builda_restore_previews.staged_at < clock_timestamp() - interval '7 days'
      RETURNING token
    `, [owner,updateId,token,archive]);
    return rows.length ? { token, records: revision } : null;
  }

  async cancelRestore(ownerId, token) {
    const {rowCount} = await this.pool.query(`
      UPDATE builda_restore_previews SET token=NULL,expires_at=NULL,archive=NULL
      WHERE owner_id=$1 AND token=$2
    `,[String(ownerId),token]);
    return rowCount === 1;
  }

  async purgeExpiredRestorePreviews(ownerId) {
    const {rowCount} = await this.pool.query(`
      UPDATE builda_restore_previews SET token=NULL,expires_at=NULL,archive=NULL
      WHERE owner_id=$1 AND archive IS NOT NULL AND expires_at <= clock_timestamp()
    `,[String(ownerId)]);
    return rowCount;
  }

  async confirmRestore(ownerId, token) {
    const owner = String(ownerId);
    return this.restoreTransaction(async client => {
      const {rows} = await client.query(`
        SELECT archive,expires_at > clock_timestamp() AS fresh
        FROM builda_restore_previews WHERE owner_id=$1 AND token=$2 FOR UPDATE
      `,[owner,token]);
      if (!rows.length) return null;
      await client.query('UPDATE builda_restore_previews SET token=NULL,expires_at=NULL,archive=NULL WHERE owner_id=$1',[owner]);
      if (!rows[0].fresh) return null;
      const validated = await this.validateRestore(owner,JSON.parse(rows[0].archive));
      return this.writeValidatedRestore(client,owner,validated);
    });
  }
}

export async function createPool(connectionString) {
  const { Pool } = await import('pg');
  return new Pool({
    connectionString,
    max: 3,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
    ssl: process.env.PGSSLMODE === 'disable' ? false : { rejectUnauthorized: true },
  });
}
