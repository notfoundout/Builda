import test from 'node:test';
import assert from 'node:assert/strict';
import { PostgresStore } from '../src/store/postgres.mjs';
import { ledgerKey, seal } from '../builda-crypto.mjs';

const secret = 'b'.repeat(64);
const who = 'owner';
const day = '2026-12-18';
const event = { kind: 'account', date: day, name: 'Cash', domain: 'business', amount: '11.22' };
async function fixture() {
  return { owner_id: who, seq: '1', revision: '1', id: 'cc70d96d-b37c-4cb1-a739-b9435806575c', created: '1797552000000',
    event: await seal(await ledgerKey(secret), { admin: who, id: 'cc70d96d-b37c-4cb1-a739-b9435806575c', created: 1797552000000 }, event) };
}

test('report observes a coherent revision and decrypted events with exactly one query', async () => {
  const row = await fixture();
  let reads = 0;
  const store = new PostgresStore({
    connect() { assert.fail('report needs only one pooled SQL statement'); },
    async query(sql, values) {
      if (++reads > 1) assert.fail('split report reads may straddle a concurrent commit');
      assert.match(sql, /LEFT JOIN builda_events e ON e.owner_id=h.owner_id/);
      assert.deepEqual(values, [who]);
      return { rows: [row] };
    },
  }, secret);
  const report = await store.state(who, day);
  assert.equal(reads, 1);
  assert.equal(report.version, 1);
  assert.equal(report.state.summary.businessCash, 1122);
});

test('snapshot distinguishes empty ledgers from corrupt sequences', async () => {
  let rows = [{ revision: '0', seq: null }];
  const store = new PostgresStore({ connect() {}, async query() { return { rows }; } }, secret);
  assert.equal((await store.state(who, day)).version, 0);
  rows = [];
  assert.equal((await store.state(who, day)).version, 0);
  rows = [{ ...await fixture(), seq: '2' }];
  await assert.rejects(store.state(who, day), /Ledger revision does not match/);
});

test('a writer may commit after the snapshot without invalidating that report', { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const { createPool } = await import('../src/store/postgres.mjs');
  const pool = await createPool(process.env.TEST_DATABASE_URL);
  const id = 'report-' + crypto.randomUUID();
  try {
    const writer = new PostgresStore(pool, secret);
    await writer.migrate();
    await writer.append(id, event, { requestKey: 'opening' });
    let inserted = false;
    const reader = new PostgresStore({
      connect: () => pool.connect(),
      async query(sql, values) {
        const result = await pool.query(sql, values);
        if (!inserted) {
          inserted = true;
          await writer.append(id, { kind:'inflow', date:day, account:'Cash', amount:'1.00' }, { requestKey:'later' });
        }
        return result;
      },
    }, secret);
    const earlier = await reader.state(id, day);
    assert.equal(earlier.version, 1);
    assert.equal(earlier.state.summary.businessCash, 1122);
    const later = await writer.state(id, day);
    assert.equal(later.version, 2);
    assert.equal(later.state.summary.businessCash, 1222);
  } finally {
    await pool.query('DELETE FROM builda_ledger_heads WHERE owner_id=$1',[id]).catch(() => {});
    await pool.end();
  }
});

test('a legacy completed but unpaid order is not reported as a successful retry', async () => {
  const seen = [];
  const client = { release() {}, async query(sql) {
    seen.push(sql);
    if (sql.includes('FROM builda_orders')) return {
      rowCount: 1, rows: [{ status:'completed', payment_status:'unpaid', sale_event_ids:[] }],
    };
    return { rows: [] };
  }};
  const store = new PostgresStore({ async connect() { return client; } }, secret);
  await assert.rejects(store.fulfillOrder(who, 'historical', {
    account:'Cash', method:'pickup', cashReceived:'20.00',
  }), /completed without a verified settlement/);
  assert.equal(seen.at(-1), 'ROLLBACK');
  assert.ok(!seen.includes('COMMIT'));
});
