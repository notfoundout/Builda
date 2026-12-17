const safe = (value) => String(value ?? '').replace(/[<>&]/g, '');
const dollars = (cents) => '$' + (Number(cents) / 100).toFixed(2);
const units = ['g', 'eighth', 'quarter', 'half', 'oz', 'qp', 'hp', 'p'];
const unitLabels = {
  g: '1 g', eighth: '⅛ oz', quarter: '¼ oz', half: '½ oz',
  oz: '1 oz', qp: '¼ lb (4 oz)', hp: '½ lb (8 oz)', p: '1 lb (16 oz)',
};

export function catalogHome(catalog, inventory) {
  const categories = catalog.categories.map((category) => {
    const count = catalog.products.filter((product) =>
      product.categoryId === category.id && !product.archived).length;
    return { text: safe(category.name).slice(0, 54) + ' (' + count + ')', callback_data: 'catalog:category:' + category.id };
  });
  const registered = new Set(catalog.products.map((product) => product.name));
  const unassigned = inventory.filter((product) => !registered.has(product.name));
  const archived = catalog.products.filter((product) => product.archived).length;
  const keyboard = [];
  for (let i = 0; i < categories.length; i += 2) keyboard.push(categories.slice(i, i + 2));
  if (unassigned.length) keyboard.push([{ text: 'Needs category (' + unassigned.length + ')', callback_data: 'catalog:uncategorized' }]);
  if (archived) keyboard.push([{ text: 'Archived products (' + archived + ')', callback_data: 'catalog:archived' }]);
  keyboard.push([{ text: 'Add category', callback_data: 'catalog:help:category' }, { text: 'Add product', callback_data: 'catalog:help:product' }]);
  keyboard.push([{ text: 'Main menu', callback_data: 'menu' }]);
  const text = [
    'PRODUCT CATALOG',
    categories.length ? 'Choose a category to browse its products.' : 'No categories yet. Create a category before adding products.',
    unassigned.length ? unassigned.length + ' existing inventory product(s) still need a category.' : '',
    'Prices are configurable per measurement unit. Catalog prices are reference prices; recorded sales still pass through the existing ledger engine.',
  ].filter(Boolean).join('\n\n');
  return { text, keyboard: { inline_keyboard: keyboard } };
}

export function categoryScreen(category, catalog, inventory) {
  const products = catalog.products.filter((product) => product.categoryId === category.id && !product.archived);
  const stock = new Map(inventory.map((product) => [product.name, product]));
  const keyboard = [];
  for (let i = 0; i < products.length; i += 2) {
    keyboard.push(products.slice(i, i + 2).map((product) => ({
      text: safe(product.name).slice(0, 64),
      callback_data: 'catalog:product:' + product.id,
    })));
  }
  keyboard.push([{ text: 'Back to catalog', callback_data: 'catalog' }]);
  const lines = products.map((product) => {
    const p = stock.get(product.name);
    const price = product.prices.length
      ? product.prices.map((tier) => unitLabels[tier.unit] + ' ' + dollars(tier.priceCents)).join(' · ')
      : 'No prices configured';
    return '• ' + safe(product.name) + ' — ' + (p ? (p.weight / 1e9).toFixed(3) + ' g in stock' : 'no inventory record') + '\n  ' + price;
  });
  return {
    text: 'CATEGORY: ' + safe(category.name) + '\n\n' + (lines.length ? lines.join('\n') : 'No active products in this category.'),
    keyboard: { inline_keyboard: keyboard },
  };
}

export function productScreen(product, inventory) {
  const stock = inventory.find((item) => item.name === product.name);
  const tiers = [...product.prices].sort((a, b) => units.indexOf(a.unit) - units.indexOf(b.unit));
  const priceText = tiers.length
    ? tiers.map((tier) => unitLabels[tier.unit] + ' — ' + dollars(tier.priceCents)).join('\n')
    : 'No retail prices configured.';
  const back = product.categoryId
    ? [{ text: 'Back to category', callback_data: 'catalog:category:' + product.categoryId }]
    : [{ text: 'Back to catalog', callback_data: 'catalog' }];
  return {
    text: [
      safe(product.name),
      'Category: ' + safe(product.categoryName),
      'Status: ' + (product.archived ? 'Archived' : 'Active'),
      'Inventory: ' + (stock ? (stock.weight / 1e9).toFixed(3) + ' g' : 'No inventory record'),
      'Carrying cost: ' + (stock ? dollars(stock.cost) : 'Not available'),
      '',
      'CONFIGURED PRICES',
      priceText,
      '',
      'Set or update a price with:',
      '/price Product name | unit | amount',
      'Units: g, eighth, quarter, half, oz, qp, hp, p.',
    ].join('\n'),
    keyboard: { inline_keyboard: [
      [{ text: 'Edit prices', callback_data: 'catalog:prices:' + product.id },
       { text: product.archived ? 'Restore product' : 'Archive product', callback_data: 'catalog:archive:' + product.id }],
      back,
      [{ text: 'Catalog home', callback_data: 'catalog' }],
    ] },
  };
}

export function priceScreen(product) {
  return {
    text: 'PRICES: ' + safe(product.name) + '\n\n' +
      (product.prices.length
        ? product.prices.map((tier) => unitLabels[tier.unit] + ' — ' + dollars(tier.priceCents)).join('\n')
        : 'No prices configured yet.') +
      '\n\nSet a price using one command per unit:\n' +
      '/price ' + product.name + ' | g | 10.00\n' +
      '/price ' + product.name + ' | eighth | 25.00\n\n' +
      'Each update replaces only that product/unit price. Other tiers remain unchanged.',
    keyboard: { inline_keyboard: [
      [{ text: 'Back to product', callback_data: 'catalog:product:' + product.id }],
      [{ text: 'Catalog home', callback_data: 'catalog' }],
    ] },
  };
}

export function archivedScreen(catalog) {
  const products = catalog.products.filter((product) => product.archived);
  const keyboard = [];
  for (let i = 0; i < products.length; i += 2) {
    keyboard.push(products.slice(i, i + 2).map((product) => ({
      text: safe(product.name).slice(0, 64),
      callback_data: 'catalog:product:' + product.id,
    })));
  }
  keyboard.push([{ text: 'Back to catalog', callback_data: 'catalog' }]);
  return {
    text: 'ARCHIVED PRODUCTS\n\n' + (products.length
      ? products.map((product) => '• ' + safe(product.name) + ' — ' + safe(product.categoryName)).join('\n')
      : 'No archived products.'),
    keyboard: { inline_keyboard: keyboard },
  };
}

export function uncategorizedScreen(products) {
  const keyboard = [];
  for (let i = 0; i < products.length; i += 2) {
    keyboard.push(products.slice(i, i + 2).map((product) => ({
      text: safe(product.name).slice(0, 64),
      callback_data: 'catalog:legacy:' + i,
    })));
  }
  keyboard.push([{ text: 'Back to catalog', callback_data: 'catalog' }]);
  return {
    text: 'PRODUCTS NEEDING A CATEGORY\n\n' +
      (products.length
        ? products.map((product) => '• ' + safe(product.name)).join('\n') +
          '\n\nAssign one with /categorize Product name | Category name.'
        : 'All inventory products are categorized.'),
    keyboard: { inline_keyboard: keyboard },
  };
}

export function catalogHelp(kind) {
  if (kind === 'category') {
    return {
      text: 'ADD A CATEGORY\n\nSend /category Category name\n\nCategories are flat, customizable, and remain available when products are archived.',
      keyboard: { inline_keyboard: [[{ text: 'Back to catalog', callback_data: 'catalog' }]] },
    };
  }
  return {
    text: 'ADD A PRODUCT\n\n1. Create a category with /category Category name.\n2. Add the inventory product with /product Product name | Category name.\n3. Configure prices with /price Product name | unit | amount.\n\nA product must have a category before it can enter the catalog.',
    keyboard: { inline_keyboard: [[{ text: 'Back to catalog', callback_data: 'catalog' }]] },
  };
}
