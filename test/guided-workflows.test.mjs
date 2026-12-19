import test from 'node:test';
import assert from 'node:assert/strict';
import {createGuidedWorkflows} from '../src/guided-workflows.mjs';
import {handleUpdate} from '../src/app.mjs';
import {createPool, PostgresStore} from '../src/store/postgres.mjs';
import {readOwnerForm} from '../src/owner-form-store.mjs';
import {operationsWorkflows} from '../src/operations-workflows.mjs';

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
    assert.ok(s.image.keyboard.inline_keyboard.flat().some(b=>b.text==='Add category'));
    await s.click('Add product');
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
    await s.click('Add category');await s.txt('Synthetic category');
    assert.equal((await store.state(owner)).state.categories.length,0);
    const realQuery=pool.query.bind(pool);
    let interrupted=false;
    const mock=t.mock.method(pool,'query',(sql,params,...rest)=>{
      if(!interrupted&&typeof sql==='string'&&sql.startsWith('UPDATE builda_owner_forms')&&params?.[1]==='guided:product-create'){
        interrupted=true;
        throw Error('Synthetic parent update failure after the category was committed');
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
    assert.match(s.image.text,/Review before confirming/);
    assert.doesNotMatch(s.image.text,/Description/);
    assert.equal((await store.state(owner)).state.products.length,0);
    await s.click('Confirm');
    const item=(await store.state(owner)).state.products.find(x=>x.name==='Synthetic item');
    assert.equal(item.inventoryUnit,'unit');assert.equal(item.published,false);
    assert.equal(item.description,'');
    assert.match(s.image.text,/not listed in the shop/);
    await s.click('Set price');
    assert.match(s.image.text,/Selling unit/);
    assert.equal((await store.state(owner)).state.products[0].pricing.unitPrices.unit,undefined);
    await s.click('Home');await s.click('Manage');await s.click('Products');await s.click('Browse products');
    await s.click('Synthetic item');await s.click('Edit description');
    await s.txt('Synthetic description');await s.click('Confirm');
    assert.equal((await store.state(owner)).state.products.find(x=>x.id===item.id).description,'Synthetic description');
    await s.click('Home');await s.click('Manage');await s.click('Products');await s.click('Browse products');
    await s.click('Synthetic item');await s.click('Archive product');
    assert.match(s.image.text,/Stock, orders and sales history stay intact/);
    assert.equal((await store.state(owner)).state.products.find(x=>x.id===item.id).active,true);
    await s.click('Archive product');
    assert.equal((await store.state(owner)).state.products.find(x=>x.id===item.id).active,false);
    await s.callback('gw:n:product-archive:'+item.id);
    assert.match(s.image.text,/no longer available for this action/);
    assert.ok(!s.image.keyboard.inline_keyboard.flat().some(b=>b.text==='Archive product'));
    await s.click('Home');await s.click('Manage');await s.click('Products');await s.click('Browse products');
    await s.click('Archived · Synthetic item');await s.click('Restore product');await s.click('Restore product');
    assert.equal((await store.state(owner)).state.products.find(x=>x.id===item.id).active,true);
    await s.click('Home');await s.click('Manage');await s.click('Products');await s.click('Browse categories');
    await s.click('Synthetic category');await s.click('Add product to category');
    await s.txt('ZZ Contextual product');assert.match(s.image.text,/How do you count stock/);
    await s.click('By item');assert.match(s.image.text,/Category: Synthetic category/);
    await s.click('Cancel draft');
    assert.equal((await store.state(owner)).state.products.length,1);
    await s.click('Home');await s.click('Manage');await s.click('Products');await s.click('Browse categories');
    await s.click('Synthetic category');await s.click('Archive category');
    assert.match(s.image.text,/1 active product/);
    await s.click('Archive category');
    assert.equal((await store.state(owner)).state.categories[0].archived,true);
    assert.equal((await store.state(owner)).state.products.find(x=>x.id===item.id).active,true);
    await s.click('Home');await s.click('Manage');await s.click('Products');await s.click('Browse categories');
    await s.click('Archived · Synthetic category');await s.click('Restore category');await s.click('Restore category');
    assert.equal((await store.state(owner)).state.categories[0].archived,false);
    await s.click('Home');await s.click('Manage');await s.click('Products');await s.click('Add category');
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

test('confirmation retry recovers from a receipt write failure without posting twice',async()=>{
  const db=fakeForms(), writes=new Set();
  const start=db.start.bind(db);
  let fail=true;
  db.start=async(k,...args)=>{
    if(k==='guided-receipt'&&fail){fail=false;throw Error('one failed receipt write');}
    return start(k,...args);
  };
  const h=createGuidedWorkflows([{id:'record-retry',title:'Record entry',section:'record',fields:[],
    async submit(ctx){assert.ok(!writes.has(ctx.requestKey));writes.add(ctx.requestKey);return 'Recorded.';},
  }],{formsFor:()=>db});
  const store={findRecordedRequest:(_owner,key)=>writes.has(key)};
  const s=session((u,c)=>h(u,{...c,ownerId:'71',store}));
  await s.callback('gw:o:record-retry');
  await s.click('Confirm');
  assert.equal(writes.size,1);
  await s.click('Retry same confirmation');
  assert.match(s.image.text,/Already recorded/);
  assert.equal(writes.size,1);
  assert.deepEqual(await db.drafts(),[]);
});

test('direct text focus must exist before the prompt; failed focus has a retry button',async()=>{
  const db=fakeForms(), start=db.start.bind(db);
  let fail=true;
  db.start=async(k,...args)=>k==='guided-focus'&&fail?null:start(k,...args);
  const h=createGuidedWorkflows([{id:'new-label',title:'New label',section:'products',
    fields:[{key:'name',label:'Name',kind:'text',directText:true}],async submit(){assert.fail('Unexpected post');},
  }],{formsFor:()=>db});
  const s=session((u,c)=>h(u,{...c,ownerId:'71',store:{},async render(text,keyboard){
    if(text.includes('Send name here'))assert.ok(await db.read('guided-focus'));
    return c.render(text,keyboard);
  }}));
  await s.callback('gw:o:new-label');
  assert.match(s.image.text,/Input is not ready/);
  assert.equal(await s.txt('Not armed'),false);
  fail=false;
  await s.callback('gw:o:new-label');await s.txt('Valid name');
  assert.match(s.image.text,/Name: Valid name/);
});


test('empty restore forms never offer to create an active record',async()=>{
  const {catalogWorkflows}=await import('../src/catalog-workflows.mjs');
  const db=fakeForms(), h=createGuidedWorkflows(catalogWorkflows,{formsFor:()=>db});
  const store={async state(){return {state:{categories:[],products:[]}};}};
  const s=session((u,c)=>h(u,{...c,ownerId:'71',store}));
  for(const kind of ['category','product']){
    await s.callback('gw:o:'+kind+'-restore');
    await s.click('More options');
    assert.match(s.image.text,/No eligible records/);
    assert.ok(!s.image.keyboard.inline_keyboard.flat().some(b=>b.text==='Create '+kind));
  }
});

test('Find a customer pages and searches in one read-only lookup, not new drafts',async()=>{
  const db=fakeForms();
  const frames=Array.from({length:10},(_,i)=>({id:'cust-'+(i+1),name:'Customer '+(i+1),sales:0,revenue:0,outstanding:0}));
  let customers=frames;
  const store={async state(){return {state:{customers}};},async append(){assert.fail('The directory cannot write to the ledger.');}};
  const handler=createGuidedWorkflows(operationsWorkflows,{formsFor:()=>db});
  const s=session((u,c)=>handler(u,{...c,ownerId:'71',store}));
  const buttons=()=>s.image.keyboard.inline_keyboard.flat().map(b=>b.text);
  await s.callback('gw:s:customers');
  await s.click('Find a customer');
  assert.ok(buttons().includes('Customer 7')); assert.ok(!buttons().includes('Customer 8'));
  assert.ok(!buttons().some(x=>/draft|Start another|More options/i.test(x)));
  await s.click('Next customers');
  await s.click('Customer 8');
  assert.match(s.image.text,/^Customer 8\nPurchases: 0/);
  await s.click('Back to results');
  assert.ok(buttons().includes('Customer 8')); assert.ok(buttons().includes('Previous customers'));
  await s.click('Search by name');
  await s.txt('Customer 10');
  assert.ok(buttons().includes('Customer 10')); assert.ok(!buttons().includes('Customer 8'));
  await s.click('Clear search');
  assert.ok(buttons().includes('Next customers'));
  await s.callback('gw:n:customer-summary'); // legacy Start another callback is harmless
  assert.deepEqual(await db.drafts(),['customer-summary']);
  await s.callback('gw:drafts');
  assert.match(s.image.text,/No drafts yet/);
  customers=[];
  await s.callback('gw:o:customer-summary');
  assert.ok(!buttons().includes('Create customer'));
  assert.ok(!buttons().includes('Start another'));
});

test('read-only reports can search and show results but never advertise or act on old draft actions',async()=>{
  const db=fakeForms();let readings=0;
  const h=createGuidedWorkflows([
    {id:'add-record',title:'Create record',section:'customers',fields:[],async submit(){assert.fail('Read-only report offered a write');}},
    {id:'report-test',title:'Test report',section:'customers',readOnly:true,resultLabel:'Run report',
      fields:[{key:'item',label:'Item',kind:'choice',options:['Alpha','Beta'],create:'add-record',showCreate:true}],
      async submit(_ctx,v){if(!readings++)throw Error('Report temporarily unavailable');return 'Result '+v.item;}},
  ],{formsFor:()=>db});
  const s=session((u,c)=>h(u,{...c,ownerId:'71',store:{findRecordedRequest(){assert.fail('Report checked the ledger for posting');}}}));
  const labels=()=>s.image.keyboard.inline_keyboard.flat().map(b=>b.text);
  await s.callback('gw:o:report-test');
  await s.click('More options');
  assert.ok(!labels().some(x=>/draft|another|Create record/i.test(x)));
  await s.click('Search');await s.txt('bet');await s.click('Beta');
  const show=s.image.keyboard.inline_keyboard.flat().find(b=>b.text==='Run report').callback_data;
  await s.callback(show.replace(/show$/,'yes'));assert.equal(readings,0);
  await s.click('Run report');
  assert.match(s.image.text,/This result is unavailable/);
  assert.doesNotMatch(s.image.text,/ledger|confirmation/);
  await s.click('Run report');assert.match(s.image.text,/Result Beta/);
  await s.click('Back to selection');assert.ok(labels().includes('Edit'));
  await s.callback('gw:drafts');assert.match(s.image.text,/No drafts yet/);
});
