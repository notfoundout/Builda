import test from 'node:test';
import assert from 'node:assert/strict';
import { replay } from '../builda-engine.mjs';
import { businessRecommendations, replenishmentAssessment } from '../src/recommendations.mjs';

const row = (kind, fields, seq, date = '2026-12-01') => ({ seq, id: 'recommendation-' + seq, event: { kind, date, ...fields } });
function sampleState() {
  return replay([
    row('account', { name: 'Business Cash', domain: 'business', amount: '2000' }, 1, '2026-10-01'),
    row('product', { name: 'Product' }, 2, '2026-10-01'),
    row('purchase', { product: 'Product', quantity: '1000', unit: 'g', amount: '1000', account: 'Business Cash', supplier: 'Supplier' }, 3, '2026-10-01'),
    row('customer', { name: 'Repeat Customer' }, 4, '2026-10-01'),
    row('sale', { product: 'Product', quantity: '100', unit: 'g', amount: '300', received: '200', account: 'Business Cash', method: 'pickup', customer: 'Repeat Customer' }, 5, '2026-10-20'),
    row('sale', { product: 'Product', quantity: '50', unit: 'g', amount: '75', received: '75', account: 'Business Cash', method: 'pickup', customer: 'Repeat Customer' }, 6, '2026-11-15'),
    row('settings', { businessReserve: '2500', personalReserve: '0', monthlyTax: '0', monthlyWorkingCapital: '0', monthlyPersonalExpenses: '0', monthlyBusinessExpenses: '0' }, 7),
    row('payable', { name: 'Supplier invoice', domain: 'business', amount: '50' }, 8),
    row('debt', { name: 'Business loan', domain: 'business', amount: '100' }, 9),
  ], '2026-12-01');
}

test('30-day stock evaluation compares price scenarios without auto-markdown or invented demand lift', () => {
  const stock = businessRecommendations(sampleState(), '2026-12-15').find((item) => item.type === 'stock_disposition');
  assert.ok(stock);
  assert.equal(stock.daysSinceActivity, 30);
  assert.equal(stock.automaticAction, false);
  assert.deepEqual(stock.priceScenarios.map((item) => item.discountPercent), [0, 10, 20]);
  assert.match(stock.priceGuidance, /no demand lift/);
  assert.ok(stock.alternatives.includes('Hold and reassess'));
});

test('stock older than 30 days with slow sell-through recommends comparison, not a forced discount', () => {
  const stock = businessRecommendations(sampleState(), '2026-12-20').find((item) => item.type === 'stock_disposition');
  assert.equal(stock.daysSinceActivity, 35);
  assert.equal(stock.action, 'COMPARE HOLDING WITH A CONTROLLED MARKDOWN');
  assert.equal(stock.estimatedDaysToClear, 1020);
  assert.equal(stock.automaticAction, false);
});

test('customer analysis distinguishes gross profit from unknown contribution and exposes credit risk', () => {
  const customer = businessRecommendations(sampleState(), '2026-12-01').find((item) => item.type === 'customer_economics');
  const row = customer.customers.find((item) => item.name === 'Repeat Customer');
  assert.equal(row.sales, 2);
  assert.equal(row.revenueCents, 37500);
  assert.equal(row.grossProfitCents, 22500);
  assert.equal(row.outstandingCents, 10000);
  assert.match(row.contributionStatus, /unknown/);
  assert.equal(row.averageDaysBetweenPurchases, 26);
});

test('liquidity reserve shortfall and open obligations are surfaced without allocating cash', () => {
  const rows = businessRecommendations(sampleState(), '2026-12-01');
  assert.equal(rows.find((item) => item.type === 'liquidity_risk').shortfallCents, 122500);
  assert.equal(rows.find((item) => item.type === 'cash_priority').amountCents, 5000);
  assert.equal(rows.find((item) => item.type === 'debt_review').amountCents, 10000);
});

test('financial resilience exposes receivables and customer-credit and loyalty liabilities', () => {
  const state = sampleState();
  state.summary.businessReceivables = 12500;
  state.summary.customerCreditLiability = 2500;
  state.summary.loyaltyRewardPayable = 1000;
  const rows = businessRecommendations(state, '2026-12-01');
  assert.equal(rows.find(item => item.type === 'receivables_review').amountCents, 12500);
  assert.equal(rows.find(item => item.type === 'customer_credit_liability').amountCents, 2500);
  assert.equal(rows.find(item => item.type === 'loyalty_liability').amountCents, 1000);
  assert.match(rows.find(item => item.type === 'receivables_review').missingInputs.join(' '), /aging/);
});

test('unpriced loyalty entitlements remain an explicitly unknown financial exposure', () => {
  const state = sampleState();
  state.rewardValue = null;
  state.loyaltyEntitlements = [{ id: 'entitlement-1', customerId: 'customer-1' }];
  state.summary.loyaltyRewardPayable = 0;
  const recommendation = businessRecommendations(state, '2026-12-01')
    .find(item => item.type === 'unpriced_loyalty_entitlement');
  assert.ok(recommendation);
  assert.equal(recommendation.amountCents, null);
  assert.match(recommendation.rationale, /must remain unknown/);
  assert.deepEqual(recommendation.missingInputs, ['owner-approved fixed reward value']);
});

test('replenishment reports stock coverage and withholds quantity until constraints are known', () => {
  const row = replenishmentAssessment(sampleState(), '2026-12-01')[0];
  assert.equal(row.currentStockGrams, 850);
  assert.equal(row.recentSoldGrams, 150);
  assert.equal(row.estimatedDaysOfStock, 340);
  assert.match(row.recommendation, /DO NOT REORDER: current on-hand stock exceeds the last 60 days/);
  assert.equal(row.stockAccumulating, true);
  assert.equal(row.automaticAction, false);
  assert.ok(row.missingInputs.includes('supplier-specific lead time'));
  assert.match(row.reason,/no universal supplier term is assumed/);
});

test('no recent demand does not produce a reorder quantity or a fabricated markdown price', () => {
  const state = replay([
    row('account', { name: 'Cash', domain: 'business', amount: '1000' }, 1, '2026-10-01'),
    row('product', { name: 'Dormant' }, 2, '2026-10-01'),
    row('purchase', { product: 'Dormant', quantity: '100', unit: 'g', amount: '100', account: 'Cash' }, 3, '2026-10-01'),
  ], '2026-12-01');
  const recommendations = businessRecommendations(state, '2026-12-01');
  const disposition = recommendations.find((item) => item.type === 'stock_disposition');
  assert.equal(disposition.action, 'REVIEW DISCONTINUATION OR HOLD; PAUSE REORDERING');
  assert.equal(disposition.priceScenarios.length, 0);
  assert.equal(replenishmentAssessment(state, '2026-12-01')[0].estimatedDaysOfStock, null);
});

test('known supplier lead time prevents premature reorder when stock coverage is sufficient', () => {
  const state = replay([
    row('account', { name: 'Cash', domain: 'business', amount: '1000' }, 1, '2026-10-01'),
    row('product', { name: 'Covered Stock' }, 2, '2026-10-01'),
    row('purchase', { product: 'Covered Stock', quantity: '150', unit: 'g', amount: '150', account: 'Cash', supplier: 'Supplier A' }, 3, '2026-10-01'),
    row('sale', { product: 'Covered Stock', quantity: '100', unit: 'g', amount: '200', received: '200', method: 'pickup', account: 'Cash' }, 4, '2026-11-20'),
    row('supplierTerms', { name: 'Supplier A', leadTimeDays: '14', minimumOrderQuantity: '1', minimumOrderUnit: 'unit' }, 5, '2026-11-21'),
  ], '2026-12-01');
  const assessment = replenishmentAssessment(state, '2026-12-01')[0];
  assert.equal(assessment.currentStockGrams, 50);
  assert.equal(assessment.stockAccumulating, false);
  assert.equal(assessment.estimatedDaysOfStock, 30);
  assert.match(assessment.recommendation, /HOLD REORDER/);
});

test('replenishment includes stockout products with recorded demand', () => {
  const state = replay([
    row('account', { name: 'Cash', domain: 'business', amount: '1000' }, 1, '2026-12-01'),
    row('product', { name: 'Sold Out' }, 2, '2026-12-01'),
    row('openingStock', { product: 'Sold Out', quantity: '10', unit: 'g', amount: '100' }, 3, '2026-12-01'),
    row('sale', { product: 'Sold Out', quantity: '10', unit: 'g', amount: '200', received: '200',
      method: 'pickup', account: 'Cash' }, 4, '2026-12-10'),
  ], '2026-12-17');
  const assessment = replenishmentAssessment(state, '2026-12-17')[0];
  assert.equal(assessment.currentStockGrams, 0);
  assert.equal(assessment.recentSoldGrams, 10);
  assert.equal(assessment.estimatedDaysOfStock, 0);
  assert.match(assessment.recommendation, /REVIEW REORDER/);
});

test('archived products and archived categories are excluded from replenishment', () => {
  const state = replay([
    row('categoryCreate', { categoryId: 'flower', name: 'Flower', fields: [] }, 1),
    row('categoryCreate', { categoryId: 'vape', name: 'Vape', fields: [] }, 2),
    row('product', { name: 'Archived Product', productId: 'p1', categoryId: 'flower', attributes: {} }, 3),
    row('product', { name: 'Archived Category Product', productId: 'p2', categoryId: 'vape', attributes: {} }, 4),
    row('openingStock', { product: 'Archived Product', quantity: '10', unit: 'g', amount: '10' }, 5),
    row('openingStock', { product: 'Archived Category Product', quantity: '10', unit: 'g', amount: '10' }, 6),
    row('productArchive', { product: 'Archived Product' }, 7),
    row('categoryArchive', { categoryId: 'vape' }, 8),
  ], '2026-12-17');
  assert.deepEqual(replenishmentAssessment(state, '2026-12-17'), []);
});

test('supplier-specific lead time and MOQ flow into replenishment assessment',()=>{
 const state=replay([row('account',{name:'Cash',domain:'business',amount:'1000'},1,'2026-10-01'),row('product',{name:'Termed'},2,'2026-10-01'),row('purchase',{product:'Termed',quantity:'100',unit:'g',amount:'100',account:'Cash',supplier:'Supplier A'},3,'2026-11-01'),row('supplierTerms',{name:'Supplier A',leadTimeDays:'14',minimumOrderQuantity:'2',minimumOrderUnit:'unit'},4,'2026-11-02')],'2026-12-01');
 const item=replenishmentAssessment(state,'2026-12-01')[0];assert.equal(item.supplier,'Supplier A');assert.equal(item.leadTimeDays,14);assert.equal(item.minimumOrder,'2 unit');
});

test('remaining lot age and acquisition cost remain visible after a recent sale resets product inactivity', () => {
  const state = replay([
    row('account', { name: 'Cash', domain: 'business', amount: '1000' }, 1, '2026-10-01'),
    row('product', { name: 'Recently Sold Product' }, 2, '2026-10-01'),
    row('openingStock', { product: 'Recently Sold Product', quantity: '10', unit: 'g', amount: '10' }, 3, '2026-10-01'),
    row('sale', { product: 'Recently Sold Product', quantity: '1', unit: 'g', amount: '5', received: '5',
      method: 'pickup', account: 'Cash' }, 4, '2026-12-10'),
  ], '2026-12-17');
  const rows = businessRecommendations(state, '2026-12-17');
  assert.equal(rows.some((item) => item.type === 'stock_disposition'), false);
  const lots = rows.find((item) => item.type === 'inventory_lot_aging');
  assert.ok(lots);
  assert.equal(lots.oldestLotAgeDays, 77);
  assert.equal(lots.batchCount, 1);
  assert.equal(lots.batchAging[0].remainingQuantity, 9);
  assert.equal(lots.batchAging[0].remainingCostCents, 900);
  assert.equal(lots.remainingCostCents, 900);
  assert.match(lots.rationale, /weighted-average/);
});

test('30-day disposition compares all five paths and makes below-cost markdown losses explicit', () => {
  const state = replay([
    row('account', { name: 'Cash', domain: 'business', amount: '2000' }, 1, '2026-10-01'),
    row('product', { name: 'High Cost Stock' }, 2, '2026-10-01'),
    row('purchase', { product: 'High Cost Stock', quantity: '100', unit: 'g', amount: '1000', account: 'Cash' }, 3, '2026-10-01'),
    row('sale', { product: 'High Cost Stock', quantity: '10', unit: 'g', amount: '50', received: '50',
      method: 'pickup', account: 'Cash' }, 4, '2026-11-01'),
  ], '2026-12-01');
  const item = businessRecommendations(state, '2026-12-01').find((entry) => entry.type === 'stock_disposition');
  const paths = Object.fromEntries(item.dispositionComparisons.map((entry) => [entry.disposition, entry]));
  assert.deepEqual(Object.keys(paths).sort(), ['bundle', 'controlled_markdown', 'discontinue', 'hold', 'liquidate']);
  assert.equal(paths.hold.status, 'quantified');
  assert.equal(paths.bundle.status, 'requires_owner_inputs');
  assert.equal(paths.liquidate.status, 'requires_owner_inputs');
  assert.equal(paths.discontinue.status, 'owner_review');
  const belowCost = paths.controlled_markdown.scenarios.find((scenario) => scenario.discountPercent === 10);
  assert.equal(belowCost.belowWeightedCost, true);
  assert.ok(belowCost.lossAtCurrentStockCents > 0);
  assert.equal(item.automaticAction, false);
});
