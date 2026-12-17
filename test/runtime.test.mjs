import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.mjs';
import { executeText, executeCallback } from '../src/commands.mjs';
import { businessRecommendations, replenishmentAssessment } from '../src/recommendations.mjs';
import { handleUpdate } from '../src/app.mjs';
import { replay } from '../builda-engine.mjs';

test('configuration rejects missing secrets and malformed owner IDs', () => {
  assert.throws(() => loadConfig({}), /BUILDA_OWNER_TELEGRAM_ID/);
  assert.throws(() => loadConfig({
    BUILDA_OWNER_TELEGRAM_ID: 'owner', TELEGRAM_BOT_TOKEN: '123456:abcdefghijklmnopqrstuvwxyz',
    BUILDA_LEDGER_KEY: 'a'.repeat(64), DATABASE_URL: 'postgres://localhost/builda',
  }), /numeric Telegram user ID/);
  const config = loadConfig({
    BUILDA_OWNER_TELEGRAM_ID: '123456', TELEGRAM_BOT_TOKEN: '123456:abcdefghijklmnopqrstuvwxyz',
    BUILDA_LEDGER_KEY: 'a'.repeat(64), DATABASE_URL: 'postgres://localhost/builda',
  });
  assert.equal(config.ownerId, '123456');
});

test('record commands map to validated, idempotent ledger events', async () => {
  const calls = [];
  const store = {
    append: async (owner, event, options) => { calls.push({ owner, event, options }); return { duplicate: false, seq: calls.length, id: 'ledger-' + calls.length }; },
    state: async () => ({ state: { customers: [{ id: 'customer-jane', name: 'Jane Doe' }] } }),
  };
  const ctx = { store, ownerId: '42', updateId: 987, today: '2026-12-16' };
  await executeText('/newcustomer Jane Doe | 202-555-0100 | wholesale account', ctx);
  await executeText('/sale Flower | 3.5 | g | 35.00 | 35.00 | pickup | Cash | Jane Doe', ctx);
  assert.equal(calls[0].event.kind, 'customer');
  assert.equal(calls[0].event.name, 'Jane Doe');
  assert.equal(typeof calls[0].event.customerId, 'string');
  assert.equal(calls[1].event.kind, 'sale');
  assert.equal(calls[1].event.quantity, '3.5');
  assert.equal(calls[1].event.customer, 'Jane Doe');
  assert.equal(calls[1].event.customerId, 'customer-jane');
  assert.equal(calls[1].event.settled, true);
  assert.equal(calls[1].event.closeOrder, true);
  assert.equal(calls[1].options.requestKey, '987');
});

test('command validation refuses malformed money and missing fields', async () => {
  const store = { append: async () => { throw new Error('should not append'); } };
  const ctx = { store, ownerId: '42', updateId: 1, today: '2026-12-16' };
  await assert.rejects(executeText('/expense Cash | fuel | -5', ctx), /valid USD amount/);
  await assert.rejects(executeText('/purchase Flower | 1 | g | 10.00', ctx), /Syntax:/);
});

test('catalog requires categories, configures exact-cent measurement prices and navigates inline', async () => {
  const products = [];
  const catalog = {
    categories: [{ id: 'category-1', name: 'Flower' }],
    products: [],
  };
  const store = {
    append: async (_owner, event) => {
      if (event.kind === 'product') products.push({ name: event.name, weight: 0, cost: 0 });
      return { duplicate: false, seq: products.length, id: 'ledger-' + products.length };
    },
    state: async () => ({ state: { products, customers: [] } }),
    getCatalog: async () => catalog,
    registerCatalogProduct: async (_owner, name, categoryName) => {
      const product = { id: 'catalog-1', name, categoryId: 'category-1', categoryName, archived: false, prices: [] };
      catalog.products = [product];
      return product;
    },
    setCatalogPrice: async (_owner, name, unit, amount) => {
      const [whole, fraction = ''] = amount.split('.');
      const priceCents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
      catalog.products[0].prices = [{ unit, priceCents }];
      return { unit, priceCents };
    },
    setCatalogArchived: async (_owner, id, archived) => {
      catalog.products[0].archived = archived;
      return { id, archived };
    },
  };
  const ctx = { store, ownerId: '42', updateId: 400, today: '2026-12-16' };
  await assert.rejects(executeText('/product Flower', ctx), /Category name/);
  assert.equal(products.length, 0);
  await executeText('/product Flower | Flower', ctx);
  assert.equal(products.length, 1);
  await executeText('/price Flower | eighth | 25.00', ctx);
  assert.equal(catalog.products[0].prices[0].priceCents, 2500);
  const home = await executeText('/catalog', ctx);
  assert.equal(home.keyboard.inline_keyboard[0][0].callback_data, 'catalog:category:category-1');
  const detail = await executeCallback('catalog:product:catalog-1', ctx);
  assert.ok(detail.text.includes('⅛ oz — $25.00'));
  const archived = await executeCallback('catalog:archive:catalog-1', ctx);
  assert.equal(catalog.products[0].archived, true);
  assert.match(archived.text, /Status: Archived/);
});

test('30-day stock review does not create arbitrary markdown prices or buy quantities', () => {
  const state = {
    products: [{ name: 'Slow mover', weight: 10_000_000_000, cost: 1000, sold: 0, revenue: 0, lastSale: null, stockedSince: '2026-10-01' }],
    sales: [], customers: [], payables: [], summary: { businessCash: 0 },
  };
  const recs = businessRecommendations(state, '2026-12-16');
  assert.equal(recs.length, 1);
  assert.equal(recs[0].action, 'HOLD; PAUSE REORDERING');
  assert.match(recs[0].priceGuidance, /Insufficient realized price/);
  const replenishment = replenishmentAssessment(state);
  assert.equal(replenishment[0].recommendation, 'DO NOT REORDER: no recent demand is recorded');
  assert.ok(replenishment[0].missingInputs.includes('supplier lead time (optional; improves reorder timing)'));
});

test('Telegram update handler rejects non-owner and non-private contexts', async () => {
  let sent = 0;
  const api = { sendMessage: async () => { sent++; }, answerCallback: async () => {} };
  await handleUpdate({ update_id: 1, message: { from: { id: 9 }, chat: { id: 9, type: 'private' }, text: '/report' } }, {
    api, store: {}, ownerId: '42',
  });
  await handleUpdate({ update_id: 2, message: { from: { id: 42 }, chat: { id: -100, type: 'supergroup' }, text: '/report' } }, {
    api, store: {}, ownerId: '42',
  });
  assert.equal(sent, 1);
});

test('inline catalog callbacks are acknowledged before database reads and edit the same message', async () => {
  const order = [];
  const api = {
    answerCallback: async () => { order.push('ack'); },
    editMessage: async () => { order.push('edit'); },
    sendMessage: async () => { order.push('send'); },
  };
  const store = {
    state: async () => { order.push('state'); return { state: { products: [] } }; },
    getCatalog: async () => { order.push('catalog'); return { categories: [], products: [] }; },
  };
  await handleUpdate({
    update_id: 77,
    callback_query: {
      id: 'callback-1',
      data: 'catalog',
      from: { id: 42 },
      message: { message_id: 9, chat: { id: 42, type: 'private' } },
    },
  }, { api, store, ownerId: '42' });
  assert.equal(order[0], 'ack');
  assert.ok(order.indexOf('ack') < order.indexOf('state'));
  assert.equal(order.at(-1), 'edit');
});

test('30-day age is evaluated privately and is not emitted as a legacy stock alert', () => {
  const state = replay([
    { seq: 1, id: 'p', event: { kind: 'product', date: '2026-10-01', name: 'Aged stock' } },
    { seq: 2, id: 's', event: { kind: 'openingStock', date: '2026-10-01', product: 'Aged stock', quantity: '1', unit: 'g', amount: '2.00' } },
  ], '2026-12-16');
  assert.equal(state.insights.some((x) => x.kind === 'inventory'), false);
  assert.equal(businessRecommendations(state, '2026-12-16')[0].action, 'HOLD; PAUSE REORDERING');
});


test('new sale commands reject partial customer payments before ledger append', async () => {
  const calls = [];
  const store = { append: async (...args) => { calls.push(args); return { duplicate: false, seq: 1 }; } };
  const ctx = { store, ownerId: '42', updateId: 123, today: '2026-12-16' };
  await assert.rejects(executeText('/sale Flower | 3.5 | g | 100.00 | 99.99 | pickup | Cash | Jane', ctx), /paid in full|Partial payments are not accepted/);
  assert.equal(calls.length, 0);
  await executeText('/sale Flower | 3.5 | g | 100.00 | 100.00 | pickup | Cash', ctx);
  assert.equal(calls.length, 1);
});

test('correction commands cannot reintroduce partial sales, refunds or physical returns', async () => {
  const store = { append: async () => ({ duplicate: false, seq: 1 }) };
  const ctx = { store, ownerId: '42', updateId: 124, today: '2026-12-16' };
  await assert.rejects(
    executeText('/correct sale-id | fix amount | {"kind":"sale","date":"2026-12-16","product":"Flower","quantity":"1","unit":"g","amount":"100.00","received":"50.00","method":"pickup","account":"Cash"}', ctx),
    /fully settled|Partial payments are not accepted/,
  );
  await assert.rejects(
    executeText('/correct sale-id | no refunds | {"kind":"refund","date":"2026-12-16","sale":"sale-id","amount":"10.00","account":"Cash"}', ctx),
    (error) => /refund and physical-return corrections are disabled/i.test(error.message) && /creditissue/.test(error.message) && /creditadjust/.test(error.message),
  );
  await assert.rejects(
    executeText('/correct sale-id | no returns | {"kind":"returnStock","date":"2026-12-16","sale":"sale-id","quantity":"1","unit":"g"}', ctx),
    /refund and physical-return corrections are disabled/i,
  );
});

test('customer-credit commands resolve immutable identities and reject unsupported reward approval without evidence', async () => {
  const calls = [];
  const store = {
    state: async () => ({ state: { customers: [{ id: 'customer-1', name: 'Jordan' }], customerCredits: [],
      loyaltyEntitlements: [], loyaltyOrders: [], loyaltyStamps: [], loyaltyExceptions: [],
      summary: { sustainable: null, businessCash: 0, customerCreditLiability: 0, loyaltyRewardPayable: 0 },
      settings: null, monthly: [], sales: [], rewardValue: null } }),
    append: async (_owner, event) => { calls.push(event); return { seq: calls.length, id: 'credit-1' }; },
  };
  const ctx = { store, ownerId: '42', updateId: 999, today: '2026-12-16' };
  await executeText('/creditissue jordan | goodwill | 5.00 | Service recovery', ctx);
  assert.equal(calls[0].kind, 'creditIssue');
  assert.equal(calls[0].customerId, 'customer-1');
  await assert.rejects(executeText('/rewardvalue 1.00 | approve', ctx), /sufficient business evidence/i);
  assert.equal(calls.length, 1);
});
