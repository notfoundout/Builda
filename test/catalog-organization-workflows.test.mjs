import test from 'node:test';
import assert from 'node:assert/strict';
import {catalogOrganizationWorkflows as workflows} from '../src/catalog-organization-workflows.mjs';

const byId=id=>workflows.find(x=>x.id===id);
const fixture=()=>{
  const writes=[];
  const state={categories:[{id:'cups',name:'Cups'}],products:[{id:'mug',name:'Blue mug',categoryId:'cups'}],catalogOrganization:[
    {id:'shelf',kind:'tier',parentId:'cups',name:'Shelf',emoji:'⭐'},
    {id:'boxed',kind:'collection',parentId:'shelf',name:'Boxed'},
  ]};
  const ctx={ownerId:'owner',requestKey:'request',today:'2026-12-19',store:{
    async state(){return {state,version:7};},
    async append(...args){writes.push(args);}
  }};
  return {ctx,writes,state};
};

test('display hierarchy choices and deletion exclude incompatible and nonempty groups',async()=>{
  const {ctx}=fixture();
  const parents=async(id)=>(await byId(id).fields[1].options(ctx,{})).map(x=>x.value);
  assert.deepEqual(await parents('cat-org-tier'),['cups']);
  assert.deepEqual(await parents('cat-org-collection'),['cups','shelf']);
  assert.deepEqual((await byId('cat-org-delete').fields[0].options(ctx,{})).map(x=>x.value),['boxed']);
  assert.deepEqual((await byId('cat-org-move').fields[1].options(ctx,{target:'mug'})).map(x=>x.value),['cups','shelf','boxed']);
});
test('metadata retains sibling attributes and passes revision and request identity',async()=>{
  const {ctx,writes}=fixture(), edit=byId('cat-org-edit');
  assert.match(await edit.preview(ctx,{target:'shelf',property:'descriptor'}),/Shelf/);
  assert.equal(writes.length,0);
  await edit.submit(ctx,{target:'shelf',property:'descriptor',mode:'set',text:'Gift-ready'});
  assert.deepEqual(writes[0],['owner',{kind:'catalogOrganization',date:'2026-12-19',action:'upsert',
    record:{id:'shelf',kind:'tier',parentId:'cups',name:'Shelf',emoji:'⭐',descriptor:'Gift-ready'}},
    {requestKey:'request',expectedRevision:7}]);
  await edit.submit(ctx,{target:'shelf',property:'emoji',mode:'clear'});
  assert.equal(Object.hasOwn(writes[1][1].record,'emoji'),false);
  await byId('cat-org-delete').submit(ctx,{target:'boxed'});
  assert.deepEqual(writes[2][1].record,{id:'boxed',kind:'collection',parentId:'shelf'});
});

test('reorder offers only reachable directions and rejects a stale selected neighbour',async()=>{
  const {ctx,writes,state}=fixture(), form=byId('cat-org-reorder');
  assert.deepEqual((await form.fields[0].options(ctx,{})).map(x=>x.value),['shelf','mug']);
  assert.deepEqual(await form.fields[1].options(ctx,{target:'mug'}),[
    {label:'Move up · before Tier: Shelf',value:'up:shelf'}]);
  const values={target:'mug',step:'up:shelf'};
  assert.match(await form.preview(ctx,values),/Blue mug before Tier: Shelf/);
  assert.equal(writes.length,0);
  await form.submit(ctx,values);
  assert.deepEqual(writes[0],['owner',{kind:'catalogOrganization',date:'2026-12-19',action:'reorder',
    targetId:'mug',neighborId:'shelf',direction:'up'},{requestKey:'request',expectedRevision:7}]);
  state.catalogOrganization[0].deleted=true;
  await assert.rejects(form.submit(ctx,values),/order changed/);
  assert.equal(writes.length,1);
});
