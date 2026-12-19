import { applyCatalogOrganization } from './builda-catalog-organization.mjs';
import { debtCoverageHorizon, liquidityReview } from './builda-liquidity.mjs';
import { parseCategoryFields, validateProductAttributes, validatePricing, quantityInNanograms, quotePrice } from './builda-catalog.mjs';
import { progressHistory, forecast, monthlyOwnerCashCapacity } from './builda-progression.mjs';
import { beginEntry } from './builda-journal.mjs';
import { strategyState, capitalPlan } from './builda-strategy.mjs';
// Builda: deterministic, replayable USD/weight ledger. No external financial actions.
export class BuildaError extends Error {}
const check = (ok, msg) => {
  if (!ok) throw new BuildaError(msg);
};
const name = (x) => {
  check(
    typeof x === 'string' && x.trim().length > 0 && x.trim().length <= 100,
    'Enter a name (1–100 characters).',
  );
  return x.trim();
};
const customerKey = (x) => name(x).normalize('NFKC').replace(/\s+/g, ' ').toLocaleLowerCase('en-US');
const int = (x) => {
  check(Number.isSafeInteger(x), 'Value exceeds supported precision.');
  return x;
};
const add = (a, b) => int(a + b);
const money = (x, zero = false) => {
  check(
    typeof x === 'string' && /^\d{1,9}(\.\d{1,2})?$/.test(x),
    'Enter a USD amount with at most two decimals.',
  );
  const n = Number(x.split('.')[0]) * 100 + Number((x.split('.')[1] || '').padEnd(2, '0'));
  check(zero || n > 0, 'Amount must be positive.');
  return n;
};
const rounded = (n, d) => Number((n + d / 2n) / d);
const hourly = (profit, minutes) =>
  minutes
    ? int(
        Number(
          BigInt(profit < 0 ? -1 : 1) *
            ((BigInt(Math.abs(profit)) * 60n + BigInt(minutes) / 2n) / BigInt(minutes)),
        ),
      )
    : null;
export function weight(value, unit) {
  check(
    typeof value === 'string' && /^\d{1,6}(\.\d{1,9})?$/.test(value),
    'Enter weight with up to nine decimal places.',
  );
  if (unit === 'unit') {
    check(/^\d{1,6}$/.test(value), 'Countable inventory quantities must be whole units.');
    const n = BigInt(value) * 1000000000n;
    check(n > 0n && n <= BigInt(Number.MAX_SAFE_INTEGER), 'Quantity outside supported range.');
    return Number(n);
  }
  check(unit === 'g' || unit === 'oz', 'Choose grams or ounces.');
  const [a, b = ''] = value.split('.');
  const nanograms = BigInt(a) * 1000000000n + BigInt(b.padEnd(9, '0'));
  const n = unit === 'g' ? nanograms : (nanograms * 28349523125n + 500000000n) / 1000000000n;
  check(n > 0n && n <= BigInt(Number.MAX_SAFE_INTEGER), 'Weight outside supported range.');
  return Number(n);
}
export const validDate = (x) =>
  typeof x === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(x) &&
  Number.isFinite(Date.parse(x + 'T00:00:00Z')) &&
  new Date(x + 'T00:00:00Z').toISOString().slice(0, 10) === x;
export const dayAt = (now) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(now));
const entity = (map, k, label) => {
  const n = name(k);
  check(map.has(n), label + ' does not exist: ' + n);
  return map.get(n);
};
const fresh = (map, k, v) => {
  const n = name(k);
  check(!map.has(n), 'Name already exists: ' + n);
  map.set(n, v);
  return n;
};
const domain = (x) => {
  check(['personal', 'business'].includes(x), 'Choose personal or business.');
  return x;
};
const monthRow = (months, date) => {
  const m = date.slice(0, 7);
  if (!months.has(m))
    months.set(m, {
      month: m,
      revenue: 0,
      cogs: 0,
      expenses: 0,
      businessCashFlow: 0,
      assetDisposalProceeds: 0,
      debtRepaid: 0,
      minutes: 0,
    });
  return months.get(m);
};
const cash = (a, delta) => {
  a.balance = add(a.balance, delta);
  check(a.balance >= 0, 'Insufficient recorded cash in ' + a.name + '.');
};
const record = (e, k) => {
  check(typeof e[k] === 'string' && e[k].trim().length <= 500, 'Invalid ' + k + '.');
  return e[k].trim();
};
const optional = (e, k) => (e[k] == null || e[k] === '' ? '' : record(e, k));
const sum = (rows, fn) => rows.reduce((a, r) => add(a, fn(r)), 0);
const fraction = (c, q, total) => rounded(BigInt(c) * BigInt(q), BigInt(total));
export const kinds = [
  'catalogOrganization', 'categoryCreate', 'categoryRename', 'categoryFields', 'categoryArchive', 'categoryRestore',
  'productUpdate', 'productArchive', 'productRestore', 'productPricing', 'productUnit','productPresentation','categoryFieldRemove','categoryFieldRename','supplierTerms',
  'account',
  'inflow',
  'expense',
  'transfer',
  'debt',
  'debtPaymentReview',
  'repay',
  'product',
  'customer',
  'creditIssue',
  'creditAdjustment',
  'rewardValueApproved',
  'rewardIssue',
  'orderClose',
  'loyaltyAdjustment',
  'openingStock',
  'purchase',
  'sale',
  'collect',
  'stockLoss',
  'reconcile',
  'time',
  'demand',
  'decision',
  'outcome',
  'order',
  'supplierNote',
  'asset',
  'assetPurchase',
  'assetDisposal',
  'borrow',
  'bill',
  'assetAdjustment',
  'settings',
  'monthClose',
  'monthReopen',
  'payable',
  'openingReceivable',
  'payPayable',
  'refund',
  'returnStock',
  'customerFeedback',
  'customerProfile',
  'customerAlias',
  'resolveFeedback',
  'strategyDecision',
  'strategyOutcome',
];
const nonfinancial = new Set([
  'debtPaymentReview',
  'order',
  'demand',
  'decision',
  'outcome',
  'supplierNote',
  'strategyDecision',
  'strategyOutcome',
  'customerFeedback',
  'customerProfile',
  'customerAlias',
  'resolveFeedback',
  'loyaltyAdjustment',
  'monthClose',
  'monthReopen',
  'time',
  'reconcile',
  'product',
  'catalogOrganization', 'categoryCreate', 'categoryRename', 'categoryFields', 'categoryArchive', 'categoryRestore',
  'productUpdate', 'productArchive', 'productRestore', 'productPricing', 'productUnit','productPresentation','categoryFieldRemove','categoryFieldRename','supplierTerms',
]);
export const financialMonth = (e) =>
  e && validDate(e.date) && (!nonfinancial.has(e.kind) ||
    (e.kind === 'reconcile' && typeof e.statementRef === 'string' && e.statementRef.trim()))
    ? e.date.slice(0, 7) : '';
export const hasVerifiedCashStatements = (m) =>
  (m?.statementAccounts ?? 0) > 0 && m.statementMatched === m.statementAccounts;
export function newBooks() {
  const accounts = new Map(),
    products = new Map(),
    categories = new Map(),
    catalogOrganization = new Map(),
    debts = new Map(),
    receivables = new Map(),
    payables = new Map(),
    sales = new Map(),
    customers = new Map(),
    customerIndex = new Map(),
    customerIds = new Map(),
    customerAliases = new Map(),
    credits = new Map(),
    creditApplications = new Map(),
    creditAdjustments = new Map(),
    loyaltyOrders = new Map(),
    loyaltyEntitlements = new Map(),
    loyaltyStamps = new Map(),
    loyaltyExceptions = new Map(),
    assets = new Map(),
    months = new Map(),
    observations = [],
    orders = new Map();

  const journal = [],
    batches = [],
    movements = [],
    stockDays = new Map();

  const feedback = new Map(),
    decisions = new Map();
  const methods = {
      delivery: { count: 0, revenue: 0, cogs: 0, cost: 0, minutes: 0 },
      pickup: { count: 0, revenue: 0, cogs: 0, cost: 0, minutes: 0 },
    },
    suppliers = new Map();
  const tracked = { businessCash: 0, debt: 0, receivables: 0, inventory: 0 };
  return {
    accounts,
    accountCount: 0,
    products,
    categories,
    catalogOrganization,
    debts,
    receivables,
    payables,
    sales,
    customers,
    customerIndex,
    customerIds,
    customerAliases,
    credits,
    creditApplications,
    creditAdjustments,
    loyaltyOrders,
    loyaltyEntitlements,
    loyaltyStamps,
    loyaltyExceptions,
    customerCreditLiability: 0,
    loyaltyRewardPayable: 0,
    rewardValue: null,
    assets,
    months,
    observations,
    orders,
    journal,
    batches,
    movements,
    stockDays,
    feedback,
    decisions,
    methods,
    suppliers,
    tracked,
    settings: null,
    firstDate: null,
    delivery: 0,
    pickup: 0,
  };
}
const dayNumber = (date) => BigInt(Date.parse(date + 'T00:00:00Z') / 86400000);
const assertInventoryDimension=(p,unit)=>check((p.inventoryUnit??'g')===(unit==='unit'?'unit':'g'),(p.inventoryUnit??'g')==='unit'?'This product is tracked by count. Use unit.':'This product is tracked by weight. Use a weight unit.');
function consumeBatchQuantities(batches,productId,quantity){let remaining=BigInt(quantity);for(const lot of batches.filter(x=>x.productId===productId).sort((a,b)=>a.seq-b.seq)){if(remaining<=0n)break;const available=BigInt(lot.remainingQuantity??lot.quantity);if(available<=0n)continue;const used=available<remaining?available:remaining,cost=BigInt(lot.remainingCost??lot.cost??0),costUsed=used===available?cost:(cost*used+available/2n)/available;lot.remainingQuantity=(available-used).toString();lot.remainingCost=(cost-costUsed).toString();remaining-=used;}return {allocated:(BigInt(quantity)-remaining).toString(),unallocated:remaining.toString()};}
function productSnapshotAt(event, product, books) {
  if (event.productId == null && event.productSnapshot == null) return null;
  const snapshot = event.productSnapshot;
  const category = product.categoryId ? books.categories.get(product.categoryId) : null;
  check(typeof event.productId === 'string' && event.productId === product.id &&
    snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot),
    'Invalid product identity snapshot on inventory transaction.');
  const actual = product.attributes ?? {};
  const captured = snapshot.attributes;
  const actualKeys = Object.keys(actual).sort();
  const capturedKeys = captured && typeof captured === 'object' && !Array.isArray(captured)
    ? Object.keys(captured).sort() : [];
  check(snapshot.productId === product.id && snapshot.name === product.name &&
    snapshot.categoryId === (product.categoryId ?? null) &&
    snapshot.categoryName === (category?.name ?? null) &&
    actualKeys.length === capturedKeys.length &&
    actualKeys.every((key, index) => key === capturedKeys[index] && actual[key] === captured[key]),
    'Product classification snapshot does not match the catalog at this ledger position.');
  return structuredClone(snapshot);
}

export function applyRow(books, { event: e, id, seq }, today) {
  check(kinds.includes(e.kind) && validDate(e.date) && e.date <= today, 'Invalid historical activity.');
  if (e.kind === 'catalogOrganization') return applyCatalogOrganization(books, e, check);
  const {
    accounts,
    products,
    debts,
    receivables,
    payables,
    sales,
    customers,
    assets,
    months,
    observations,
    orders,
    journal,
    batches,
    movements,
    stockDays,
    feedback,
    decisions,
    methods,
    suppliers,
    tracked,
  } = books;
  const account = (x, d) => {
    const a = entity(accounts, x, 'Account');
    if (d) check(a.domain === d, 'Choose a ' + d + ' account.');
    return a;
  };
  const customer = (x, customerId = null) => {
    if (!x) return null;
    const n = name(x), key = customerKey(n), indexed = books.customerIndex.get(key);
    if (indexed) {
      const existing = customers.get(indexed);
      if (customerId) check(existing.id === customerId, 'Customer identity does not match this name.');
      return existing;
    }
    const stableId = customerId || id;
    check(!books.customerIds.has(stableId), 'Customer ID is already assigned to another customer.');
    const value = { id: stableId, name: n, sales: 0, revenue: 0, cogs: 0, last: null, outstanding: 0,
      creditBalance: 0, stamps: 0, rewardsEarned: 0, rewardsIssued: 0, contact: '', note: '' };
    customers.set(n, value);
    books.customerIndex.set(key, n);
    books.customerIds.set(stableId, n);
    return value;
  };
  // Customer group metadata must not start a financial month or alter its verification.
  if (e.kind === 'customerAlias') {
    const aliasId = record(e, 'aliasId'), primaryId = record(e, 'primaryId');
    name(e.reason);
    const aliases = books.customerAliases;
    check(aliasId && primaryId && aliasId !== primaryId && books.customerIds.has(aliasId) && books.customerIds.has(primaryId),
      'Choose two distinct existing customer profiles.');
    if (e.operation === 'remove') {
      check(aliases.get(aliasId)?.primaryId === primaryId &&
        aliases.get(aliasId)?.linkId === e.linkId, 'This profile grouping changed. Select it again.');
      aliases.delete(aliasId);
      return;
    }
    check(e.operation === 'add', 'Choose whether to group or separate profiles.');
    check(!aliases.has(aliasId) && !aliases.has(primaryId) &&
      ![...aliases.values()].some(link => link.primaryId === aliasId),
      'Group only a standalone profile under a main profile. Separate it from its current group first.');
    aliases.set(aliasId, { aliasId, primaryId, linkId: id });
    return;
  }
  if (e.kind === 'debtPaymentReview') {
    const debt=entity(debts,e.name,'Debt');
    check(debt.balance>0,'Choose an outstanding debt.');
    check(validDate(e.through)&&e.through>=debtCoverageHorizon(e.date),'Verify payments covering at least the next 30 days.');
    const amount=money(e.amount,true);
    const nextDue=e.nextDue??null;
    check(nextDue===null||(validDate(nextDue)&&(amount===0?nextDue>e.through:nextDue<=e.through)),
      'The next due date must agree with the amount due inside the reviewed dates.');
    // Stale forms and historical corrections cannot silently attach a review to a different balance.
    if (money(e.reviewedPrincipal,true)===debt.balance)
      debt.paymentReview={id,amount,through:e.through,source:name(e.note),...(nextDue?{nextDue}:{})};
    else debt.paymentReview=null;
    return;
  }
  const m = monthRow(months, e.date);
  const period = m.month;
  const monthEnd = () => new Date(Date.parse(e.date + 'T00:00:00Z') + 86400000).toISOString().slice(0, 7) !== period;
  if (!books.firstDate) books.firstDate = e.date;
  const productName = (e.product ?? sales.get(e.sale)?.product)?.trim?.();
  const product = products.get(productName);
  const openingWeight = product?.weight ?? 0,
    openingCost = product?.cost ?? 0;
  const finishEntry = beginEntry(e, id, books, m);
  const closeLoyaltyOrder = (order) => {
    check(order && !order.closed, 'Order does not exist or is already closed.');
    check(order.settled === true, 'A loyalty order must be fully settled before it can be closed.');
    order.closed = true;
    order.closedDate = e.date;
    if (!order.customerId || order.amount < 10000) return;
    const cust = customers.get(books.customerIds.get(order.customerId));
    check(cust, 'Loyalty customer identity is missing.');
    cust.stamps = (cust.stamps ?? 0) + 1;
    order.stampsAwarded = true;
    books.loyaltyStamps.set(order.id, { orderId: order.id, customer: cust.name, customerId: cust.id,
      amount: order.amount, date: e.date, sourceOrderId: order.id });
    while (cust.stamps >= 10) {
      cust.stamps -= 10;
      cust.rewardsEarned = (cust.rewardsEarned ?? 0) + 1;
      const entitlementId = order.id + ':reward';
      const entitlement = { id: entitlementId, customer: cust.name, customerId: cust.id,
        orderId: order.id, earnedDate: e.date, status: 'unissued', value: null, accrued: false };
      if (books.rewardValue !== null) {
        entitlement.value = books.rewardValue;
        entitlement.accrued = true;
        books.loyaltyRewardPayable = add(books.loyaltyRewardPayable, books.rewardValue);
        m.expenses = add(m.expenses, books.rewardValue);
      }
      books.loyaltyEntitlements.set(entitlementId, entitlement);
    }
  };
  switch (e.kind) {
    case 'account': {
      const n = name(e.name);
      fresh(accounts, n, { name: n, domain: domain(e.domain), balance: money(e.amount, true) });
      books.accountCount++;
      break;
    }
    case 'inflow': {
      cash(account(e.account), money(e.amount));
      break;
    }
    case 'expense': {
      const a = account(e.account),
        c = money(e.amount);
      name(e.category);
      cash(a, -c);
      if (a.domain === 'business') {
        m.expenses = add(m.expenses, c);
        m.businessCashFlow = add(m.businessCashFlow, -c);
      }
      break;
    }
    case 'transfer': {
      const a = account(e.account),
        b = account(e.to),
        c = money(e.amount);
      check(a !== b, 'Choose different accounts.');
      cash(a, -c);
      cash(b, c);
      break;
    }
    case 'debt': {
      const n = name(e.name);
      const c = money(e.amount);
      fresh(debts, n, { name: n, domain: domain(e.domain), original: c, balance: c });
      break;
    }
    case 'repay': {
      const d = entity(debts, e.name, 'Debt'),
        c = money(e.amount);
      check(c <= d.balance, 'Repayment exceeds debt.');
      cash(account(e.account, d.domain), -c);
      d.balance -= c;
      d.paymentReview = null;
      if (d.domain === 'business') m.debtRepaid = add(m.debtRepaid, c);
      break;
    }
    case 'customer': {
      const n = name(e.name), key = customerKey(n);
      if (e.customerId) check(!books.customerIndex.has(key), 'A customer with the same normalized identity already exists.');
      const stableId = e.customerId || id;
      check(!books.customerIds.has(stableId), 'Customer ID is already assigned.');
      fresh(customers, n, { id: stableId, name: n, sales: 0, revenue: 0, cogs: 0, last: null,
        outstanding: 0, creditBalance: 0, stamps: 0, rewardsEarned: 0, rewardsIssued: 0,
        contact: optional(e, 'contact') || '', note: optional(e, 'note') || '' });
      if (!books.customerIndex.has(key)) books.customerIndex.set(key, n);
      books.customerIds.set(stableId, n);
      break;
    }
    case 'customerProfile': {
      const existing=books.customerIds.get(e.customerId);
      check(existing&&customers.has(existing),'Choose an existing customer.');
      const profile=customers.get(existing);
      if(Object.hasOwn(e,'contact'))profile.contact=optional(e,'contact');
      if(Object.hasOwn(e,'note'))profile.note=optional(e,'note');
      break;
    }
    case 'categoryCreate': {
      const n = name(e.name), key = n.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US');
      check(![...books.categories.values()].some((category) => category.name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US') === key),
        'A category with this name already exists.');
      const categoryId = e.categoryId || id;
      check(!books.categories.has(categoryId) && !books.catalogOrganization.has(categoryId), 'Category ID is already assigned.');
      books.categories.set(categoryId, { id: categoryId, name: n, fields: parseCategoryFields(e.fields ?? []), archived: false });
      break;
    }
    case 'categoryRename': {
      const category = entity(books.categories, e.categoryId, 'Category');
      const n = name(e.name), key = n.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US');
      check(![...books.categories.values()].some((item) => item.id !== category.id &&
        item.name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US') === key),
        'A category with this name already exists.');
      category.name = n;
      break;
    }
    case 'categoryFields': {
      const category = entity(books.categories, e.categoryId, 'Category');
      const fields = parseCategoryFields(e.fields ?? []);
      // A schema change must never strand existing products with invalid attributes.
      for (const product of products.values()) {
        if (product.categoryId === category.id) validateProductAttributes(fields, product.attributes ?? {});
      }
      category.fields = fields;
      break;
    }
    case 'categoryArchive':
    case 'categoryRestore': {
      const category = entity(books.categories, e.categoryId, 'Category');
      category.archived = e.kind === 'categoryArchive';
      break;
    }
    case 'product': {
      const n = name(e.name);
      const category = e.categoryId ? entity(books.categories, e.categoryId, 'Category') : null;
      const productId = e.productId || id;
      check(![...products.values()].some((product) => product.id === productId) &&
        !books.catalogOrganization.has(productId), 'Product ID is already assigned.');
      if (category) {
        check(![...products.keys()].some((existing) => customerKey(existing) === customerKey(n)),
          'A product with this normalized name already exists.');
      }
      if (category) {
        check(!category.archived, 'Restore this category before assigning new products to it.');
        check(e.attributes && typeof e.attributes === 'object', 'Product attributes are required.');
      }
      fresh(products, n, {
        id: productId,
        name: n,
        categoryId: category?.id ?? null,
        attributes: category ? validateProductAttributes(category.fields, e.attributes) : {},
        active: true,
        ...(e.description!==undefined ? {description:record(e,'description')} : {}),
        ...(e.published!==undefined ? {published:e.published===true} : {}),
        inventoryUnit: e.inventoryUnit === 'unit' ? 'unit' : 'g',
        pricing: { unitPrices: {}, quantityDiscounts: [] },
        weight: 0,
        cost: 0,
        bought: 0,
        sold: 0,
        revenue: 0,
        cogs: 0,
        lastSale: null,
      });
      break;
    }
    case 'productUpdate': {
      const p = entity(products, e.product, 'Product');
      const category = entity(books.categories, e.categoryId, 'Category');
      check(!category.archived, 'Restore this category before assigning products to it.');
      check(![...products.values()].some((other) => other.id !== p.id &&
        customerKey(other.name) === customerKey(p.name)),
        'A product with this normalized name already exists.');
      p.categoryId = category.id;
      p.attributes = validateProductAttributes(category.fields, e.attributes);
      break;
    }
    case 'productPresentation': {
      const p = entity(products,e.product,'Product');
      if(e.description!==undefined) p.description=record(e,'description');
      if(e.published!==undefined) {check(typeof e.published==='boolean','Choose publish or unpublish.');p.published=e.published;}
      break;
    }
    case 'categoryFieldRemove':
    case 'categoryFieldRename': {
      const category=entity(books.categories,e.categoryId,'Category');
      const selected=category.fields.find(f=>f.name===e.field);
      check(selected,'Category field is no longer available.');
      const rename=e.kind==='categoryFieldRename';
      const fields=parseCategoryFields(category.fields.flatMap(f=>f!==selected?[f]:rename?[{...f,name:e.name}]:[]));
      for(const p of products.values())if(p.categoryId===category.id){
        const attributes={...p.attributes};
        const old=attributes[selected.name];delete attributes[selected.name];
        if(rename&&old!==undefined) attributes[fields[category.fields.indexOf(selected)].name]=old;
        p.attributes=validateProductAttributes(fields,attributes);
      }
      category.fields=fields;
      break;
    }
    case 'productArchive':
    case 'productRestore': {
      const p = entity(products, e.product, 'Product');
      p.active = e.kind === 'productRestore';
      break;
    }
    case 'productPricing': {
      const p = entity(products, e.product, 'Product');
      const pricing = validatePricing(e.pricing);
      for (const unit of Object.keys(pricing.unitPrices)) check((unit === 'unit') === ((p.inventoryUnit ?? 'g') === 'unit'), 'Selling price unit must match the product inventory dimension.');
      p.pricing = pricing;
      break;
    }
    case 'productUnit': {
      const p=entity(products,e.product,'Product');check(['g','unit'].includes(e.inventoryUnit),'Choose g or unit.');
      check(p.weight===0&&p.cost===0&&p.bought===0&&p.sold===0,'Inventory measure cannot change after stock or sales have been recorded.');
      check(Object.keys(p.pricing?.unitPrices??{}).every(unit=>(unit==='unit')===(e.inventoryUnit==='unit')),'Remove incompatible selling prices before changing inventory measure.');
      p.inventoryUnit=e.inventoryUnit;break;
    }
    case 'supplierTerms': {
      const supplierName=name(e.name),lead=e.leadTimeDays===''||e.leadTimeDays==null?null:Number(e.leadTimeDays);
      check(lead===null||(Number.isInteger(lead)&&lead>=0&&lead<=365),'Supplier lead time must be 0–365 days or blank.');
      const quantity=e.minimumOrderQuantity===''||e.minimumOrderQuantity==null?null:String(e.minimumOrderQuantity),unit=e.minimumOrderUnit||null;
      if(quantity!==null){check(unit&&['unit','g','eighth','quarter','half','oz','qp','hp','p'].includes(unit),'Supplier MOQ requires a supported unit.');check(BigInt(quantityInNanograms(quantity,unit))>0n,'Supplier MOQ must be positive.');}
      else check(unit===null,'Minimum-order unit requires a quantity.');
      const supplier=suppliers.get(supplierName)??{name:supplierName,purchases:0,cost:0};supplier.leadTimeDays=lead;supplier.minimumOrderQuantity=quantity;supplier.minimumOrderUnit=unit;suppliers.set(supplierName,supplier);break;
    }
    case 'openingStock':
    case 'purchase': {
      const p = entity(products, e.product, 'Product'),
        q = weight(e.quantity, e.unit),
        c = money(e.amount, true);
      assertInventoryDimension(p,e.unit);
      check(p.active !== false, 'Restore this product before adding stock.');
      p.weight = add(p.weight, q);
      p.cost = add(p.cost, c);
      p.bought = add(p.bought, q);
      const capturedProduct = productSnapshotAt(e, p, books);
      batches.push({
        id,
        seq,
        date: e.date,
        product: p.name,
        productId: p.id,
        productSnapshot: capturedProduct,
        enteredQuantity: optional(e, 'enteredQuantity') || null,
        enteredUnit: optional(e, 'enteredUnit') || e.unit,
        supplier: optional(e, 'supplier') || null,
        quantity:q,remainingQuantity:String(q),cost:c,remainingCost:String(c),
        source:e.kind,
      });
      if (e.kind === 'purchase') {
        const paid = e.paid == null || e.paid === '' ? c : money(e.paid, true);
        check(paid <= c, 'Paid amount exceeds purchase.');
        if (paid) cash(account(e.account, 'business'), -paid);
        m.businessCashFlow = add(m.businessCashFlow, -paid);
        if (paid < c)
          payables.set(id, {
            id,
            name: optional(e, 'supplier') || p.name,
            domain: 'business',
            balance: c - paid,
          });
        const supplier = optional(e, 'supplier');
        if (supplier) {
          if (!suppliers.has(supplier)) suppliers.set(supplier, { name: supplier, purchases: 0, cost: 0 });
          const sup = suppliers.get(supplier);
          sup.purchases++;
          sup.cost = add(sup.cost, c);
        }
      }
      break;
    }
    case 'sale': {
      const p = entity(products, e.product, 'Product'),
        q = weight(e.quantity, e.unit),
        c = money(e.amount),
        paid = money(e.received, true),
        creditApplied = e.creditApplied == null || e.creditApplied === '' ? 0 : money(e.creditApplied, true),
        creditId = optional(e, 'creditId'),
        orderId = optional(e, 'orderId') || id;
      assertInventoryDimension(p,e.unit);
      check(paid + creditApplied <= c, 'Cash plus customer credit exceeds sale amount.');
      if (e.settled === true) check(paid + creditApplied === c, 'New customer sales must be fully settled by cash and/or one customer credit.');
      const capturedProduct = productSnapshotAt(e, p, books);
      if (e.pricingSnapshot != null) {
        const snapshot = e.pricingSnapshot;
        check(snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot),
          'Invalid automatic pricing snapshot.');
        const packageWeight = quantityInNanograms(String(snapshot.quantity), snapshot.unit);
        check(BigInt(packageWeight) === BigInt(q),
          'Automatic pricing snapshot quantity does not match the recorded inventory quantity.');
        const quote = quotePrice(p.pricing ?? {}, snapshot.unit, String(snapshot.quantity));
        check(snapshot.unitPrice === quote.unitPrice &&
          snapshot.discountCents === quote.discountCents &&
          snapshot.discountPercent === quote.discountPercent &&
          snapshot.totalCents === quote.totalCents && quote.totalCents === c,
          'Automatic pricing snapshot does not match the product price in effect at this ledger position.');
      }
      check(q <= p.weight, 'Sale exceeds recorded inventory.');
      consumeBatchQuantities(batches,p.id,q);
      check(['delivery', 'pickup'].includes(e.method), 'Choose delivery or pickup.');
      const cust = customer(e.customer, optional(e, 'customerId') || null);
      check(!creditApplied || (cust && creditId), 'A customer and one credit ID are required to apply credit.');
      check(!creditId || creditApplied > 0, 'Credit ID supplied without a credit amount.');
      const order = books.loyaltyOrders.get(orderId) || { id: orderId, date: e.date, customer: cust?.name || '', customerId: cust?.id || null,
        amount: 0, creditId: null, creditApplied: 0, closed: false, settled: true, saleIds: [], stampsAwarded: false };
      check(!order.closed, 'This order is already closed.');
      check(order.date === e.date, 'All sale lines in one order must use the same business date.');
      check(order.customerId === (cust?.id || null), 'All sale lines in an order must belong to the same customer.');
      const orderTotal = add(order.amount, c);
      if (creditApplied) {
        const credit = entity(books.credits, creditId, 'Customer credit');
        check(credit.customerId === cust.id, 'Customer credit belongs to a different customer.');
        check(creditApplied <= credit.remaining, 'Customer credit application exceeds its available balance.');
        check(!order.creditId || order.creditId === creditId, 'Only one customer credit may be used on an order.');
        if (credit.type === 'reward') {
          check(e.closeOrder === true, 'A loyalty reward must be redeemed on a single-line order.');
          check(creditApplied === credit.original && orderTotal >= credit.original,
            'A loyalty reward must be used in full on an order at least equal to its face value.');
        }
        credit.remaining -= creditApplied;
        cust.creditBalance = add(cust.creditBalance ?? 0, -creditApplied);
        books.customerCreditLiability = add(books.customerCreditLiability, -creditApplied);
        order.creditId = creditId;
        order.creditApplied = add(order.creditApplied, creditApplied);
        books.creditApplications.set(id, { id, creditId, customerId: cust.id, orderId, amount: creditApplied });
      }
      order.amount = orderTotal;
      order.settled = order.settled !== false && paid + creditApplied === c;
      books.loyaltyOrders.set(orderId, order);
      const cost = fraction(p.cost, q, p.weight);
      p.cost -= cost;
      p.weight -= q;
      p.sold = add(p.sold, q);
      p.revenue = add(p.revenue, c);
      p.cogs = add(p.cogs, cost);
      p.lastSale = e.date;
      if (paid) cash(account(e.account, 'business'), paid);
      m.revenue = add(m.revenue, c);
      m.cogs = add(m.cogs, cost);
      m.businessCashFlow = add(m.businessCashFlow, paid);
      if (cust) {
        cust.sales++;
        cust.revenue = add(cust.revenue, c);
        cust.cogs = add(cust.cogs, cost);
        cust.last = e.date;
        cust.outstanding = add(cust.outstanding, c - paid - creditApplied);
      }
      if (c > paid + creditApplied) receivables.set(id, { id, customer: cust?.name || '', balance: c - paid - creditApplied });
      const distributionCost =
        e.distributionCost == null || e.distributionCost === '' ? 0 : money(e.distributionCost, true);
      const minutes = e.minutes == null || e.minutes === '' ? 0 : Number(e.minutes);
      check(Number.isInteger(minutes) && minutes >= 0 && minutes <= 1440, 'Enter 0–1440 minutes.');
      if (distributionCost) {
        cash(account(e.expenseAccount || e.account, 'business'), -distributionCost);
        m.expenses = add(m.expenses, distributionCost);
        m.businessCashFlow = add(m.businessCashFlow, -distributionCost);
      }
      m.minutes = add(m.minutes, minutes);
      const method = methods[e.method];
      method.count++;
      if (e.minutes == null || e.minutes === '') {
        method.unmeasuredTime = (method.unmeasuredTime ?? 0) + 1;
        m.unmeasuredTime = (m.unmeasuredTime ?? 0) + 1;
      }
      if (e.distributionCost == null || e.distributionCost === '')
        method.unmeasuredCost = (method.unmeasuredCost ?? 0) + 1;
      method.revenue = add(method.revenue, c);
      method.cogs = add(method.cogs, cost);
      method.cost = add(method.cost, distributionCost);
      method.minutes = add(method.minutes, minutes);
      sales.set(id, {
        id, seq, date: e.date, product: p.name, productId: p.id, productSnapshot: capturedProduct,
        enteredQuantity: optional(e, 'enteredQuantity') || null,
        enteredUnit: optional(e, 'enteredUnit') || e.unit,
        pricingSnapshot: e.pricingSnapshot ? structuredClone(e.pricingSnapshot) : null,
        customer: cust?.name || '', customerId: cust?.id || null,
        method: e.method, revenue: c, remainingRefund: c, remainingSaleCredit: c,
        quantity: q, remainingQuantity: q, cost, remainingCost: cost, distributionCost, orderId,
        settled: paid + creditApplied === c,
      });
      order.saleIds.push(id);
      if (e.closeOrder === true) closeLoyaltyOrder(order);
      if (e.method === 'delivery') books.delivery++;
      else books.pickup++;
      break;
    }
    case 'openingReceivable': {
      receivables.set(id, {
        id,
        name: name(e.name),
        domain: domain(e.domain),
        balance: money(e.amount),
      });
      break;
    }
    case 'collect': {
      const r = entity(receivables, e.sale, 'Receivable'),
        c = money(e.amount);
      check(c <= r.balance, 'Amount exceeds outstanding balance.');
      const originDomain = r.domain ?? 'business';
      cash(account(e.account, originDomain), c);
      r.balance -= c;
      if (originDomain === 'business') m.businessCashFlow = add(m.businessCashFlow, c);
      if (r.customer) customers.get(r.customer).outstanding -= c;
      break;
    }
    case 'payable': {
      const n = name(e.name),
        c = money(e.amount);
      payables.set(id, { id, name: n, domain: domain(e.domain), balance: c });
      break;
    }
    case 'payPayable': {
      const p = entity(payables, e.payable, 'Payable'),
        c = money(e.amount);
      check(c <= p.balance, 'Payment exceeds recorded payable.');
      cash(account(e.account, p.domain), -c);
      p.balance -= c;
      if (p.domain === 'business') m.businessCashFlow = add(m.businessCashFlow, -c);
      break;
    }
    case 'refund': {
      const s = entity(sales, e.sale, 'Sale'),
        c = money(e.amount);
      check(c <= s.remainingRefund, 'Refund exceeds remaining sale amount.');
      const r = receivables.get(s.id);
      const credit = e.credit == null || e.credit === '' ? 0 : money(e.credit, true);
      check(credit <= c && credit <= (r?.balance || 0), 'Credit exceeds outstanding receivable.');
      const paid = c - credit;
      check(paid <= s.remainingRefund - (r?.balance || 0), 'Cash refund exceeds recorded amount received.');
      if (paid) cash(account(e.account, 'business'), -paid);
      if (credit) r.balance -= credit;
      s.remainingRefund -= c;
      methods[s.method].revenue = add(methods[s.method].revenue, -c);
      m.revenue = add(m.revenue, -c);
      m.businessCashFlow = add(m.businessCashFlow, -paid);
      const p = products.get(s.product);
      p.revenue = add(p.revenue, -c);
      if (s.customer) {
        const cust = customers.get(s.customer);
        cust.revenue = add(cust.revenue, -c);
        cust.outstanding -= credit;
      }
      break;
    }
    case 'returnStock': {
      const s = entity(sales, e.sale, 'Sale'),
        q = weight(e.quantity, e.unit);
      check(q <= s.remainingQuantity, 'Return exceeds original sale quantity.');
      const c = fraction(s.remainingCost, q, s.remainingQuantity);
      s.remainingQuantity -= q;
      s.remainingCost -= c;
      const p = products.get(s.product);
      p.weight = add(p.weight, q);
      p.cost = add(p.cost, c);
      p.sold -= q;
      p.cogs -= c;
      methods[s.method].cogs -= c;
      m.cogs = add(m.cogs, -c);
      if (s.customer) customers.get(s.customer).cogs -= c;
      break;
    }
    case 'creditIssue': {
      const cust = customer(e.customer, record(e, 'customerId'));
      const amount = money(e.amount);
      const type = e.creditType;
      check(['sale', 'goodwill'].includes(type), 'Choose sale-related or goodwill customer credit.');
      const reason = name(e.reason);
      let sourceSale = null;
      if (type === 'sale') {
        sourceSale = entity(sales, e.sourceSale, 'Sale');
        check(sourceSale.customerId === cust.id, 'Sale-related credit must belong to this customer.');
        check(sourceSale.settled === true, 'Sale-related credit requires a fully settled original sale.');
        const cap = Math.min(sourceSale.remainingSaleCredit ?? sourceSale.revenue, sourceSale.remainingRefund ?? sourceSale.revenue);
        check(amount <= cap, 'Cumulative sale-related credit cannot exceed the original sale value.');
        sourceSale.remainingSaleCredit = cap - amount;
        m.revenue = add(m.revenue, -amount);
        products.get(sourceSale.product).revenue = add(products.get(sourceSale.product).revenue, -amount);
        methods[sourceSale.method].revenue = add(methods[sourceSale.method].revenue, -amount);
        cust.revenue = add(cust.revenue, -amount);
      } else {
        m.expenses = add(m.expenses, amount);
      }
      books.customerCreditLiability = add(books.customerCreditLiability, amount);
      books.credits.set(id, { id, customer: cust.name, customerId: cust.id, type, sourceSale: sourceSale?.id || null,
        reason, original: amount, remaining: amount, issuedDate: e.date });
      cust.creditBalance = add(cust.creditBalance ?? 0, amount);
      break;
    }
    case 'creditAdjustment': {
      const credit = entity(books.credits, e.creditId, 'Customer credit');
      const cust = customers.get(books.customerIds.get(credit.customerId));
      check(cust, 'Customer credit identity is missing.');
      const amount = money(e.amount);
      name(e.reason);
      check(amount <= credit.remaining, 'Credit adjustment exceeds the unused balance.');
      if (credit.type === 'reward') {
        check(amount === credit.remaining && credit.remaining === credit.original,
          'A loyalty reward can only be cancelled in full before any part is redeemed.');
        const entitlement = entity(books.loyaltyEntitlements, credit.entitlementId, 'Reward entitlement');
        entitlement.status = 'unissued';
        entitlement.creditId = null;
        entitlement.issuedDate = null;
        cust.rewardsIssued = Math.max(0, (cust.rewardsIssued ?? 0) - 1);
        books.loyaltyRewardPayable = add(books.loyaltyRewardPayable, amount);
      } else if (credit.type === 'sale') {
        const source = entity(sales, credit.sourceSale, 'Source sale');
        m.revenue = add(m.revenue, amount);
        products.get(source.product).revenue = add(products.get(source.product).revenue, amount);
        methods[source.method].revenue = add(methods[source.method].revenue, amount);
        cust.revenue = add(cust.revenue, amount);
      } else {
        m.expenses = add(m.expenses, -amount);
      }
      if (credit.type !== 'reward')
        books.customerCreditLiability = add(books.customerCreditLiability, -amount);
      else
        books.customerCreditLiability = add(books.customerCreditLiability, -amount);
      credit.remaining -= amount;
      cust.creditBalance = add(cust.creditBalance ?? 0, -amount);
      books.creditAdjustments.set(id, { id, creditId: credit.id, customerId: cust.id, amount, reason: e.reason, date: e.date });
      break;
    }
    case 'rewardValueApproved': {
      const amount = money(e.amount);
      name(e.note);
      check(books.rewardValue === null, 'The fixed loyalty reward value has already been approved and cannot be changed or reapproved.');
      books.rewardValue = amount;
      let accrued = 0;
      for (const entitlement of books.loyaltyEntitlements.values()) {
        if (entitlement.status === 'unissued' && !entitlement.accrued) {
          entitlement.value = amount;
          entitlement.accrued = true;
          accrued = add(accrued, amount);
        }
      }
      books.loyaltyRewardPayable = add(books.loyaltyRewardPayable, accrued);
      m.expenses = add(m.expenses, accrued);
      break;
    }
    case 'rewardIssue': {
      let entitlement = books.loyaltyEntitlements.get(e.entitlement);
      const exception = !entitlement;
      const amount = money(e.amount);
      check(books.rewardValue !== null && amount === books.rewardValue,
        'Reward issuance must use the approved fixed program value.');
      if (exception) {
        const cust = customer(record(e, 'customer'), record(e, 'customerId'));
        entitlement = { id: e.entitlement, customer: cust.name, customerId: cust.id,
          earnedDate: e.earnedDate || e.date, status: 'unissued', value: amount, accrued: false, correctionException: true };
        books.loyaltyEntitlements.set(entitlement.id, entitlement);
        books.loyaltyExceptions.set(entitlement.id, { entitlementId: entitlement.id, customer: cust.name,
          customerId: cust.id, date: e.date, acknowledged: false,
          reason: 'A later correction invalidated the original qualifying order after reward issuance.' });
        books.loyaltyRewardPayable = add(books.loyaltyRewardPayable, amount);
        m.expenses = add(m.expenses, amount);
        entitlement.accrued = true;
      }
      check(entitlement.status === 'unissued', 'Reward entitlement has already been issued.');
      check(entitlement.accrued && entitlement.value === books.rewardValue,
        'Approve a fixed reward value before issuing reward credit.');
      const cust = customer(entitlement.customer, entitlement.customerId);
      if (e.customerId) check(e.customerId === cust.id, 'Reward customer identity does not match the entitlement.');
      entitlement.status = 'issued';
      entitlement.issuedDate = e.date;
      entitlement.creditId = id;
      books.loyaltyRewardPayable = add(books.loyaltyRewardPayable, -books.rewardValue);
      books.customerCreditLiability = add(books.customerCreditLiability, books.rewardValue);
      books.credits.set(id, { id, customer: cust.name, customerId: cust.id, type: 'reward',
        entitlementId: entitlement.id, reason: 'Ten-stamp loyalty reward', original: books.rewardValue,
        remaining: books.rewardValue, issuedDate: e.date });
      cust.creditBalance = add(cust.creditBalance ?? 0, books.rewardValue);
      cust.rewardsIssued = (cust.rewardsIssued ?? 0) + 1;
      break;
    }
    case 'loyaltyAdjustment': {
      const exception = entity(books.loyaltyExceptions, e.entitlement, 'Loyalty exception');
      check(!exception.acknowledged, 'Loyalty exception has already been acknowledged.');
      exception.acknowledged = true;
      exception.acknowledgedDate = e.date;
      exception.ownerReason = name(e.reason);
      break;
    }
    case 'orderClose': {
      const order = entity(books.loyaltyOrders, e.orderId, 'Order');
      closeLoyaltyOrder(order);
      break;
    }
    case 'monthClose':
    case 'monthReopen': {
      check(
        typeof e.period === 'string' &&
          /^\d{4}-\d{2}$/.test(e.period) &&
          validDate(e.period + '-01') &&
          e.period < e.date.slice(0, 7),
        'Select a completed calendar month.',
      );
      name(e.note);
      monthRow(months, e.period + '-01');
      break;
    }
    case 'stockLoss': {
      const p = entity(products, e.product, 'Product'),
        q = weight(e.quantity, e.unit);
      assertInventoryDimension(p,e.unit);
      check(q <= p.weight, 'Loss exceeds stock.');
      consumeBatchQuantities(batches,p.id,q);
      const cost = fraction(p.cost, q, p.weight);
      p.weight -= q;
      p.cost -= cost;
      m.expenses = add(m.expenses, cost);
      name(e.note);
      break;
    }
    case 'reconcile': {
      const staleAllowed=e.managedPeriod===true ||
        (Boolean(e.statementRef) && (books.reopenedPeriods?.get(period)??0)>seq);
      const a = staleAllowed ? accounts.get(e.account) : account(e.account);
      const c = e.managedPeriod===true && typeof e.amount==='string' && e.amount.startsWith('-')
        ? -money(e.amount.slice(1), true) : money(e.amount, true);
      name(e.note);
      if(!a&&staleAllowed)break; // Original statement stays in the immutable history.
      if (staleAllowed && a.balance!==c) {
        if (a.statementPeriod===period) { delete a.statementPeriod; delete a.statementCents; m.statementMatched=(m.statementMatched??1)-1; }
        break; // Preserved historical verification no longer matches corrected books.
      }
      check(a.balance === c, 'Balance differs; record a documented correction before reconciling.');
      if (optional(e, 'statementRef')) {
        check(monthEnd(), 'Statement reconciliation must use the last calendar day of the month.');
        if (a.statementPeriod !== period) {
          a.statementPeriod = period;
          a.statementCents = c;
          m.statementMatched = (m.statementMatched ?? 0) + 1;
        }
      }
      break;
    }
    case 'time': {
      const n = Number(e.minutes);
      check(Number.isSafeInteger(n) && n > 0 && n <= 1440, 'Enter 1–1440 minutes.');
      m.minutes = add(m.minutes, n);
      break;
    }
    case 'asset': {
      const n = name(e.name);
      fresh(assets, n, { name: n, domain: domain(e.domain), value: money(e.amount, true) });
      break;
    }
    case 'borrow': {
      const a = account(e.account),
        n = name(e.name),
        c = money(e.amount);
      if (!debts.has(n)) debts.set(n, { name: n, domain: a.domain, original: 0, balance: 0 });
      const debt = debts.get(n);
      check(debt.domain === a.domain, 'Choose an account in the debt domain.');
      debt.original = add(debt.original, c);
      debt.balance = add(debt.balance, c);
      debt.paymentReview = null;
      cash(a, c);
      break;
    }
    case 'bill': {
      const c = money(e.amount),
        d = domain(e.domain);
      name(e.category);
      payables.set(id, { id, name: name(e.name), domain: d, balance: c });
      if (d === 'business') m.expenses = add(m.expenses, c);
      break;
    }
    case 'assetPurchase': {
      const a = account(e.account),
        n = name(e.name),
        c = money(e.amount);
      cash(a, -c);
      fresh(assets, n, { name: n, domain: a.domain, value: c });
      if (a.domain === 'business') m.businessCashFlow = add(m.businessCashFlow, -c);
      break;
    }
    case 'assetDisposal': {
      const asset = entity(assets, e.name, 'Asset');
      check(!asset.disposed, 'Asset already disposed.');
      const c = money(e.amount, true),
        a = account(e.account, asset.domain),
        gain = c - asset.value;
      cash(a, c);
      asset.value = 0;
      asset.disposed = true;
      if (a.domain === 'business') {
        m.businessCashFlow = add(m.businessCashFlow, c);
        // Disclose proceeds separately so the recurring-income screen cannot treat them as operating receipts.
        if (m.assetDisposalProceeds !== undefined)
          m.assetDisposalProceeds = add(m.assetDisposalProceeds, c);
        m.assetGain = add(m.assetGain ?? 0, gain);
      }
      break;
    }
    case 'assetAdjustment': {
      const a = entity(assets, e.name, 'Asset');
      check(!a.disposed, 'Asset already disposed.');
      a.value = money(e.amount, true);
      name(e.note);
      break;
    }
    case 'settings': {
      books.settings = {
        businessReserve: money(e.businessReserve, true),
        personalReserve: money(e.personalReserve, true),
        monthlyTax: money(e.monthlyTax, true),
        monthlyWorkingCapital: money(e.monthlyWorkingCapital, true),
        monthlyPersonalExpenses: money(e.monthlyPersonalExpenses, true),
        monthlyBusinessExpenses: money(e.monthlyBusinessExpenses, true),
      };
      break;
    }
    case 'order': {
      const n = name(e.name);
      check(['requested', 'completed', 'cancelled'].includes(e.status), 'Invalid order status.');
      orders.set(n, {
        name: n,
        status: e.status,
        customer: optional(e, 'customer'),
        note: optional(e, 'note'),
        date: e.date,
      });
      break;
    }
    case 'customerFeedback': {
      check(['delivery', 'pickup', 'general'].includes(e.method), 'Choose delivery, pickup or general.');
      check(['positive', 'issue', 'request'].includes(e.feedbackType), 'Choose a feedback type.');
      const topic = name(e.name);
      feedback.set(id, {
        id,
        date: e.date,
        customer: optional(e, 'customer'),
        method: e.method,
        type: e.feedbackType,
        topic,
        note: optional(e, 'note'),
        resolved: false,
      });
      break;
    }
    case 'resolveFeedback': {
      const issue = entity(feedback, e.feedback, 'Feedback');
      check(issue.type === 'issue' && !issue.resolved, 'Choose an unresolved issue.');
      issue.resolved = true;
      issue.resolvedDate = e.date;
      issue.resolution = name(e.note);
      break;
    }
    case 'strategyDecision': {
      const title = name(e.name),
        metric = name(e.metric),
        baseline = optional(e, 'baseline'),
        target = optional(e, 'target');
      check(baseline && target, 'Record a baseline and target.');
      check(
        validDate(e.reviewDate) && e.reviewDate >= e.date,
        'Choose a review date on or after the decision.',
      );
      const trackedMetric = e.trackedMetric || null;
      check(
        !trackedMetric || Object.hasOwn(tracked, trackedMetric),
        'Choose a supported financial measure.',
      );
      decisions.set(id, {
        id,
        title,
        metric,
        baseline,
        target,
        trackedMetric,
        recordedBaseline: trackedMetric ? tracked[trackedMetric] : null,
        date: e.date,
        reviewDate: e.reviewDate,
        reason: name(e.note),
        outcome: null,
      });
      break;
    }
    case 'strategyOutcome': {
      const decision = entity(decisions, e.decision, 'Decision');
      check(
        !decision.outcome,
        'This decision already has a recorded outcome. Correct the existing record if necessary.',
      );
      check(
        ['met', 'partly met', 'not met', 'inconclusive'].includes(e.result),
        'Choose an outcome classification.',
      );
      decision.outcome = {
        date: e.date,
        result: e.result,
        actual: name(e.actual),
        recordedActual: decision.trackedMetric ? tracked[decision.trackedMetric] : null,
        note: name(e.note),
      };
      break;
    }
    case 'demand': {
      const lost = e.lost === true || e.lost === 'yes';
      const quantity = e.quantity ? weight(e.quantity, e.unit) : null;
      const potentialRevenue = e.amount ? money(e.amount, true) : null;
      observations.push({
        id,
        kind: e.kind,
        date: e.date,
        name: name(e.name),
        note: optional(e, 'note'),
        lost,
        quantity,
        potentialRevenue,
      });
      break;
    }
    case 'decision':
    case 'outcome':
    case 'supplierNote':
      observations.push({
        id,
        kind: e.kind,
        date: e.date,
        name: name(e.name),
        note: optional(e, 'note'),
      });
      break;
  }
  if (product && (product.weight !== openingWeight || product.cost !== openingCost)) {
    if (product.weight > 0 && openingWeight === 0) product.stockedSince = e.date;
    const day = dayNumber(e.date),
      prior = stockDays.get(productName) ?? { first: day, last: day, area: 0n };
    prior.area += BigInt(openingCost) * (day - prior.last);
    prior.last = day;
    stockDays.set(productName, prior);
    movements.push({
      id,
      date: e.date,
      product: productName,
      kind: e.kind,
      weightChange: product.weight - openingWeight,
      costChange: product.cost - openingCost,
      weight: product.weight,
      cost: product.cost,
    });
  }
  const entry = finishEntry();
  if (entry) {
    journal.push(entry);
    for (const line of entry.lines) {
      const delta = line.debit - line.credit;
      if (line.group === 'Cash') {
        const a = accounts.get(line.name);
        if (a?.statementPeriod === period) {
          delete a.statementPeriod;
          delete a.statementCents;
          m.statementMatched--;
        }
      }
      if (line.group === 'Cash' && line.domain === 'business')
        tracked.businessCash = add(tracked.businessCash, delta);
      if (line.group === 'Debt') tracked.debt = add(tracked.debt, -delta);
      if (line.group === 'Receivable') tracked.receivables = add(tracked.receivables, delta);
      if (line.group === 'Inventory') tracked.inventory = add(tracked.inventory, delta);
    }
  }
  if (m.statementMatched !== undefined && monthEnd()) m.statementAccounts = books.accountCount;
}
export const MAX_GROUPED_CORRECTIONS = 8;
export function correctionEdits(event) {
  if (event.kind !== 'correct' && event.kind !== 'correctGroup') return null;
  const group = event.kind === 'correctGroup';
  const edits = group ? event.edits : [event];
  check(Array.isArray(edits) && edits.length >= (group ? 2 : 1) &&
    edits.length <= MAX_GROUPED_CORRECTIONS, 'Choose two to eight corrections.');
  const targets = new Set();
  for (const edit of edits) {
    check(edit && typeof edit.target === 'string' && edit.target.length > 0 &&
      !targets.has(edit.target), 'Choose distinct original activities.');
    check(edit.replacement === null ||
      (edit.replacement && !Array.isArray(edit.replacement) && kinds.includes(edit.replacement.kind)),
      'Invalid replacement.');
    if (group)
      check(typeof edit.reason === 'string' && edit.reason.trim() && edit.reason.length <= 500,
        'Enter a reason for each correction.');
    targets.add(edit.target);
  }
  return edits;
}
export function effectiveEvent(raw, originalId) {
  const edits = correctionEdits(raw);
  if (!edits) return raw;
  const edit = edits.find(e => e.target === originalId);
  check(edit, 'Correction does not reference the indexed activity.');
  return edit.replacement;
}

export function replay(rows, today, {asOf=today} = {}) {
  check(validDate(today) && validDate(asOf) && asOf<=today, 'Invalid as-of date.');
  const originals = new Map(),
    revisions = new Map(),
    revisionSeq = new Map(),
    changedMonths = new Map(),
    closures = new Map();
  const touched = (event, seq) => {
    const period = financialMonth(event);
    if (period) changedMonths.set(period, seq);
  };
  for (const row of rows) {
    const e = row.event;
    check(e && typeof e === 'object' && !Array.isArray(e), 'Invalid event.');
    const edits = correctionEdits(e);
    if (edits) {
      for (const { target, replacement } of edits) {
        check(originals.has(target), 'Correction target does not exist.');
        const targetEvent = originals.get(target).event;
        check(targetEvent.kind !== 'catalogOrganization' && replacement?.kind !== 'catalogOrganization',
          'Change catalog organization through its dedicated workflow, not a ledger correction.');
        check(targetEvent.kind !== 'customerAlias' && replacement?.kind !== 'customerAlias',
          'Change a profile grouping through its dedicated workflow, not a ledger correction.');
        check(targetEvent.kind!=='debtPaymentReview'&&replacement?.kind!=='debtPaymentReview',
          'Record a new debt-payment review rather than changing the previous review.');
        check(!['creditIssue', 'creditAdjustment', 'rewardIssue', 'rewardValueApproved', 'loyaltyAdjustment'].includes(targetEvent.kind),
          'Credit and loyalty liability events require an explicit, reasoned adjustment; they cannot be voided or replaced directly.');
        check(!replacement || !['creditIssue', 'creditAdjustment', 'rewardIssue', 'rewardValueApproved', 'loyaltyAdjustment'].includes(replacement.kind),
          'Credit and loyalty liability events must be appended directly with their dedicated commands.');
        if (targetEvent.kind === 'sale' && replacement?.kind === 'sale') {
          check((replacement.orderId || target) === (targetEvent.orderId || target),
            'A sale correction cannot change the immutable order ID.');
          if (targetEvent.customerId)
            check(replacement.customerId === targetEvent.customerId,
              'A sale correction cannot change the immutable customer ID.');
        }
        if (targetEvent.kind === 'customer' && replacement?.kind === 'customer' && targetEvent.customerId)
          check(replacement.customerId === targetEvent.customerId,
            'A customer correction cannot change the immutable customer ID.');
        const old = revisions.has(target) ? revisions.get(target) : targetEvent;
        touched(old, row.seq);
        touched(replacement, row.seq);
        revisions.set(target, replacement);
        revisionSeq.set(target, row.seq);
      }
    } else {
      check(kinds.includes(e.kind), 'Unknown activity.');
      originals.set(row.id, row);
      touched(e, row.seq);
    }
  }
  const active = [];
  for (const row of originals.values()) {
    if (!revisions.has(row.id)) active.push(row);
    else if (revisions.get(row.id) !== null) active.push({ ...row, event: revisions.get(row.id) });
  }
  originals.clear();
  revisions.clear();
  for (const r of active)
    check(
      validDate(r.event.date) && r.event.date <= today,
      'Activity date must be valid and not in the future.',
    );
  active.sort((a, b) => a.event.date.localeCompare(b.event.date) || a.seq - b.seq);
  const books = newBooks();
  books.reopenedPeriods=new Map();
  for(const row of active) if(row.event.kind==='monthReopen'&&row.event.managedPeriod===true){
    const key=row.event.period;
    books.reopenedPeriods.set(key,Math.max(books.reopenedPeriods.get(key)??0,row.seq));
  }
  const cutoff = asOf===today ? active : active.filter(r=>r.event.date<=asOf);
  for (const row of cutoff) applyRow(books, row, asOf);
  return reportBooks(books, asOf, { active:cutoff, revisionSeq, closures, changedMonths });
}
export const monthSummary = (x) => ({
  ...x,
  grossProfit: add(x.revenue, -x.cogs),
  netProfit: add(add(add(x.revenue, -x.cogs), -x.expenses), x.assetGain ?? 0),
  profitPerHour: x.unmeasuredTime ? null : hourly(add(x.revenue - x.cogs - x.expenses, x.assetGain ?? 0), x.minutes),
});
export function productMetric(product, period, today) {
  const x = product;
  const metric = {
    name: x.name,
    grossProfit: x.revenue - x.cogs,
    grossMargin: x.revenue > 0 ? (x.revenue - x.cogs) / x.revenue : null,
    returnOnSoldCost: x.cogs > 0 ? (x.revenue - x.cogs) / x.cogs : null,
    costPerGram: x.weight > 0 ? x.cost / (x.weight / 1e9) : null,
  };
  const end = dayNumber(today) + 1n;
  const area = period ? period.area + BigInt(product.cost) * (end - period.last) : 0n;
  metric.turnover = area > 0n ? Number(BigInt(product.cogs) * (end - period.first)) / Number(area) : null;
  metric.turnoverDays = period ? Number(end - period.first) : null;
  metric.realizedPricePerGram = product.sold > 0 ? product.revenue / (product.sold / 1e9) : null;
  return metric;
}
export function stockRiskDate(p) {
  if (!(p?.weight > 0)) return null;
  return [p.lastSale, p.stockedSince].filter(Boolean).sort().at(-1) ?? null;
}
export function stockRiskInsight(p, today) {
  const date = stockRiskDate(p);
  return date && Date.parse(today) - Date.parse(date) >= 30 * 86400000
    ? {kind: 'inventory', text: p.name + ': no recorded sale for at least 30 days of current stock; review demand.'}
    : null;
}
export function reportBooks(
  books,
  today,
  {
    active = [],
    revisionSeq = new Map(),
    closures = new Map(),
    changedMonths = new Map(),
    history,
    totals,
    approved,
    customerStats,
  } = {},
) {
  const {
    accounts,
    products,
    debts,
    receivables,
    payables,
    sales,
    customers,
    assets,
    months,
    observations,
    orders,
    journal,
    batches,
    movements,
    stockDays,
    feedback,
    decisions,
    methods,
    suppliers,
    tracked,
    settings,
    firstDate,
    delivery,
    pickup,
  } = books;
  const a = [...accounts.values()],
    p = [...products.values()],
    d = [...debts.values()],
    r = [...receivables.values()],
    ap = [...payables.values()],
    av = [...assets.values()];
  const personalCash = totals
      ? (totals.personalCash ?? 0)
      : sum(
          a.filter((x) => x.domain === 'personal'),
          (x) => x.balance,
        ),
    businessCash = totals
      ? (totals.businessCash ?? 0)
      : sum(
          a.filter((x) => x.domain === 'business'),
          (x) => x.balance,
        );
  const personalDebt = totals
      ? (totals.personalDebt ?? 0)
      : sum(
          d.filter((x) => x.domain === 'personal'),
          (x) => x.balance,
        ),
    businessDebt = totals
      ? (totals.businessDebt ?? 0)
      : sum(
          d.filter((x) => x.domain === 'business'),
          (x) => x.balance,
        );
  const inventory = totals ? tracked.inventory : sum(p, (x) => x.cost),
    ar = totals ? add(totals.businessAR, totals.personalAR) : sum(r, (x) => x.balance),
    personalReceivables =
      totals?.personalAR ??
      sum(
        r.filter((x) => x.domain === 'personal'),
        (x) => x.balance,
      ),
    businessReceivables = ar - personalReceivables,
    personalAssets = totals
      ? (totals.personalAssets ?? 0)
      : sum(
          av.filter((x) => x.domain === 'personal'),
          (x) => x.value,
        ),
    businessAssets = totals
      ? (totals.businessAssets ?? 0)
      : sum(
          av.filter((x) => x.domain === 'business'),
          (x) => x.value,
        );
  const personalPayables =
      totals?.personalAP ??
      sum(
        ap.filter((x) => x.domain === 'personal'),
        (x) => x.balance,
      ),
    businessPayables =
      totals?.businessAP ??
      sum(
        ap.filter((x) => x.domain === 'business'),
        (x) => x.balance,
      );
  const personalWorth = add(
      add(add(personalCash, personalAssets), personalReceivables),
      -add(personalDebt, personalPayables),
    ),
    businessEquity = add(
      add(add(businessCash, inventory), businessReceivables),
      add(businessAssets, -add(add(add(businessDebt, businessPayables), books.customerCreditLiability ?? 0), books.loyaltyRewardPayable ?? 0)),
    );
  const liquidity=liquidityReview({today,settings,businessCash,businessDebt,businessPayables,
    businessAccountKnown:totals?!!totals.businessAccounts:a.some(x=>x.domain==='business'),debts:d,
    customerCreditLiability:books.customerCreditLiability??0,loyaltyRewardPayable:books.loyaltyRewardPayable??0,
    unpricedLoyalty:books.rewardValue==null&&[...books.loyaltyEntitlements.values()].some(x=>x.status==='unissued'),
  });
  const monthly = [...months.values()].sort((a, b) => a.month.localeCompare(b.month)).map(monthSummary);
  const lastSix = Array.from({ length: 6 }, (_, i) => {
    const date = new Date(today + 'T00:00:00Z');
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() - 6 + i);
    return date.toISOString().slice(0, 7);
  });
  // No employment income, interest or speculative estimates. A conservative indicator,
  // not an exit-readiness assessment. Incomplete months cannot qualify.
  for (const r of active)
    if (r.event.kind === 'monthReopen') closures.delete(r.event.period);
    else if (r.event.kind === 'monthClose') {
      const approval = revisionSeq.get(r.id) ?? r.seq;
      closures.set(r.event.period, Math.max(closures.get(r.event.period) ?? 0, approval));
    }
  const closedMonths =
    approved ??
    [...closures]
      .filter(([k, seq]) => ![...changedMonths].some(([period, changed]) => period <= k && changed >= seq))
      .map(([k]) => k)
      .sort();
  const verifiedMonths = closedMonths.filter((k) => hasVerifiedCashStatements(months.get(k)));
  const qualifying =
    settings &&
    firstDate &&
    lastSix.every((k) => verifiedMonths.includes(k) && monthly.some((m) => m.month === k));
  const verifiedCapacity=qualifying
    ? lastSix.map(k=>monthlyOwnerCashCapacity(monthly.find(m=>m.month===k),settings))
    : [];
  const sustainable=liquidity.available!==null&&verifiedCapacity.length===6&&verifiedCapacity.every(n=>n!==null)
    ?Math.max(0,Math.min(liquidity.available,...verifiedCapacity)):null;
  // Only the reward-pricing review may evaluate a proposed price against
  // otherwise verified capacity; an unpriced promise still locks all live draws.
  const sustainableBeforeUnpricedLoyalty=sustainable===null&&liquidity.readyExceptUnpricedLoyalty&&
    verifiedCapacity.length===6&&verifiedCapacity.every(n=>n!==null)
      ?Math.max(0,Math.min(liquidity.remainingAfterKnownProtections,...verifiedCapacity)):null;
  const deployable = liquidity.available;
  const debt = add(personalDebt, businessDebt),
    originalDebt = totals ? (totals.originalDebt ?? 0) : sum(d, (x) => x.original);
  const insights = [];
  if (!settings)
    insights.push({
      kind: 'data',
      text: 'Set reserve and monthly provision assumptions before allocating capital.',
    });
  if (!(totals ? totals.businessAccounts : a.some((x) => x.domain === 'business')))
    insights.push({ kind: 'data', text: 'Add a named business cash account and opening balance.' });
  if (debt > 0)
    insights.push({
      kind: 'debt',
      text: 'Review recorded debt and available surplus before making a repayment.',
    });
  if (settings && businessCash < settings.businessReserve)
    insights.push({ kind: 'risk', text: 'Business cash is below your stated reserve.' });
  if (sustainable === null)
    insights.push({
      kind: 'data',
      text: 'Sustainable income not established: requires six months with recorded cash statement reconciliation, close attestations and reserve assumptions.',
    });
  const customerRows = [...customers.values()],
    totalRevenue = totals ? (totals.revenue ?? 0) : sum(p, (x) => x.revenue),
    returning = customerRows.filter((x) => x.sales > 1).length;
  const analytics = {
    knownCustomers: customerRows.length,
    returningCustomers: returning,
    repeatCustomerRate: customerRows.length ? returning / customerRows.length : null,
    identifiedRevenue: sum(customerRows, (x) => x.revenue),
    totalRevenue,
    largestCustomerRevenueShare:
      totalRevenue > 0 && customerRows.length
        ? customerRows.reduce((max, x) => Math.max(max, x.revenue), 0) / totalRevenue
        : null,
    products: p.map((x) => productMetric(x, stockDays.get(x.name), today)),
    distribution: Object.entries(methods).map(([method, x]) => ({
      method,
      ...x,
      contribution: x.revenue - x.cogs - x.cost,
      profitPerHour: x.unmeasuredTime ? null : hourly(x.revenue - x.cogs - x.cost, x.minutes),
    })),
  };
  if (customerStats) Object.assign(analytics, customerStats);
  if (analytics.largestCustomerRevenueShare !== null && analytics.largestCustomerRevenueShare > 0.5)
    insights.push({
      kind: 'concentration',
      text: 'A named customer accounts for over half of recorded net sales revenue; review concentration risk.',
    });
  const feedbackRows = [...feedback.values()];
  const customerExperience = {
    recorded: feedbackRows.length,
    positive: feedbackRows.filter((x) => x.type === 'positive').length,
    requests: feedbackRows.filter((x) => x.type === 'request').length,
    openIssues: feedbackRows.filter((x) => x.type === 'issue' && !x.resolved).length,
    resolvedIssues: feedbackRows.filter((x) => x.resolved).length,
    feedback: feedbackRows,
  };
  if (totals)
    Object.assign(customerExperience, {
      recorded: totals.feedback ?? 0,
      positive: totals.positive ?? 0,
      requests: totals.request ?? 0,
      openIssues: (totals.issue ?? 0) - (totals.resolved ?? 0),
      resolvedIssues: totals.resolved ?? 0,
    });
  if (customerExperience.openIssues)
    insights.unshift({
      kind: 'customer',
      text:
        customerExperience.openIssues +
        ' recorded customer issue(s) remain unresolved. Review service issues before prioritizing expansion.',
    });
  const levels = [240000, 300000, 350000].map((target) => ({
    target,
    progress: sustainable === null ? null : Math.min(1, sustainable / target),
    achieved: sustainable !== null && sustainable >= target,
  }));
  const result = {
    journal,
    batches,
    movements,
    decisions: [...decisions.values()],
    accounts: a,
    products: p,
    categories: [...books.categories.values()],
    catalogOrganization: [...books.catalogOrganization.values()],
    debts: d,
    receivables: r,
    payables: ap,
    sales: [...sales.values()],
    closedMonths,
    verifiedMonths,
    analytics,
    customerExperience,
    suppliers: [...suppliers.values()],
    customers: [...customers.values()],
    customerAliases: [...books.customerAliases.values()],
    customerCredits: [...books.credits.values()],
    creditApplications: [...books.creditApplications.values()],
    creditAdjustments: [...books.creditAdjustments.values()],
    loyaltyOrders: [...books.loyaltyOrders.values()],
    loyaltyEntitlements: [...books.loyaltyEntitlements.values()],
    loyaltyStamps: [...books.loyaltyStamps.values()],
    loyaltyExceptions: [...books.loyaltyExceptions.values()],
    rewardValue: books.rewardValue,
    assets: av,
    orders: [...orders.values()],
    observations,
    monthly,
    settings,
    summary: {
      personalCash,
      businessCash,
      personalDebt,
      businessDebt,
      personalPayables,
      businessPayables,
      inventory,
      receivables: ar,
      personalReceivables,
      businessReceivables,
      personalAssets,
      businessAssets,
      personalWorth,
      businessEquity,
      customerCreditLiability: books.customerCreditLiability ?? 0,
      loyaltyRewardPayable: books.loyaltyRewardPayable ?? 0,
      netWorth: add(personalWorth, businessEquity),
      debt,
      originalDebt,
      deployable,
      liquidity,
      sustainable,
      sustainableBeforeUnpricedLoyalty,
      delivery,
      pickup,
      personalRunway: settings?.monthlyPersonalExpenses
        ? personalCash / settings.monthlyPersonalExpenses
        : null,
      businessRunway: settings?.monthlyBusinessExpenses
        ? businessCash / settings.monthlyBusinessExpenses
        : null,
    },
    levels,
    insights,
  };
  result.achievements =
    history ??
    progressHistory(
      active,
      journal,
      new Map(verifiedMonths.map((k) => [k, closures.get(k)])),
      monthly,
      today,
      revisionSeq,
    );
  result.forecast = forecast(result, today);
  result.allocation = capitalPlan(
    result,
    today,
    totals ? (totals.drawMonth === today.slice(0, 7) ? totals.draw : 0) : undefined,
  );
  result.strategy = strategyState(result, totals?.demand);
  return result;
}
export function simulate(
  state,
  {
    months,
    monthlySurplus,
    repayment,
    reinvestment,
    reserves,
    personalIncome = '0',
    monthlyShock = '0',
    oneTimeShock = '0',
  },
) {
  const n = Number(months);
  check(Number.isInteger(n) && n >= 1 && n <= 36, 'Choose 1–36 months.');
  const surplus = money(monthlySurplus, true),
    repay = money(repayment, true),
    invest = money(reinvestment, true),
    reserve = money(reserves, true),
    income = money(personalIncome, true);
  check(state.summary.deployable !== null, 'Verify the current cash protections and debt payment coverage before allocating funds.');
  check(
    repay + invest + reserve + income <= state.summary.deployable,
    'Allocation exceeds deployable business capital.',
  );
  check(repay <= state.summary.businessDebt, 'Repayment exceeds business debt.');
  const shock = money(monthlyShock, true),
    one = money(oneTimeShock, true),
    base = state.summary.businessCash - repay - invest - reserve - income;
  const stressStart = int(base - one),
    stressMonthly = int(surplus - shock),
    stressEnd = int(stressStart + stressMonthly * n);
  const firstBreach=(initial,end)=>initial<0?0:
    stressMonthly<0&&end<0?Math.floor(initial/-stressMonthly)+1:null;
  const protectionCents=state.summary.liquidity?.cashAfterProtections==null?
    state.summary.businessCash-state.summary.deployable:
    state.summary.businessCash-state.summary.liquidity.cashAfterProtections;
  const headroomStart=int(stressStart-protectionCents),headroomEnd=int(stressEnd-protectionCents);
  const firstShortfall =
    stressStart < 0
      ? 0
      : stressMonthly < 0 && stressEnd < 0
        ? Math.floor(stressStart / -stressMonthly) + 1
        : null;
  return {
    assumptions: {
      months: n,
      monthlySurplus: surplus,
      repayment: repay,
      reinvestment: invest,
      reserves: reserve,
      personalIncome: income,
      monthlyShock: shock,
      oneTimeShock: one,
    },
    remainingBusinessDebt: state.summary.businessDebt - repay,
    scenarios: [0.5, 1, 1.5].map((f, i) => ({
      name: ['Conservative', 'Baseline', 'Optimistic'][i],
      factor: f,
      endingUnallocatedCash: int(base + Math.round(surplus * f) * n),
      endingBankCash:int(base+reserve+Math.round(surplus*f)*n),
      endingProtectionHeadroom:int(base-protectionCents+Math.round(surplus*f)*n),
    })),
    stress: {
      endingUnallocatedCash: stressEnd,
      firstShortfallMonth: firstShortfall,
      endingBankCash:int(stressEnd+reserve),
      endingProtectionHeadroom:headroomEnd,
      firstProtectionBreachMonth:firstBreach(headroomStart,headroomEnd),
      reserveFloorBreached: Math.min(stressStart, stressEnd) + reserve < state.settings.businessReserve,
    },
    alternatives: {
      retainAllEndingCash: int(state.summary.businessCash + surplus * n),
      selectedEndingCash: int(base + surplus * n),
      cashCommitted: repay + invest + reserve + income,
      personalCashAfterDraw: add(state.summary.personalCash, income),
    },
    note: 'Illustration, not a prediction. Existing protections remain ring-fenced at their current amounts throughout this scenario; actual liability timing and later provisions may change. New reserves are still owned and reinvestment returns are not assumed.',
  };
}
