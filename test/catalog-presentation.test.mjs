import test from 'node:test';
import assert from 'node:assert/strict';
import {catalogTree,catalogVisibleProducts,renderCatalog} from '../src/catalog-presentation.mjs';
const state={categories:[{id:'a',name:'Hardware'},{id:'b',name:'Archived',archived:true}],products:[
  {id:'p',categoryId:'a',name:'Bolt'},{id:'q',categoryId:'a',name:'Washer',published:false},{id:'r',categoryId:'b',name:'Old item'}]};
test('renders legacy grouping and supported private inspection',()=>{
  assert.deepEqual(renderCatalog(catalogTree(state)),['Hardware\n  Bolt']);
  assert.match(renderCatalog(catalogTree(state,[],{publicOnly:false}))[0],/Washer/);
});
test('uses hierarchy, metadata, display positions and visibility',()=>{
  const organization=[{kind:'catalog',id:'home',name:'Supplies'},{kind:'category',id:'a',parentId:'home'},
    {kind:'tier',id:'top',parentId:'a',name:'Regular',description:'Standard parts'},
    {kind:'collection',id:'empty',parentId:'a',name:'Omit'},{kind:'product',id:'p',parentId:'top',emoji:'🔩',descriptor:'Steel'}];
  assert.equal(renderCatalog(catalogTree(state,organization,{sellableIds:new Set(['p'])}))[0],
    'Supplies\n  Hardware\n    Regular\n    Standard parts\n      🔩 Bolt Steel');
  organization[2].visible=false;
  assert.deepEqual(renderCatalog(catalogTree(state,organization)),[]);
});
test('prunes disconnected or cyclic groups and removed records without reparenting',()=>{
  const organization=[{kind:'tier',id:'x',parentId:'y'},{kind:'collection',id:'y',parentId:'x'},
    {kind:'product',id:'p',parentId:'x'}];
  assert.deepEqual(catalogTree(state,organization),[]);
});
test('bounds pages without clipping long text or splitting emoji',()=>{
  const title='🔩'.repeat(200)+'END';
  const pages=renderCatalog([{name:title,children:[]}],{limit:15});
  assert(pages.every(p=>p.length<=15&&p.isWellFormed()));
  assert.equal(pages.join(''),title);
});

test('root visibility applies to legacy categories and separators are never trailing',()=>{
  const root={kind:'catalog',id:'root',name:'Supplies'};
  assert.deepEqual(renderCatalog(catalogTree(state,[root,{kind:'category',id:'a',separator:'---'}])),['Supplies\n  Hardware\n    Bolt']);
  assert.deepEqual(catalogTree(state,[{...root,visible:false}]),[]);
});
test('organization cannot override a missing or archived base category',()=>{
  const altered={...state,products:[...state.products,{id:'missing',name:'No category'}]};
  const org=[{kind:'catalog',id:'home',name:'Public'},{kind:'product',id:'r',parentId:'home'},
    {kind:'product',id:'missing',parentId:'home'}];
  assert.deepEqual([...catalogVisibleProducts(altered,org)],['p']);
});
