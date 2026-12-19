import test from 'node:test';
import assert from 'node:assert/strict';
import {createGuidedWorkflows} from '../src/guided-workflows.mjs';
import {handleUpdate} from '../src/app.mjs';
import {createPool, PostgresStore} from '../src/store/postgres.mjs';
import {readOwnerForm} from '../src/owner-form-store.mjs';

function session(run,owner='71'){
  let image, posts=0, seq=0;
  const actor={id:owner}, chat={id:owner,type:'private'}, id=74;
  const api={
    async answerCallback(){},
    async sendMessage(who,text,keyboard){assert.equal(who,owner);posts++; image={text,keyboard};return {message_id:id};},
    async editMessage(who,mid,text,keyboard){assert.equal(who,owner);assert.equal(mid,id);image={text,keyboard};},
  };
  const render=(text,keyboard)=>{image={text,keyboard};};
  const dispatch=update=>run({update_id:++seq,...update},{api,render});
  const callback=(data,who=owner,where=chat)=>dispatch({callback_query:{id:'c'+seq,data,from:{id:who},message:{chat:where,message_id:id}}});
  const txt=text=>dispatch({message:{chat,from:actor,text,message_id:1000+seq}});
  const click=async q=>{
    const b=image?.keyboard?.inline_keyboard?.flat()?.find(b=>q instanceof RegExp?q.test(b.text):b.text===q);
    assert.ok(b,'Missing '+q+' in '+image?.text);await callback(b.callback_data);
  };
  const document=()=>dispatch({message:{chat,from:actor,document:{file_id:'synthetic-backup',file_size:500}}});
  return {callback,txt,document,click,api,get image(){return image;},get posts(){return posts;}};
}
function fakeForms(){
  const rows=new Map();let serial=0;
  const wrap=data=>({token:'00000000-0000-0000-0000-'+String(++serial).padStart(12,'0'),data:structuredClone(data)});
  return {
    async read(k){return structuredClone(rows.get(k)??null);},
    async start(k,data){if(!rows.has(k))rows.set(k,wrap(data));return this.read(k);},
    async update(k,token,data){if(rows.get(k)?.token!==token)return null;if(data===null)return rows.delete(k);rows.set(k,wrap(data));return this.read(k);},
    async drafts(){return [...rows.keys()].filter(k=>k.startsWith('guided:')).map(k=>k.slice(7));},
  };
}

test('independent forms survive restart; unarmed text and stale buttons cannot post',async()=>{
  const d=fakeForms(), writes=new Map();let handler;
  const definitions=[
    {id:'create-item',title:'Create item',section:'products',fields:[{key:'name',label:'Item name',kind:'text'},{key:'cost',label:'Cost',kind:'money'}],async submit(ctx,v){writes.set(ctx.requestKey,v);return 'Item saved.';}},
    {id:'open-item',title:'Open item',section:'setup',fields:[{key:'qty',label:'Quantity',kind:'integer'}],async submit(ctx,v){writes.set(ctx.requestKey,v);return 'Opened.';}},
  ];
  const start=()=>createGuidedWorkflows(definitions,{formsFor:()=>d,clock:()=>Date.parse('2026-12-10T17:00Z')});
  handler=start();const s=session((u,c)=>handler(u,{...c,ownerId:'71',store:{}}));
  await s.callback('gw:o:create-item');
  assert.equal(await s.txt('Unrelated conversation'),false);
  await s.click('Type Item name');
  await s.txt('Synthetic product');
  await s.click('Save draft');
  await s.callback('gw:o:open-item');
  await s.click('2');await s.click('Use amount');await s.click('Save draft');
  handler=start();await s.callback('gw:drafts');
  assert.equal(s.image.keyboard.inline_keyboard.flat().filter(x=>x.callback_data.startsWith('gw:u:')).length,2);
  await s.click(/^Create item/);
  for(const v of ['1','2','.','5','0'])await s.click(v);
  await s.click('Use amount');
  assert.equal(writes.size,0);
  const confirm=s.image.keyboard.inline_keyboard.flat().find(x=>x.text==='Confirm').callback_data;
  await Promise.all([s.callback(confirm),s.callback(confirm)]);
  assert.equal(writes.size,1);
  assert.deepEqual([...writes.values()][0],{name:'Synthetic product',cost:'12.50'});
  assert.equal(await s.callback('gw:o:open-item','72',{id:'72',type:'private'}),false);
});

test('first-time catalog setup uses mobile controls and returns to the waiting product form', {skip:!process.env.TEST_DATABASE_URL}, async t=>{
  let time='2026-11-18T23:00:00Z';
  t.mock.method(Date,'now',()=>Date.parse(time));
  const pool=await createPool(process.env.TEST_DATABASE_URL), store=new PostgresStore(pool,'e'.repeat(64)), owner='guided-catalog-'+crypto.randomUUID();
  const s=session((u,{api})=>handleUpdate(u,{api,store,orders:{},ownerId:owner}),owner);
  try{
    await store.migrate();
    await s.callback('owner:open');
    assert.deepEqual(s.image.keyboard.inline_keyboard.flat().map(b=>b.text),
      ['Record activity','Orders','Check business','Manage','Saved drafts']);
    await s.click('Record activity');
    const recordScreen=s.image;
    await s.txt('Unrelated chat text');
    assert.equal(s.image,recordScreen);
    assert.deepEqual(s.image.keyboard.inline_keyboard.flat().map(b=>b.text),
      ['Record settled sale','Record purchase','Record expense','Transfer cash','Other entries','Home']);
    await s.click('Home');
    await s.click('Manage');await s.click('Products');
    assert.ok(s.image.keyboard.inline_keyboard.flat().some(b=>b.text==='Create category'));
    await s.click('Create product');
    assert.match(s.image.text,/Send product name here/);
    await s.txt('not|a name');
    assert.match(s.image.text,/one value/);
    time='2026-11-18T23:03:00Z';
    await s.txt('This arrived after the prompt expired');
    assert.match(s.image.text,/prompt timed out/);
    let cleaned=0;
    s.api.deleteMessage=async(who,mid)=>{
      assert.equal(who,owner);assert.ok(mid>=1000);
      const draft=await readOwnerForm(store,owner,'guided:product-create');
      if(draft?.data.values.name==='Synthetic item')cleaned++;
    };
    await s.txt('Synthetic item');
    assert.equal(cleaned,1,'Typed data is durably saved before its Telegram message is deleted');
    delete s.api.deleteMessage;
    assert.match(s.image.text,/No eligible records/);
    await s.click('Create category');await s.txt('Synthetic category');
    assert.equal((await store.state(owner)).state.categories.length,0);
    const realQuery=pool.query.bind(pool);
    let interrupted=false;
    const mock=t.mock.method(pool,'query',(sql,params,...rest)=>{
      if(!interrupted&&typeof sql==='string'&&sql.startsWith('DELETE FROM builda_owner_forms')&&params?.[1]?.startsWith('guided:category-create~')){
        interrupted=true;
        throw Error('Synthetic interruption after the category was committed');
      }
      return realQuery(sql,params,...rest);
    });
    await s.click('Confirm');
    assert.equal(interrupted,true);
    assert.equal((await store.state(owner)).state.categories.length,1);
    assert.match(s.image.text,/Retry the same confirmation/);
    mock.mock.restore();
    await s.click('Retry same confirmation');
    assert.equal((await store.state(owner)).state.categories.length,1);
    assert.match(s.image.text,/Synthetic category saved and selected/);
    await s.click('By item');
    await s.txt('Synthetic description');
    assert.equal((await store.state(owner)).state.products.length,0);
    await s.click('Confirm');
    const item=(await store.state(owner)).state.products.find(x=>x.name==='Synthetic item');
    assert.equal(item.inventoryUnit,'unit');assert.equal(item.published,false);
    assert.equal(item.description,'Synthetic description');
    assert.match(s.image.text,/not listed in the shop/);
    await s.click('Set price');
    assert.match(s.image.text,/Selling unit/);
    assert.equal((await store.state(owner)).state.products[0].pricing.unitPrices.unit,undefined);
    await s.click('Home');await s.click('Manage');await s.click('Products');await s.click('Create category');
    await s.txt('Another synthetic category');await s.click('Confirm');
    assert.match(s.image.text,/Category saved: Another synthetic category/);
    assert.equal((await store.state(owner)).state.categories.length,2);
    async function type(label,value){await s.click('Type '+label);await s.txt(value);}
    async function number(value){for(const digit of value)await s.click(digit);await s.click('Use amount');}
    await s.click('Home');await s.click('Manage');await s.click('Inventory');await s.click('Record opening stock');
    await s.click('Synthetic item');await s.click('countable unit');await number('3');await number('15');await s.click('Skip');await s.click('Confirm');
    await s.click('Home');await s.click('Manage');await s.click('Customers');await s.click('Create customer');
    await type('Name','Synthetic customer');await s.click('Skip');await s.click('Skip');await s.click('Confirm');
    await s.click('Customers');await s.click('Edit customer contact or note');await s.click('Synthetic customer');await s.click('Update note');await type('New value','Synthetic note');await s.click('Confirm');
    await s.click('Home');await s.click('Record activity');await s.click('Record settled sale');
    await s.click('Synthetic item');await s.click('countable unit');await number('1');await number('25');await s.click('Synthetic customer');await s.click('Skip');await s.click('Received $25.00');await s.click('pickup');
    assert.match(s.image.text,/No eligible records/);
    await s.click('Open cash account');await type('Account name','Synthetic checking');
    await s.click('business');await number('0');await s.click('Confirm');
    assert.match(s.image.text,/Continue your previous form/);await s.click(/Synthetic checking/);
    await s.click('Skip');await s.click('Confirm');
    const result=(await store.state(owner)).state;
    assert.equal(result.summary.businessCash,2500);
    assert.equal(result.products[0].weight,2_000_000_000);
    assert.equal(result.customers[0].note,'Synthetic note');
    assert.equal(result.customers[0].sales,1);
    const revision=(await store.state(owner)).version;
    await s.click('Home');await s.click('Check business');await s.click('Financial summary');
    assert.match(s.image.text,/Recorded business cash: \$25.00/);
    assert.match(s.image.text,/Available after protections: Not established/);
    await s.click('Cash protections');
    assert.match(s.image.text,/Cash protections/);
    await s.click('Back');await s.click('Balances');
    assert.match(s.image.text,/Personal cash: Not established/);
    assert.equal((await store.state(owner)).version,revision);

    await s.click('Home');await s.click('Manage');await s.click('Inventory');await s.click('Reconcile physical stock');await s.click('Synthetic item');
    await number('1');await type('Reason for the adjustment','Synthetic physical count');
    await s.click('Confirm');
    assert.equal((await store.state(owner)).state.products[0].weight,1_000_000_000);
    time='2026-12-18T23:00:00Z';
    await s.click('Home');await s.click('Manage');await s.click('Finances');await s.click('Monthly close');await s.click(/Synthetic checking/);
    for(const digit of '2500')await s.click(digit);
    await s.click('Type reference');await s.txt('Synthetic November statement');await s.click('Verify matching balance');
    await s.click('Review month close');await s.click('Confirm monthly close');
    assert.equal((await store.monthStatus(owner,'2026-11')).closed,true);
    const backup=await store.backup(owner);
    assert.equal(backup.revision,(await store.state(owner)).version);
    assert.ok(backup.manifest);
    assert.equal(s.posts,1);
    const recoveryName='guided_recovery_'+crypto.randomUUID().replaceAll('-','');
    await pool.query('CREATE DATABASE '+recoveryName);
    const recoveryUrl=new URL(process.env.TEST_DATABASE_URL);recoveryUrl.pathname='/'+recoveryName;
    const recoveryPool=await createPool(recoveryUrl.toString()), recovered=new PostgresStore(recoveryPool,'e'.repeat(64));
    try {
      await recovered.migrate();
      const recovery=session((u,{api})=>handleUpdate(u,{api,store:recovered,orders:{},ownerId:owner}),owner);
      recovery.api.downloadFile=async()=>JSON.stringify(backup);
      await recovery.document();
      assert.match(recovery.image.text,/Nothing has changed/);
      assert.equal((await recovered.state(owner)).version,0);
      await recovery.click('Confirm restore');
      assert.match(recovery.image.text,/Restore complete/);
      assert.equal((await recovered.state(owner)).version,backup.revision);
      assert.equal((await recovered.state(owner)).state.summary.businessCash,2500);
      assert.equal((await recovered.monthStatus(owner,'2026-11')).closed,true);
    }finally{
      await recoveryPool.end();await pool.query('DROP DATABASE '+recoveryName);
    }
  }finally{
    for(const table of ['builda_owner_forms','builda_owner_dashboard','builda_ledger_heads'])await pool.query('DELETE FROM '+table+' WHERE owner_id=$1',[owner]);
    await pool.end();
  }
});

test('two drafts of the same form stay independent and navigate by their opaque tokens',async()=>{
  const db=fakeForms(), writes=[];
  const h=createGuidedWorkflows([{id:'same-form',title:'Same form',section:'products',
    fields:[{key:'name',label:'Name',kind:'text'}],async submit(c,v){writes.push([c.requestKey,v.name]);return 'Saved.';}}],
    {formsFor:()=>db,clock:()=>Date.parse('2026-12-10T17:00Z')});
  const s=session((u,c)=>h(u,{...c,ownerId:'71',store:{}}));
  await s.callback('gw:o:same-form');await s.click('Type Name');await s.txt('First');
  await s.click('More options');await s.click('Start another');await s.click('Type Name');await s.txt('Second');
  await s.click('Save draft');await s.click('Saved drafts');
  assert.equal(s.image.keyboard.inline_keyboard.flat().filter(b=>b.callback_data.startsWith('gw:u:')).length,2);
  await s.click(/First/);await s.click('Confirm');
  await s.callback('gw:drafts');await s.click(/Second/);await s.click('Confirm');
  assert.deepEqual(writes.map(x=>x[1]),['First','Second']);
  assert.notEqual(writes[0][0],writes[1][0]);
});

test('a stale preview leaves an editable draft and cannot be confirmed',async()=>{
  const db=fakeForms();let writes=0, available=true;
  const h=createGuidedWorkflows([{id:'preview-form',title:'Review item',section:'products',
    fields:[{key:'item',label:'Item',kind:'choice',options:['Sample']}],
    preview(){if(!available)throw new Error('The backing snapshot changed.');return 'Valid preview';},
    async submit(){writes++;return 'Saved.';}}],
    {formsFor:()=>db,clock:()=>Date.parse('2026-12-10T17:00Z')});
  const s=session((u,c)=>h(u,{...c,ownerId:'71',store:{}}));
  await s.callback('gw:o:preview-form');await s.click('Sample');
  const confirm=s.image.keyboard.inline_keyboard.flat().find(x=>x.text==='Confirm').callback_data;
  available=false;await s.callback(confirm);
  assert.equal(writes,0);
  assert.ok(!s.image.keyboard.inline_keyboard.flat().some(x=>x.text==='Confirm'));
  await s.click('Edit');
  assert.match(s.image.text,/Item/);
});


test('creating a prerequisite never takes over an independent draft of that form',async()=>{
  const db=fakeForms(),writes=[];
  let available=false;
  const h=createGuidedWorkflows([
    {id:'create-thing',title:'Create thing',section:'products',fields:[{key:'name',label:'Name',kind:'text'}],
      async submit(_ctx,v){writes.push(v.name);available=true;return 'Saved.';}},
    {id:'select-thing',title:'Select thing',section:'record',fields:[
      {key:'thing',label:'Thing',kind:'choice',options:()=>available?['Separate prerequisite']:[],create:'create-thing'}],async submit(){assert.fail('Parent form should not post');}},
  ],{formsFor:()=>db,clock:()=>Date.parse('2026-12-10T17:00Z')});
  const s=session((u,c)=>h(u,{...c,ownerId:'71',store:{}}));
  await s.callback('gw:o:create-thing');await s.click('Type Name');await s.txt('Independent draft');
  await s.click('Save draft');await s.callback('gw:o:select-thing');
  await s.click('Create thing');await s.click('Type Name');await s.txt('Separate prerequisite');
  await s.click('Confirm');
  assert.match(s.image.text,/Continue your previous form/);
  assert.ok(s.image.keyboard.inline_keyboard.flat().some(b=>b.text==='Separate prerequisite'));
  await s.callback('gw:drafts');await s.click(/Independent draft/);
  assert.match(s.image.text,/Name: Independent draft/);
  assert.deepEqual(writes,['Separate prerequisite']);
});


test('secondary controls stay out of the way; date and search retain safe draft semantics',async()=>{
  const db=fakeForms(),writes=[];
  const h=createGuidedWorkflows([{id:'record-item',title:'Record item',section:'record',fields:[
    {key:'item',label:'Item',kind:'choice',options:['Pear','Apple','Orange']},
    {key:'on',label:'Date',kind:'date'},
  ],async submit(_ctx,v){writes.push(v);return 'Saved.';}}],{formsFor:()=>db,clock:()=>Date.parse('2026-12-10T17:00Z')});
  const s=session((u,c)=>h(u,{...c,ownerId:'71',store:{}}));
  const labels=()=>s.image.keyboard.inline_keyboard.flat().map(b=>b.text);
  await s.callback('gw:o:record-item');
  assert.deepEqual(labels(),['Pear','Apple','Orange','Save draft','More options','Home']);
  await s.click('More options');await s.click('Sort A–Z');
  assert.deepEqual(labels().slice(0,3),['Apple','Orange','Pear']);
  await s.click('Search');await s.txt('pea');
  assert.ok(labels().includes('Clear search'));
  await s.click('Pear');
  assert.ok(!labels().includes('10'));
  assert.ok(!labels().includes('Search'));
  await s.click('Choose date');
  assert.ok(labels().includes('10'));
  await s.click('10');
  assert.equal(writes.length,0);
  await s.click('Confirm');
  assert.deepEqual(writes,[{item:'Pear',on:'2026-12-10'}]);
});
