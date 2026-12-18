import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.mjs';
import { executeText } from '../src/commands.mjs';
import { businessRecommendations, replenishmentAssessment } from '../src/recommendations.mjs';
import { handleUpdate } from '../src/app.mjs';
import { replay, monthSummary } from '../builda-engine.mjs';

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
    state: async () => ({ state: { categories: [], customers: [{ id: 'customer-jane', name: 'Jane Doe' }], products: [{ id: 'product-flower', name: 'Flower', categoryId: null, attributes: {}, active: true, pricing: { unitPrices: {}, quantityDiscounts: [] }, weight: 100_000_000_000, cost: 10000, bought: 100_000_000_000, sold: 0, revenue: 0, cogs: 0, lastSale: null }] } }),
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

test('30-day stock review does not create arbitrary markdown prices or buy quantities', () => {
  const state = {
    products: [{ name: 'Slow mover', weight: 10_000_000_000, cost: 1000, sold: 0, revenue: 0, lastSale: null, stockedSince: '2026-10-01' }],
    sales: [], customers: [], payables: [], summary: { businessCash: 0 },
  };
  const recs = businessRecommendations(state, '2026-12-16');
  assert.equal(recs.length, 1);
  assert.equal(recs[0].action, 'REVIEW DISCONTINUATION OR HOLD; PAUSE REORDERING');
  assert.match(recs[0].priceGuidance, /Insufficient realized price/);
  const replenishment = replenishmentAssessment(state);
  assert.equal(replenishment[0].recommendation, 'DO NOT REORDER: no recent demand is recorded');
  assert.ok(replenishment[0].missingInputs.includes('supplier-specific lead time'));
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

test('30-day age is evaluated privately and is not emitted as a legacy stock alert', () => {
  const state = replay([
    { seq: 1, id: 'p', event: { kind: 'product', date: '2026-10-01', name: 'Aged stock' } },
    { seq: 2, id: 's', event: { kind: 'openingStock', date: '2026-10-01', product: 'Aged stock', quantity: '1', unit: 'g', amount: '2.00' } },
  ], '2026-12-16');
  assert.equal(state.insights.some((x) => x.kind === 'inventory'), false);
  assert.equal(businessRecommendations(state, '2026-12-16').find((item) => item.type === 'stock_disposition').action, 'REVIEW DISCONTINUATION OR HOLD; PAUSE REORDERING');
});


test('new sale commands reject partial customer payments before ledger append', async () => {
  const calls = [];
  const store = { state: async () => ({ state: { categories: [], products: [{ id: 'product-flower', name: 'Flower', categoryId: null, attributes: {}, active: true, pricing: { unitPrices: {}, quantityDiscounts: [] }, weight: 100_000_000_000, cost: 10000, bought: 100_000_000_000, sold: 0, revenue: 0, cogs: 0, lastSale: null }], customers: [] } }), append: async (...args) => { calls.push(args); return { duplicate: false, seq: 1 }; } };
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


test('owner notification screen exposes permanent failures and safe retry controls', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  let retried = null;
  const orders = {
    failedNotifications: async ownerId => {
      assert.equal(ownerId, '42');
      return [{ id, order_id: '22222222-2222-4222-8222-222222222222',
        recipient_role: 'customer', attempts: 8, max_attempts: 8, failure_code: 'TELEGRAM_HTTP_400' }];
    },
    retryFailedNotification: async (ownerId, notificationId) => {
      retried = [ownerId, notificationId];
      return true;
    },
  };
  const ctx = { store: {}, orders, ownerId: '42', updateId: 4, today: '2026-12-17' };
  const page = await executeText('/notifications', ctx);
  assert.match(page.text, /FAILED NOTIFICATIONS/);
  assert.match(page.text, /TELEGRAM_HTTP_400/);
  assert.ok(page.keyboard.inline_keyboard.flat().some(button => button.callback_data === 'notificationretry ' + id));
  const result = await executeText('/notificationretry ' + id, ctx);
  assert.match(result.text, /returned to the retry queue/);
  assert.deepEqual(retried, ['42', id]);
});

test('monthly profit per hour remains unknown when any sale time is unrecorded', () => {
  const summary=monthSummary({
    month:'2026-12',revenue:10000,cogs:2000,expenses:500,assetGain:0,
    minutes:30,unmeasuredTime:1,
  });
  assert.equal(summary.profitPerHour,null);
});

test('financial summary distinguishes recorded operating profit from business cash flow', async () => {
  const state = {
    summary: {
      businessCash: 10000, personalCash: 5000, inventory: 2000,
      businessReceivables: 3000, businessPayables: 4000,
      customerCreditLiability: 500, loyaltyRewardPayable: 0,
      businessDebt: 6000, businessEquity: 14200, personalWorth: 5000,
      deployable: 1000, sustainable: null,
    },
    monthly: [{ month: '2026-12', revenue: 10000, cogs: 2000, grossProfit: 8000, expenses: 500, netProfit: 7500, businessCashFlow: -2500, profitPerHour: 15000, minutes: 30 }],
    rewardValue: null, loyaltyEntitlements: [{}],
  };
  const result = await executeText('/report', {
    store: { state: async () => ({ state, rows: [] }) },
    ownerId: '42', updateId: 3, today: '2026-12-17',
  });
  assert.match(result.text, /Operating profit \(recorded period\): \$75\.00/);
  assert.match(result.text, /Business cash flow \(recorded period\): \$-25\.00/);
  assert.match(result.text, /Profit and cash flow are different measures/);
  assert.match(result.text, /gross margin 80.0%/);
  assert.match(result.text, /revenue \$100\.00; COGS \$20\.00/);
  assert.match(result.text, /operating expenses \$5\.00/);
  assert.match(result.text, /profit\/hour \$150\.00/);
  assert.match(result.text, /Approved loyalty reward value: Not established/);
  assert.match(result.text, /Earned unpriced loyalty entitlements: 1/);
});

test('cash scenario command reuses the deterministic engine without writing ledger events', async () => {
  let appends = 0;
  const state = {
    summary: { deployable: 100000, businessDebt: 50000, businessCash: 200000, personalCash: 5000 },
    settings: { businessReserve: 20000 },
  };
  const store = {
    state: async () => ({ state, rows: [] }),
    append: async () => { appends++; },
  };
  const ctx = { store, ownerId: '42', updateId: 2, today: '2026-12-17' };
  const result = await executeText('/simulate 6 | 500.00 | 100.00 | 50.00 | 100.00 | 0.00 | 100.00 | 500.00', ctx);
  assert.match(result.text, /CASH RESILIENCE SCENARIOS/);
  assert.match(result.text, /Conservative ending unallocated cash/);
  assert.match(result.text, /First shortfall month/);
  assert.match(result.text, /not a prediction/);
  assert.equal(appends, 0);
  await assert.rejects(
    executeText('/simulate 37 | 500 | 100 | 50 | 100 | 0 | 100 | 500', ctx),
    /Choose 1–36 months/,
  );
});

test('owner help is button-driven and exposes no slash-command instructions', async () => {
  const emptyState = {
    products: [], categories: [], customers: [], customerCredits: [], creditApplications: [],
    creditAdjustments: [], loyaltyEntitlements: [], loyaltyExceptions: [], loyaltyStamps: [],
    sales: [], payables: [], batches: [], suppliers: [], settings: null, rewardValue: null,
    summary: { businessCash: 0, personalCash: 0, inventory: 0, businessReceivables: 0,
      businessPayables: 0, customerCreditLiability: 0, loyaltyRewardPayable: 0,
      businessDebt: 0, businessEquity: 0, personalWorth: 0, deployable: null, sustainable: null },
  };
  const ctx = { store: { state: async () => ({ state: emptyState, rows: [] }) }, ownerId: '42', updateId: 1, today: '2026-12-17' };
  const home = await executeText('/help', ctx);
  assert.match(home.text, /^BUILDA/);
  assert.ok(home.text.length < 200);
  const callbacks = home.keyboard.inline_keyboard.flat().map((button) => button.callback_data);
  assert.deepEqual(callbacks, [
    'report', 'stock', 'recommend', 'replenish', 'decisions', 'customers', 'orders', 'history', 'simulate',
    'helpcatalog', 'helpinventory', 'helporders', 'helpfinance', 'helpsystem', 'menu',
  ]);
  assert.ok(home.keyboard.inline_keyboard.flat().every((button) =>
    button.text && button.callback_data && !button.text.startsWith('/')),
  'Help home must expose actions as buttons, never slash-command text');
  for (const callback of ['report', 'stock', 'recommend', 'replenish', 'customers', 'history']) {
    await assert.doesNotReject(() => executeText('/' + callback, ctx), callback + ' must resolve to a command handler');
  }

  const expected = {
    helpcatalog: ['catalog', 'categories', 'products'],
    helpinventory: ['stock', 'replenish'],
    helporders: ['customers', 'orders'],
    helpfinance: ['report', 'creditbalance', 'loyalty', 'rewardreview', 'decisions', 'simulate'],
    helpsystem: ['history', 'notifications', 'backup', 'restore'],
  };
  for (const [section, destinations] of Object.entries(expected)) {
    const page = await executeText('/' + section, ctx);
    assert.doesNotMatch(page.text, /\/[a-z_]+/i, section + ' must not display slash commands');
    const buttons = page.keyboard.inline_keyboard.flat();
    for (const destination of destinations) {
      assert.ok(buttons.some((button) => button.callback_data === destination), section + ' missing button ' + destination);
    }
    assert.ok(buttons.some((button) => button.callback_data === 'help'));
    assert.ok(buttons.some((button) => button.callback_data === 'menu'));
    assert.ok(page.text.length < 500, section + ' page should remain concise');
  }
});


test('owner can create, review and close a durable strategy decision without overwriting history', async () => {
  const appended = [];
  const decision = { id: 'decision-1', title: 'Reduce slow stock', metric: 'Inventory value', baseline: '$500', target: '$300',
    trackedMetric: 'inventory', recordedBaseline: 50000, date: '2026-12-17', reviewDate: '2027-01-17',
    reason: 'Reduce tied-up working capital', outcome: null };
  const store = {
    state: async () => ({ state: { decisions: [decision] }, rows: [] }),
    append: async (_owner, event, options) => { appended.push({ event, options }); return { duplicate: false, seq: appended.length, id: 'decision-1' }; },
  };
  const ctx = { store, ownerId: '42', updateId: 123, today: '2026-12-17' };
  const help = await executeText('/decisionhelp', ctx);
  assert.match(help.text, /baseline \\| target/);
  const created = await executeText('/decision Reduce slow stock | Inventory value | $500 | $300 | 2027-01-17 | inventory | Reduce tied-up working capital', ctx);
  assert.match(created.text, /Decision ID: decision-1/);
  assert.equal(appended[0].event.kind, 'strategyDecision');
  assert.equal(appended[0].event.trackedMetric, 'inventory');
  assert.equal(appended[0].event.reviewDate, '2027-01-17');
  assert.equal(appended[0].options.requestKey, '123');
  const untracked = await executeText('/decision Improve repeat purchasing | Repeat rate | unknown | 20% | 2027-02-01 |  | Measure repeat orders', ctx);
  assert.match(untracked.text, /Decision recorded/);
  assert.equal(appended[1].event.trackedMetric, '');
  const history = await executeText('/decisions', ctx);
  assert.match(history.text, /Reduce slow stock/);
  assert.match(history.text, /Outcome: pending/);
  await assert.rejects(executeText('/decision Bad date | Metric | 1 | 2 | 2026-02-31 |  | reason', ctx), /valid date/);
  await assert.rejects(executeText('/decision Bad measure | Metric | 1 | 2 | 2027-01-01 | cash | reason', ctx), /Tracked measure/);
  await assert.rejects(executeText('/outcome decision-1 | partly met | premature | review', ctx), /not due for review/);
  const reviewedCtx = { ...ctx, today: '2027-01-17' };
  const outcome = await executeText('/outcome decision-1 | partly met | Inventory value reached $375 | Supplier delay limited the reduction', reviewedCtx);
  assert.match(outcome.text, /Recorded as ledger entry/);
  assert.equal(appended[2].event.kind, 'strategyOutcome');
  assert.equal(appended[2].event.decision, 'decision-1');
  assert.equal(appended[2].event.result, 'partly met');
  await assert.rejects(executeText('/outcome missing | met | done | note', reviewedCtx), /Decision ID not found/);
  await assert.rejects(executeText('/outcome decision-1 | met | done | note', {
    ...reviewedCtx, store: { ...store, state: async () => ({ state: { decisions: [{ ...decision, outcome: { result: 'partly met' } }] }, rows: [] }) },
  }), /already has an outcome/);
});
