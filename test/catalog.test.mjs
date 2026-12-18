import test from 'node:test';
import assert from 'node:assert/strict';
import { replay, weight } from '../builda-engine.mjs';
import {
  RETAIL_UNITS, quantityInNanograms, inventoryUnitsAvailable, gramsStringFromNanograms, parseCategoryFields,
  validateProductAttributes, validatePricing, quotePrice, projectedRevenueByUnit,
} from '../builda-catalog.mjs';

const date = '2026-12-17';
const row = (kind, fields, seq) => ({ id: 'catalog-' + seq, seq, event: { kind, date, ...fields } });

test('retail selling units convert exactly to the gram-based inventory ledger', () => {
  const expected = { g: 1, eighth: 3.5, quarter: 7, half: 14, oz: 28, qp: 112, hp: 224, p: 448 };
  for (const [unit, grams] of Object.entries(expected)) {
    assert.equal(quantityInNanograms('1', unit), String(grams * 1_000_000_000));
    assert.equal(gramsStringFromNanograms(quantityInNanograms('1', unit)), String(grams));
  }
  assert.equal(quantityInNanograms('2', 'eighth'), '7000000000');
  assert.equal(quantityInNanograms('0.5', 'quarter'), '3500000000');
  assert.equal(quantityInNanograms('0.000001', 'eighth'), '3500');
  assert.equal(quantityInNanograms('0.000000001', 'g'), '1');
  assert.throws(() => quantityInNanograms('0.000000001', 'eighth'), /represented exactly/);
  assert.equal(weight('0.0000035', 'g'), 3500);
  assert.equal(weight('1', 'oz'), 28_349_523_125, 'historical physical-ounce conversion must remain unchanged');
  assert.equal(quantityInNanograms('1', 'oz'), '28000000000', 'new retail ounce remains exactly 28g');
  assert.deepEqual(Object.keys(RETAIL_UNITS).filter((unit) => unit !== 'unit'), Object.keys(expected));
  assert.deepEqual(inventoryUnitsAvailable(112_000_000_000), [
    { unit: 'g', quantity: 112 }, { unit: 'eighth', quantity: 32 },
    { unit: 'quarter', quantity: 16 }, { unit: 'half', quantity: 8 },
    { unit: 'oz', quantity: 4 }, { unit: 'qp', quantity: 1 },
  ]);
  assert.throws(() => quantityInNanograms('0', 'g'), /outside the supported range/);
  assert.throws(() => quantityInNanograms('1', 'case'), /Choose g/);
});

test('category fields are customizable, normalized, and required only when configured', () => {
  const fields = parseCategoryFields('Brand, Strain');
  assert.deepEqual(fields, [{ name: 'Brand', required: true }, { name: 'Strain', required: true }]);
  assert.deepEqual(validateProductAttributes(fields, { brand: 'Brand A', strain: 'Blue Dream' }),
    { Brand: 'Brand A', Strain: 'Blue Dream' });
  assert.throws(() => validateProductAttributes(fields, { Brand: 'Brand A' }), /Strain/);
  assert.throws(() => validateProductAttributes(fields, { Brand: 'A', brand: 'B', Strain: 'Blue Dream' }), /more than once/);
  assert.throws(() => validateProductAttributes(fields, { Brand: 'Brand\nA', Strain: 'Blue Dream' }), /control characters/);
  assert.throws(() => parseCategoryFields('Brand, brand'), /unique category fields/);
  assert.throws(() => parseCategoryFields('__proto__'), /reserved/);
  assert.throws(() => parseCategoryFields('Brand, Product|Size'), /cannot contain/);
  assert.throws(() => parseCategoryFields('Brand=Name'), /cannot contain/);
  assert.deepEqual(validateProductAttributes([], {}), {});
  const optional = parseCategoryFields('Brand, Flavor?');
  assert.deepEqual(validateProductAttributes(optional, { Brand: 'Brand A' }), { Brand: 'Brand A' });
});

test('product pricing applies the strongest matching quantity tier without stacking discounts', () => {
  const pricing = validatePricing({
    unitPrices: { g: '10', eighth: '30', oz: '180' },
    quantityDiscounts: [
      { unit: 'oz', minQuantity: 2, percent: 10 },
      { unit: 'oz', minQuantity: 4, percent: 20 },
    ],
  });
  assert.equal(quotePrice(pricing, 'oz', 1).total, '180.00');
  const quote = quotePrice(pricing, 'oz', 4);
  assert.equal(quote.discountPercent, 20);
  assert.equal(quote.total, '576.00');
  assert.equal(quote.discountCents, 14400);
  assert.throws(() => validatePricing({ unitPrices: { oz: '-5' } }), /non-negative USD/);
  assert.throws(() => validatePricing({ quantityDiscounts: [{ unit: 'g', minQuantity: 2, percent: 10 }] }), /package unit/);
});

test('projected revenue shows alternative package sell-through scenarios, not an additive total', () => {
  const product = {
    weight: 112_000_000_000,
    pricing: { unitPrices: { g: '10', eighth: '30', oz: '180', qp: '600' }, quantityDiscounts: [] },
  };
  const rows = projectedRevenueByUnit(product);
  assert.deepEqual(rows.map((r) => [r.unit, r.capacity]), [['g', 112], ['eighth', 32], ['oz', 4], ['qp', 1]]);
  assert.deepEqual(rows.map((r) => r.revenue), ['1120.00', '960.00', '720.00', '600.00']);
});

test('category and product metadata replay without changing inventory accounting or historical identity', () => {
  const rows = [
    row('categoryCreate', { categoryId: 'flower', name: 'Flower', fields: parseCategoryFields('Brand, Strain') }, 1),
    row('product', { productId: 'blue-dream-id', name: 'Blue Dream', categoryId: 'flower',
      attributes: { Brand: 'Brand A', Strain: 'Blue Dream' } }, 2),
    row('openingStock', { product: 'Blue Dream', quantity: '112', unit: 'g', amount: '100.00' }, 3),
    row('productPricing', { product: 'Blue Dream', pricing: {
      unitPrices: { g: '10', eighth: '30', oz: '180' },
      quantityDiscounts: [{ unit: 'oz', minQuantity: 2, percent: 10 }],
    } }, 4),
    row('categoryRename', { categoryId: 'flower', name: 'Flower & Botanicals' }, 5),
    row('categoryArchive', { categoryId: 'flower' }, 6),
    row('productArchive', { product: 'Blue Dream' }, 7),
  ];
  const state = replay(rows, date);
  assert.equal(state.categories[0].id, 'flower');
  assert.equal(state.categories[0].name, 'Flower & Botanicals');
  assert.equal(state.categories[0].archived, true);
  assert.equal(state.products[0].categoryId, 'flower');
  assert.equal(state.products[0].id, 'blue-dream-id');
  assert.deepEqual(state.products[0].attributes, { Brand: 'Brand A', Strain: 'Blue Dream' });
  assert.equal(state.products[0].active, false);
  assert.equal(state.products[0].weight, 112_000_000_000);
  assert.equal(state.summary.inventory, 10000);
});

test('new products cannot be assigned to archived categories; legacy uncategorized products still replay', () => {
  const rows = [
    row('product', { name: 'Legacy Product' }, 1),
    row('categoryCreate', { categoryId: 'archived', name: 'Archived', fields: [] }, 2),
    row('categoryArchive', { categoryId: 'archived' }, 3),
  ];
  assert.equal(replay(rows, date).products[0].categoryId, null);
  assert.throws(() => replay([...rows, row('product', { name: 'Invalid', categoryId: 'archived', attributes: {} }, 4)], date),
    /Restore this category/);
});

test('archived products retain stock but reject additional stock entries', () => {
  const rows = [
    row('categoryCreate', { categoryId: 'flower', name: 'Flower', fields: [] }, 1),
    row('product', { name: 'Blue Dream', categoryId: 'flower', attributes: {} }, 2),
    row('openingStock', { product: 'Blue Dream', quantity: '28', unit: 'g', amount: '50.00' }, 3),
    row('productArchive', { product: 'Blue Dream' }, 4),
  ];
  const state = replay(rows, date);
  assert.equal(state.products[0].weight, 28_000_000_000);
  assert.throws(() => replay([...rows, row('openingStock', {
    product: 'Blue Dream', quantity: '1', unit: 'g', amount: '1.00',
  }, 5)], date), /Restore this product/);
});

test('category field changes cannot invalidate products already assigned to the category', () => {
  const base = [
    row('categoryCreate', { categoryId: 'flower', name: 'Flower', fields: parseCategoryFields('Brand, Strain') }, 1),
    row('product', { productId: 'blue-id', name: 'Blue Dream', categoryId: 'flower',
      attributes: { Brand: 'Brand A', Strain: 'Blue Dream' } }, 2),
  ];
  const optionalAddition = row('categoryFields', {
    categoryId: 'flower', fields: parseCategoryFields('Brand, Strain, Cultivar?'),
  }, 3);
  assert.equal(replay([...base, optionalAddition], date).categories[0].fields.length, 3);
  assert.throws(() => replay([...base, row('categoryFields', {
    categoryId: 'flower', fields: parseCategoryFields('Brand, Cultivar?'),
  }, 3)], date), /Unknown product field: Strain/);
  assert.throws(() => replay([...base, row('categoryFields', {
    categoryId: 'flower', fields: parseCategoryFields('Brand, Strain, Cultivar'),
  }, 3)], date), /Cultivar/);
});

test('new categorized products cannot collide by case or normalized whitespace', () => {
  const rows = [
    row('categoryCreate', { categoryId: 'flower', name: 'Flower', fields: [] }, 1),
    row('product', { productId: 'blue-id', name: 'Blue Dream', categoryId: 'flower', attributes: {} }, 2),
  ];
  assert.throws(() => replay([...rows, row('product', {
    productId: 'other-id', name: ' blue   dream ', categoryId: 'flower', attributes: {},
  }, 3)], date), /normalized name already exists/);
});

test('automatic quotes reject totals outside the accounting engine money range', () => {
  const pricing = validatePricing({ unitPrices: { oz: '9999999.99' }, quantityDiscounts: [] });
  assert.throws(() => quotePrice(pricing, 'oz', 101), /supported transaction amount/);
  assert.equal(quotePrice(pricing, 'oz', 100).total, '999999999.00');
});

test('automatic sale snapshots are replay-verified against the product price in effect', () => {
  const base = [
    row('account', { name: 'Cash', domain: 'business', amount: '1000.00' }, 1),
    row('categoryCreate', { categoryId: 'flower', name: 'Flower', fields: [] }, 2),
    row('product', { productId: 'blue-id', name: 'Blue Dream', categoryId: 'flower', attributes: {} }, 3),
    row('openingStock', { product: 'Blue Dream', quantity: '56', unit: 'g', amount: '100.00' }, 4),
    row('productPricing', { product: 'Blue Dream', pricing: {
      unitPrices: { oz: '180.00' }, quantityDiscounts: [{ unit: 'oz', minQuantity: 2, percent: 10 }],
    } }, 5),
  ];
  const pricingSnapshot = {
    unit: 'oz', quantity: 2, unitPrice: '180.00', discountCents: 3600,
    discountPercent: 10, totalCents: 32400,
  };
  const sale = row('sale', {
    product: 'Blue Dream', quantity: '56', unit: 'g', amount: '324.00', received: '324.00',
    method: 'pickup', account: 'Cash', pricingSnapshot,
  }, 6);
  assert.equal(replay([...base, sale], date).products[0].revenue, 32400);
  const tampered = row('sale', {
    ...sale.event, amount: '300.00', received: '300.00',
    pricingSnapshot: { ...pricingSnapshot, totalCents: 30000 },
  }, 6);
  assert.throws(() => replay([...base, tampered], date), /snapshot does not match/);
});

test('projected revenue dynamically applies configured package discounts', () => {
  const product = {
    weight: 112_000_000_000,
    pricing: { unitPrices: { oz: '180.00' }, quantityDiscounts: [{ unit: 'oz', minQuantity: 2, percent: 10 }] },
  };
  assert.deepEqual(projectedRevenueByUnit(product).map((row) => [row.capacity, row.revenue]), [[4, '648.00']]);
  product.pricing = { unitPrices: { oz: '200.00' }, quantityDiscounts: [] };
  assert.deepEqual(projectedRevenueByUnit(product).map((row) => [row.capacity, row.revenue]), [[4, '800.00']]);
});

test('package projections remain valid at the accounting engine safe-integer inventory ceiling', () => {
  const rows = projectedRevenueByUnit({
    weight: Number.MAX_SAFE_INTEGER,
    pricing: { unitPrices: { g: '0.00' }, quantityDiscounts: [] },
  });
  assert.equal(rows[0].capacity, 9_007_199);
});

test('aggregate revenue projections are not constrained by a single-sale ceiling', () => {
  const projection = projectedRevenueByUnit({
    weight: 999_999_000_000_000,
    pricing: { unitPrices: { g: '9999999.99' }, quantityDiscounts: [] },
  });
  assert.equal(projection[0].capacity, 999999);
  assert.ok(projection[0].revenueCents > 99_999_999_999);
  assert.equal(projection[0].revenue, '9999989990000.01');
});

test('legacy product classification cannot create a normalized duplicate identity', () => {
  const rows = [
    row('product', { name: 'Blue Dream' }, 1),
    row('product', { name: 'blue dream' }, 2),
    row('categoryCreate', { categoryId: 'flower', name: 'Flower', fields: [] }, 3),
  ];
  assert.throws(() => replay([...rows, row('productUpdate', {
    product: 'blue dream', categoryId: 'flower', attributes: {},
  }, 4)], date), /normalized name already exists/);
});

test('inventory and sale history preserve the product classification that existed at transaction time', () => {
  const original = {
    productId: 'blue-id', name: 'Blue Dream', categoryId: 'flower', categoryName: 'Flower',
    attributes: { Brand: 'Brand A', Strain: 'Blue Dream' },
  };
  const current = {
    ...original, categoryName: 'Flower & Botanicals',
    attributes: { Brand: 'Brand B', Strain: 'Blue Dream' },
  };
  const rows = [
    row('account', { name: 'Cash', domain: 'business', amount: '1000.00' }, 1),
    row('categoryCreate', { categoryId: 'flower', name: 'Flower', fields: parseCategoryFields('Brand, Strain') }, 2),
    row('product', { productId: 'blue-id', name: 'Blue Dream', categoryId: 'flower',
      attributes: original.attributes }, 3),
    row('openingStock', { product: 'Blue Dream', productId: 'blue-id', productSnapshot: original,
      quantity: '10', unit: 'g', enteredQuantity: '10', enteredUnit: 'g', amount: '100.00' }, 4),
    row('categoryRename', { categoryId: 'flower', name: 'Flower & Botanicals' }, 5),
    row('productUpdate', { product: 'Blue Dream', categoryId: 'flower', attributes: current.attributes }, 6),
    row('purchase', { product: 'Blue Dream', productId: 'blue-id', productSnapshot: current,
      quantity: '2', unit: 'g', enteredQuantity: '2', enteredUnit: 'g', amount: '20.00',
      paid: '20.00', account: 'Cash', supplier: 'Supplier' }, 7),
    row('sale', { product: 'Blue Dream', productId: 'blue-id', productSnapshot: current,
      quantity: '2', unit: 'g', enteredQuantity: '2', enteredUnit: 'g',
      amount: '40.00', received: '40.00', method: 'pickup', account: 'Cash' }, 8),
  ];
  const state = replay(rows, date);
  assert.equal(state.batches[0].productSnapshot.categoryName, 'Flower');
  assert.equal(state.batches[0].productSnapshot.attributes.Brand, 'Brand A');
  assert.equal(state.batches[1].productSnapshot.categoryName, 'Flower & Botanicals');
  assert.equal(state.batches[1].productSnapshot.attributes.Brand, 'Brand B');
  assert.equal(state.sales[0].productId, 'blue-id');
  assert.equal(state.sales[0].productSnapshot.attributes.Brand, 'Brand B');
  assert.deepEqual(state.sales.map((sale) => sale.seq), [8]);
});

test('archiving a category blocks new assignments but does not freeze existing active products', () => {
  const rows = [
    row('account', { name: 'Cash', domain: 'business', amount: '100.00' }, 1),
    row('categoryCreate', { categoryId: 'flower', name: 'Flower', fields: [] }, 2),
    row('product', { productId: 'catalog-3', name: 'Blue Dream', categoryId: 'flower', attributes: {} }, 3),
    row('openingStock', { product: 'Blue Dream', productId: 'catalog-3',
      productSnapshot: { productId: 'catalog-3', name: 'Blue Dream', categoryId: 'flower', categoryName: 'Flower', attributes: {} },
      quantity: '28', unit: 'g', amount: '50.00' }, 4),
    row('categoryArchive', { categoryId: 'flower' }, 5),
    row('purchase', { product: 'Blue Dream', productId: 'catalog-3',
      productSnapshot: { productId: 'catalog-3', name: 'Blue Dream', categoryId: 'flower', categoryName: 'Flower', attributes: {} },
      quantity: '7', unit: 'g', amount: '20.00', paid: '20.00', account: 'Cash' }, 6),
  ];
  assert.equal(replay(rows, date).products[0].weight, 35_000_000_000);
});

test('countable inventory is a distinct whole-number dimension',()=>{assert.equal(quantityInNanograms('3','unit'),'3000000000');assert.throws(()=>quantityInNanograms('1.5','unit'),/whole units/);});

test('FIFO lot depletion tracks remaining lot age without replacing weighted-average COGS',()=>{
 const state=replay([row('account',{name:'Cash',domain:'business',amount:'1000'},1),row('product',{name:'Lot Product'},2),row('openingStock',{product:'Lot Product',quantity:'5',unit:'g',amount:'5'},3),row('purchase',{product:'Lot Product',quantity:'5',unit:'g',amount:'10',paid:'10',account:'Cash',supplier:'Supplier A'},4),row('sale',{product:'Lot Product',quantity:'6',unit:'g',amount:'20',received:'20',method:'pickup',account:'Cash',settled:true},5)],'2026-12-17');
 assert.equal(state.batches[0].remainingQuantity,'0');assert.equal(state.batches[1].remainingQuantity,'4000000000');
});

test('countable inventory stays in item units through ledger sales',()=>{const state=replay([row('account',{name:'Cash',domain:'business',amount:'1000'},1),row('product',{name:'Jar'},2),row('productUnit',{product:'Jar',inventoryUnit:'unit'},3),row('openingStock',{product:'Jar',quantity:'3',unit:'unit',amount:'30'},4),row('sale',{product:'Jar',quantity:'1',unit:'unit',amount:'20',received:'20',method:'pickup',account:'Cash',settled:true},5)],date);assert.equal(state.products[0].inventoryUnit,'unit');assert.equal(state.products[0].weight,2000000000);});

test('count quantities accept PostgreSQL scale-zero formatting but reject real fractions', () => {
  assert.equal(quantityInNanograms('2.000000000','unit'),'2000000000');
  assert.throws(()=>quantityInNanograms('2.000000001','unit'),/whole units/);
});
