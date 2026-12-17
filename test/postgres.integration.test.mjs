import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createPool, PostgresStore } from '../src/store/postgres.mjs';
import { dayAt } from '../builda-engine.mjs';

const enabled = Boolean(process.env.TEST_DATABASE_URL);
test('PostgreSQL append, replay, idempotency, concurrent writes and encrypted restore', { skip: !enabled }, async () => {
  const pool = await createPool(process.env.TEST_DATABASE_URL);
  const secret = 'b'.repeat(64);
  const store = new PostgresStore(pool, secret);
  const owner = 'test-' + randomUUID();
  // The owner identifier is an internal test tenant, not a Telegram identity.
  try {
    await store.migrate();
    await store.append(owner, { kind: 'account', date: '2026-12-16', name: 'Business Cash', domain: 'business', amount: '1000.00' }, { requestKey: 'account-1' });
    const duplicate = await store.append(owner, { kind: 'expense', date: '2026-12-16', account: 'Business Cash', category: 'must-not-write', amount: '1.00' }, { requestKey: 'account-1' });
    assert.equal(duplicate.duplicate, true);

    await store.append(owner, { kind: 'product', date: '2026-12-16', name: 'Flower' }, { requestKey: 'product-1' });
    await store.createCatalogCategory(owner, 'Flower');
    await store.registerCatalogProduct(owner, 'Flower', 'Flower');
    const unitPrices = [
      ['g', '10.00'], ['eighth', '25.00'], ['quarter', '45.00'], ['half', '80.00'],
      ['oz', '140.00'], ['qp', '400.00'], ['hp', '700.00'], ['p', '1200.00'],
    ];
    for (const [unit, price] of unitPrices) await store.setCatalogPrice(owner, 'Flower', unit, price);
    await assert.rejects(store.setCatalogPrice(owner, 'Flower', 'invalid', '1.00'), /Choose g/);
    const catalogBefore = await store.getCatalog(owner);
    assert.equal(catalogBefore.categories.length, 1);
    assert.equal(catalogBefore.products[0].prices.length, 8);
    assert.equal(catalogBefore.products[0].prices.find((tier) => tier.unit === 'eighth').priceCents, 2500);
    await store.setCatalogArchived(owner, catalogBefore.products[0].id, true);
    await store.append(owner, { kind: 'customer', date: '2026-12-16', customerId: 'customer-jordan', name: 'Jordan', contact: '555-0100', note: 'regular' }, { requestKey: 'customer-1' });
    await store.append(owner, { kind: 'openingStock', date: '2026-12-16', product: 'Flower', quantity: '10', unit: 'g', amount: '100.00' }, { requestKey: 'stock-1' });
    await store.append(owner, { kind: 'sale', date: '2026-12-16', product: 'Flower', quantity: '2', unit: 'g', amount: '40.00', received: '40.00', method: 'pickup', account: 'Business Cash', customer: 'Jordan' }, { requestKey: 'sale-1' });

    const before = await store.state(owner, '2026-12-16');
    assert.equal(before.version, 5);
    assert.equal(before.state.products[0].weight, 8_000_000_000);
    assert.equal(before.state.products[0].cost, 8_000);
    assert.equal(before.state.customers[0].sales, 1);
    assert.equal(before.state.customers[0].revenue, 4_000);

    const concurrent = await Promise.all([
      store.append(owner, { kind: 'inflow', date: '2026-12-16', account: 'Business Cash', amount: '1.00' }, { requestKey: 'concurrent-a' }),
      store.append(owner, { kind: 'inflow', date: '2026-12-16', account: 'Business Cash', amount: '2.00' }, { requestKey: 'concurrent-b' }),
    ]);
    assert.deepEqual(concurrent.map((x) => x.seq).sort((a,b) => a-b), [6, 7]);

    await assert.rejects(
      store.append(owner, { kind: 'sale', date: '2026-12-16', product: 'Flower', quantity: '999', unit: 'g', amount: '1.00', received: '1.00', method: 'pickup', account: 'Business Cash' }, { requestKey: 'invalid-sale' }),
    );
    await assert.rejects(
      store.append(owner, { kind: 'sale', date: '2026-12-16', product: 'Flower', quantity: '1', unit: 'g', amount: '10.00', received: '9.99', method: 'pickup', account: 'Business Cash' }, { requestKey: 'partial-sale' }),
      /fully settled/,
    );
    await assert.rejects(
      store.append(owner, { kind: 'refund', date: '2026-12-16', sale: 'sale-1', amount: '1.00', account: 'Business Cash' }, { requestKey: 'new-refund' }),
      /disabled/,
    );
    await assert.rejects(
      store.append(owner, { kind: 'returnStock', date: '2026-12-16', sale: 'sale-1', quantity: '1', unit: 'g' }, { requestKey: 'new-return' }),
      /disabled/,
    );
    await assert.rejects(
      store.append(owner, { kind: 'customer', date: '2026-12-16', name: 'Missing ID' }, { requestKey: 'customer-without-id' }),
      /immutable customer ID/,
    );
    await assert.rejects(
      store.append(owner, { kind: 'rewardValueApproved', date: dayAt(Date.now()), amount: '5.00', note: 'Bypass attempt' }, { requestKey: 'unqualified-reward-value' }),
      /evidence-based financial ceiling|Run \/rewardreview/i,
    );
    const afterInvalid = await store.state(owner, '2026-12-16');
    assert.equal(afterInvalid.version, 7);

    const backup = await store.backup(owner);
    const client = await pool.connect();
    try {
      await client.query('DELETE FROM builda_catalog_prices WHERE owner_id=$1', [owner]);
      await client.query('DELETE FROM builda_catalog_products WHERE owner_id=$1', [owner]);
      await client.query('DELETE FROM builda_catalog_categories WHERE owner_id=$1', [owner]);
      await client.query('DELETE FROM builda_events WHERE owner_id=$1', [owner]);
      await client.query('UPDATE builda_ledger_heads SET revision=0 WHERE owner_id=$1', [owner]);
    } finally {
      client.release();
    }
    const restored = await store.restore(owner, backup);
    assert.equal(restored.restored, 7);
    const afterRestore = await store.state(owner, '2026-12-16');
    assert.equal(afterRestore.state.summary.businessCash, 104300);
    assert.equal(afterRestore.state.products[0].weight, 8_000_000_000);
    const catalogAfter = await store.getCatalog(owner);
    assert.equal(catalogAfter.categories[0].name, 'Flower');
    assert.equal(catalogAfter.products[0].prices[0].priceCents, 2500);
    assert.equal(catalogAfter.products[0].archived, true);
  } finally {
    await pool.query('DELETE FROM builda_catalog_prices WHERE owner_id=$1', [owner]).catch(() => {});
    await pool.query('DELETE FROM builda_catalog_products WHERE owner_id=$1', [owner]).catch(() => {});
    await pool.query('DELETE FROM builda_catalog_categories WHERE owner_id=$1', [owner]).catch(() => {});
    await pool.query('DELETE FROM builda_ledger_heads WHERE owner_id=$1', [owner]).catch(() => {});
    await pool.end();
  }
});
