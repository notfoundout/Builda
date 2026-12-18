// Builda product catalog primitives. The ledger stores all stock in nanograms;
// retail package sizes are normalized to grams before they reach accounting.
export const RETAIL_UNITS = Object.freeze({
  g: 1_000_000_000,
  eighth: 3_500_000_000,
  quarter: 7_000_000_000,
  half: 14_000_000_000,
  oz: 28_000_000_000,
  qp: 112_000_000_000,
  hp: 224_000_000_000,
  p: 448_000_000_000,
  unit: 1_000_000_000,
});
export const RETAIL_UNIT_LABELS = Object.freeze({
  g: 'gram', eighth: 'eighth-ounce', quarter: 'quarter-ounce', half: 'half-ounce',
  oz: 'ounce', qp: 'quarter pound', hp: 'half pound', p: 'pound', unit: 'countable unit',
});
const normalized = (value) => String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US');
const decimal = (value, maxPlaces = 9) => {
  const raw = String(value ?? '').trim();
  if (!new RegExp('^\\d{1,9}(?:\\.\\d{1,' + maxPlaces + '})?$').test(raw)) throw new Error('Enter a positive decimal quantity.');
  const [whole, fraction = ''] = raw.split('.');
  return { numerator: BigInt(whole + fraction), denominator: 10n ** BigInt(fraction.length) };
};
export function quantityInNanograms(quantity, unit) {
  const unitKey = String(unit ?? '').toLowerCase();
  if (!Object.hasOwn(RETAIL_UNITS, unitKey)) throw new Error('Choose g, eighth, quarter, half, oz, qp, hp, p or unit.');
  const { numerator, denominator } = decimal(quantity);
  if (unitKey === 'unit' && numerator % denominator !== 0n) throw new Error('Countable inventory quantities must be whole units.');
  const factorNanograms = RETAIL_UNITS[unitKey];
  const exactNanograms = numerator * BigInt(factorNanograms);
  if (exactNanograms % denominator !== 0n) throw new Error('That quantity cannot be represented exactly in the inventory unit.');
  const nanograms = exactNanograms / denominator;
  if (nanograms <= 0n || nanograms > 999_999_000_000_000n) throw new Error('Quantity is outside the supported range.');
  return nanograms.toString();
}
export function inventoryUnitsAvailable(nanograms, inventoryUnit = 'g') {
  const available = BigInt(nanograms);
  return Object.entries(RETAIL_UNITS).filter(([unit]) => inventoryUnit === 'unit' ? unit === 'unit' : unit !== 'unit')
    .map(([unit, size]) => ({ unit, quantity: Number(available / BigInt(size)) }))
    .filter((item) => item.quantity > 0);
}
export function gramsStringFromNanograms(nanograms) {
  const value = BigInt(nanograms);
  const whole = value / 1_000_000_000n;
  const fraction = (value % 1_000_000_000n).toString().padStart(9, '0').replace(/0+$/, '');
  return fraction ? whole + '.' + fraction : whole.toString();
}
export function parseCategoryFields(input) {
  const values = Array.isArray(input) ? input : String(input ?? '').split(',');
  const fields = values.map((value) => {
    const rawName = typeof value === 'string' ? value.trim() : String(value?.name ?? '');
    const optionalField = typeof value === 'string' && rawName.endsWith('?');
    const field = typeof value === 'string' ? { name: optionalField ? rawName.slice(0, -1) : rawName, required: !optionalField } : value;
    const name = String(field?.name ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ');
    if (!name || name.length > 40) throw new Error('Category fields must have names between 1 and 40 characters.');
    if (/[|,=\r\n\u0000-\u001F\u007F]/.test(name)) throw new Error('Category field names cannot contain command separators or control characters.');
    if (['__proto__', 'prototype', 'constructor'].includes(normalized(name)))
      throw new Error('That field name is reserved and cannot be used.');
    return { name, required: field.required !== false };
  });
  const keys = fields.map((field) => normalized(field.name));
  if (fields.length > 12 || new Set(keys).size !== keys.length) throw new Error('Use up to 12 unique category fields.');
  return fields;
}
export function validateProductAttributes(fields, attributes = {}) {
  if (!attributes || typeof attributes !== 'object' || Array.isArray(attributes)) throw new Error('Product attributes must be an object.');
  const allowed = new Map((fields ?? []).map((field) => [normalized(field.name), field]));
  const result = {};
  const seen = new Set();
  for (const [key, value] of Object.entries(attributes)) {
    const normalizedKey = normalized(key);
    const field = allowed.get(normalizedKey);
    if (!field) throw new Error('Unknown product field: ' + key + '. Configure it on the category first.');
    if (seen.has(normalizedKey)) throw new Error('Product field was supplied more than once: ' + field.name + '.');
    seen.add(normalizedKey);
    const text = String(value ?? '').trim();
    if (/[\u0000-\u001F\u007F]/.test(text)) throw new Error('Product field values cannot contain control characters or line breaks.');
    if (text.length > 120) throw new Error('Product field values must be 120 characters or fewer.');
    if (text) result[field.name] = text;
  }
  for (const field of fields ?? []) {
    if (field.required && !result[field.name]) throw new Error('Missing required product field: ' + field.name + '.');
  }
  return result;
}
const formatCents = (value) => Math.floor(value / 100) + '.' + String(value % 100).padStart(2, '0');
const cents = (value) => {
  const raw = String(value ?? '').trim();
  if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(raw)) throw new Error('Prices must be non-negative USD amounts with at most two decimal places.');
  const [whole, fraction = ''] = raw.split('.');
  return Number(whole) * 100 + Number((fraction + '00').slice(0, 2));
};
export function validatePricing(pricing = {}) {
  const unitPrices = {};
  for (const [unit, value] of Object.entries(pricing.unitPrices ?? {})) {
    if (!Object.hasOwn(RETAIL_UNITS, unit)) throw new Error('Unsupported selling unit: ' + unit);
    unitPrices[unit] = formatCents(cents(value));
  }
  const quantityDiscounts = (pricing.quantityDiscounts ?? []).map((rule) => {
    if (!Object.hasOwn(RETAIL_UNITS, rule.unit) || rule.unit === 'g') throw new Error('Quantity discounts must use a package unit.');
    const minQuantity = Number(rule.minQuantity);
    const percent = Number(rule.percent);
    if (!Number.isFinite(minQuantity) || minQuantity < 2 || minQuantity > 10000 ||
        !Number.isFinite(percent) || percent <= 0 || percent >= 100) {
      throw new Error('Discounts need a minimum quantity of at least 2 and a percentage between 0 and 100.');
    }
    return { unit: rule.unit, minQuantity, percent: Number(percent.toFixed(4)) };
  });
  const keys = quantityDiscounts.map((rule) => rule.unit + ':' + rule.minQuantity);
  if (new Set(keys).size !== keys.length) throw new Error('Duplicate quantity discount threshold.');
  return { unitPrices, quantityDiscounts };
}
export function quotePrice(pricing, unit, quantity) {
  const config = validatePricing(pricing);
  if (!Object.hasOwn(RETAIL_UNITS, unit)) throw new Error('Unsupported selling unit.');
  const { numerator, denominator } = decimal(quantity);
  if (numerator <= 0n || numerator > 9007199n * denominator) throw new Error('Enter a valid sale quantity.');
  const count = Number(numerator) / Number(denominator);
  const unitPrice = config.unitPrices[unit];
  if (unitPrice == null) throw new Error('No price is configured for ' + unit + '.');
  const grossCentsBig = (BigInt(cents(unitPrice)) * numerator * 2n + denominator) / (2n * denominator);
  if (grossCentsBig > 99_999_999_999n) throw new Error('Quoted sale exceeds Builda’s supported transaction amount.');
  const applicable = config.quantityDiscounts
    .filter((rule) => rule.unit === unit && count >= rule.minQuantity)
    .sort((a, b) => b.percent - a.percent)[0];
  const discountRate = BigInt(Math.round((applicable?.percent ?? 0) * 10000));
  const discountCentsBig = (grossCentsBig * discountRate + 500000n) / 1000000n;
  const totalCentsBig = grossCentsBig - discountCentsBig;
  const grossCents = Number(grossCentsBig);
  const discountCents = Number(discountCentsBig);
  const totalCents = Number(totalCentsBig);
  return {
    unit, quantity: count, unitPrice, grossCents,
    discountCents, totalCents,
    discountPercent: applicable?.percent ?? 0,
    total: formatCents(totalCents),
  };
}
export function projectedRevenueByUnit(product) {
  const rows = [];
  const availableNanograms = BigInt(product.weight ?? 0);
  const config = validatePricing(product.pricing ?? {});
  for (const [unit, unitPrice] of Object.entries(config.unitPrices)) {
    const capacityBig = availableNanograms / BigInt(RETAIL_UNITS[unit]);
    if (capacityBig < 1n) continue;
    // A projection is aggregate sell-through across many potential orders, not one
    // transaction. Do not apply quotePrice's per-transaction ceiling to this total.
    const grossCents = BigInt(cents(unitPrice)) * capacityBig;
    const applicable = config.quantityDiscounts
      .filter((rule) => rule.unit === unit && Number(capacityBig) >= rule.minQuantity)
      .sort((a, b) => b.percent - a.percent)[0];
    const discountRate = BigInt(Math.round((applicable?.percent ?? 0) * 10000));
    const discountCents = (grossCents * discountRate + 500000n) / 1000000n;
    const totalCents = grossCents - discountCents;
    if (totalCents > BigInt(Number.MAX_SAFE_INTEGER))
      throw new Error('Projected revenue exceeds the supported display range.');
    const revenueCents = Number(totalCents);
    rows.push({ unit, capacity: Number(capacityBig), revenueCents, revenue: formatCents(revenueCents) });
  }
  return rows;
}
