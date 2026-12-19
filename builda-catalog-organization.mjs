// Presentation only. Base category/product identity remains authoritative.
const kinds = new Set(['catalog', 'category', 'tier', 'collection', 'product']);
const parentKinds = {
  tier: ['category'],
  collection: ['category', 'tier'],
  product: ['category', 'tier', 'collection'],
};
const textLimits = { name: 100, description: 1000, emoji: 32, descriptor: 160, status: 80, separator: 32 };
const idValid = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(value);
const fields = new Set(['id', 'kind', 'parentId', 'visible', 'position', ...Object.keys(textLimits)]);

// Mirror the renderer's insertion order for equally ranked items, including
// legacy items that have no explicit position. Hidden items retain their place.
export function catalogDisplayRecords({categories=[],products=[],catalogOrganization=[]}) {
  const configured=new Map(catalogOrganization.filter(x=>!x.deleted).map(x=>[x.id,x]));
  const root=configured.get('catalog')??{id:'catalog',kind:'catalog',parentId:null};
  return [
    {...root,baseName:'Catalog'},
    ...categories.filter(x=>!x.archived).map(x=>({id:x.id,kind:'category',parentId:null,baseName:x.name,...configured.get(x.id)})),
    ...[...configured.values()].filter(x=>x.kind==='tier'||x.kind==='collection'),
    ...products.filter(x=>x.active!==false&&!x.archived).map(x=>({id:x.id,kind:'product',parentId:x.categoryId??null,baseName:x.name,...configured.get(x.id)})),
  ];
}
export const compareCatalogPosition=(a,b)=>(a.position??Infinity)-(b.position??Infinity);
export function catalogSiblings(all,item) {
  if(!item||item.kind==='catalog'||(item.kind==='product'&&item.parentId===null))return [];
  return all.filter(x=>x.kind!=='catalog'&&x.parentId===item.parentId&&
    (item.parentId!==null||x.kind==='category')).sort(compareCatalogPosition);
}
function applyReorder(books,{targetId,neighborId,direction},check) {
  check(idValid(targetId)&&idValid(neighborId)&&(direction==='up'||direction==='down'),'Invalid catalog reorder.');
  const entries=books.catalogOrganization;
  const all=catalogDisplayRecords({categories:[...books.categories.values()],products:[...books.products.values()],
    catalogOrganization:[...entries.values()]});
  const siblings=catalogSiblings(all,all.find(x=>x.id===targetId));
  const index=siblings.findIndex(x=>x.id===targetId), adjacent=index+(direction==='up'?-1:1);
  check(index>=0&&siblings[adjacent]?.id===neighborId,'The display order changed. Choose a move again.');
  [siblings[index],siblings[adjacent]]=[siblings[adjacent],siblings[index]];
  // All ranks for this parent change together in one ledger write. This also
  // handles tied, sparse and unset legacy ranks without a floating-point rank.
  siblings.forEach(({id,kind,parentId},position)=>entries.set(id,{id,kind,parentId,...entries.get(id),position}));
}

// The reducer passes its own assert function to avoid a dependency cycle.
export function applyCatalogOrganization(books, event, check) {
  const { action, record } = event;
  if(action==='reorder')return applyReorder(books,event,check);
  check(action === 'upsert' || action === 'delete', 'Choose a supported catalog organization action.');
  check(record && typeof record === 'object' && !Array.isArray(record) &&
    idValid(record.id) && kinds.has(record.kind) &&
    (record.parentId === null || idValid(record.parentId)) &&
    Object.keys(record).every(key => fields.has(key)), 'Invalid catalog organization record.');
  const { id, kind, parentId } = record, entries = books.catalogOrganization;
  const existing = entries.get(id);
  const category = books.categories.get(id);
  const productIdExists = () => [...books.products.values()].some(product => product.id === id);
  check(!existing || existing.kind === kind, 'A catalog organization ID cannot change kind.');
  check(kind === 'catalog' ? id === 'catalog' : id !== 'catalog', 'The catalog root has a fixed ID.');
  if (kind === 'category') check(category, 'Choose an existing catalog category.');
  if (kind === 'product') check(productIdExists(), 'Choose an existing catalog product.');
  if (kind === 'tier' || kind === 'collection')
    check(!category && !productIdExists(), 'This catalog organization ID is already used by a base record.');

  if (action === 'delete') {
    check(kind === 'tier' || kind === 'collection', 'Hide this base record instead of deleting it.');
    check(existing && !existing.deleted && existing.parentId === parentId, 'Choose a current organization group.');
    check(![...entries.values()].some(child => !child.deleted && child.parentId === id),
      'Move all records out of this group before deleting it.');
    entries.set(id, { ...existing, deleted: true });
    return;
  }
  if (kind === 'catalog' || kind === 'category') {
    check(parentId === null, 'Catalog and category records belong at the root.');
  } else {
    const parent = entries.get(parentId);
    const parentKind = parent ? (!parent.deleted ? parent.kind : null)
      : books.categories.has(parentId) ? 'category' : null;
    check(parentKinds[kind].includes(parentKind), 'Choose an existing parent of the correct kind.');
  }
  const next = { id, kind, parentId };
  for (const [key, maximum] of Object.entries(textLimits)) {
    if (!Object.hasOwn(record, key)) continue;
    check(typeof record[key] === 'string' && record[key].length <= maximum &&
      !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(record[key]), 'Invalid catalog ' + key + '.');
    next[key] = record[key].trim();
  }
  if (kind === 'tier' || kind === 'collection') check(next.name, 'Enter a name for this organization group.');
  if (Object.hasOwn(record, 'visible')) {
    check(typeof record.visible === 'boolean', 'Catalog visibility must be true or false.');
    next.visible = record.visible;
  }
  if (Object.hasOwn(record, 'position')) {
    check(Number.isSafeInteger(record.position) && record.position >= 0, 'Invalid catalog position.');
    next.position = record.position;
  }
  entries.set(id, next);
}
