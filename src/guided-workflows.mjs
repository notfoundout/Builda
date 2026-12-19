import { ownerSectionScreen } from './owner-navigation.mjs';
import { dayAt, BuildaError } from '../builda-engine.mjs';
import { executeText } from './commands.mjs';
import { beginOwnerForm, changeOwnerForm, readOwnerForm } from './owner-form-store.mjs';

const prefix='guided:';
const focusKey='guided-focus';
const receiptKey='guided-receipt';
const keyOk=/^[a-z][a-z0-9-]{0,24}$/;
const slotName=x=>String(x??'').split('~')[0];
const slotOf=d=>d.slot??d.id;
const storageFor=d=>prefix+slotOf(d);
const idOk=/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const home={text:'Home',callback_data:'menu'};
const btn=(text,data)=>({text:String(text).slice(0,61),callback_data:data});
const grouped=(rows,n)=>Array.from({length:Math.ceil(rows.length/n)},(_,i)=>rows.slice(i*n,i*n+n));
const clean=x=>String(x??'').replace(/[\u0000-\u001F\u007F]/g,' ').trim();
const chapters={'catalog-org':'Catalog layout',setup:'Set up Builda',record:'Record activity',products:'Products',inventory:'Inventory',customers:'Customers',finances:'Finances',insights:'Business insights',settings:'Settings'};
const readOnly=new Set(['finance-summary','finance-insights','finance-replenish','finance-reward-review','finance-loyalty','finance-credit-history','product-quote','inventory-summary','customer-summary']);
const isReadOnly=w=>Boolean(w.readOnly||readOnly.has(w.id));
const ack=(api,id)=>{Promise.resolve().then(()=>api.answerCallback(id)).catch(()=>{});};
function monthMove(month,delta){const d=new Date(month+'-01T12:00:00.000Z');d.setUTCMonth(d.getUTCMonth()+delta);return d.toISOString().slice(0,7);}
const daysIn=month=>new Date(Date.parse(monthMove(month,1)+'-01T12:00:00.000Z')-86400000).getUTCDate();
const day=(m,n)=>m+'-'+String(n).padStart(2,'0');
function labelFor(field,choices,value){
  if(value===null)return 'Skipped';
  const match=choices?.find(x=>JSON.stringify(x.value)===JSON.stringify(value));
  if(match)return match.label;
  if(field.kind==='choice')return 'Selected';
  return field.kind==='money'?'$'+value:field.kind==='percent'?value+'%':String(value);
}
function normalizeOptions(value){
  return (Array.isArray(value)?value:[]).map(x=>typeof x==='string'?{label:x,value:x}:x)
    .filter(x=>x&&typeof x.label==='string'&&Object.hasOwn(x,'value'));
}
async function resolveFields(w,v,ctx){
  return (typeof w.fields==='function'?await w.fields(v,ctx):w.fields??[]).filter(f=>!f.when||f.when(v));
}
async function choicesFor(f,ctx,v){return normalizeOptions(typeof f.options==='function'?await f.options(ctx,v):f.options);}
async function validateField(f,value,ctx,values){
  if(value===null)return f.optional?null:'This field is required.';
  if(f.kind==='text'&&(typeof value!=='string'||!value||value.includes('|')||value.length>(f.maxLength??240)))return 'Enter a short value for '+f.label+'.';
  if(f.kind==='choice'&&!(await choicesFor(f,ctx,values)).some(x=>JSON.stringify(x.value)===JSON.stringify(value)))return 'That choice changed. Select it again.';
  const precision=f.precision??(f.kind==='money'||f.kind==='percent'?2:f.kind==='integer'?0:9);
  if(['money','decimal','integer','percent'].includes(f.kind)){
    const re=new RegExp('^'+(f.signed?'-?':'')+'\\d{1,9}'+(precision>0?'(?:\\.\\d{1,'+precision+'})?':'')+'$');
    if(!re.test(value))return 'Enter a valid '+f.label.toLowerCase()+'.';
    if(f.min!==undefined&&Number(value)<Number(f.min))return 'Enter at least '+f.min+'.';
    if(f.max!==undefined&&Number(value)>Number(f.max))return 'Enter at most '+f.max+'.';
    if(f.kind==='percent'&&Number(value)>100)return 'Enter a percentage from 0 to 100.';
  }
  if(f.validate){
    const v=await f.validate(value,ctx,values);
    if(typeof v==='string')return v;
    if(v===false)return 'Review '+f.label.toLowerCase()+'.';
  }
  return null;
}

function persistence(store,owner){
  return {
    read:k=>readOwnerForm(store,owner,k),
    start:(k,data)=>beginOwnerForm(store,owner,k,data),
    update:(k,t,data)=>changeOwnerForm(store,owner,k,t,data),
    async byToken(token){
      const r=await store.pool.query("SELECT workflow FROM builda_owner_forms WHERE owner_id=$1 AND token=$2 AND workflow LIKE 'guided:%'",[String(owner),token]);
      const key=r.rows[0]?.workflow;
      if(!key)return null;
      const state=await readOwnerForm(store,owner,key);
      return state?.token===token?state:null;
    },
    async drafts(){
      const r=await store.pool.query("SELECT workflow FROM builda_owner_forms WHERE owner_id=$1 AND workflow LIKE 'guided:%' ORDER BY workflow",[String(owner)]);
      return r.rows.map(x=>x.workflow.slice(prefix.length));
    },
  };
}
export async function dismissGuidedFocus(store,owner){
  if(!store.pool)return;
  const current=await readOwnerForm(store,owner,focusKey);
  if(current)await changeOwnerForm(store,owner,focusKey,current.token,null);
}
export function createGuidedWorkflows(workflows,{formsFor=persistence,clock=()=>Date.now()}={}){
  const index=new Map();
  for(const w of workflows) {
    if(!keyOk.test(w.id)||index.has(w.id)||typeof w.submit!=='function')throw Error('Invalid guided workflow registry.');
    index.set(w.id,w);
  }
  return async function handleGuidedUpdate(update,{api,store,orders,ownerId,render}){
    const cb=update.callback_query,msg=update.message, chat=cb?.message?.chat??msg?.chat, actor=cb?.from??msg?.from;
    if(chat?.type!=='private'||String(chat.id)!==String(ownerId)||String(actor?.id)!==String(ownerId))return false;
    const route=String(cb?.data??'');
    const typed=typeof msg?.text==='string'&&!msg.text.trimStart().startsWith('/');
    if(!cb&&!typed)return false;
    const db=formsFor(store,ownerId), today=dayAt(clock()), seq=Number(update.update_id);
    if(cb&&!route.startsWith('gw:')){
      const current=await db.read(focusKey);
      if(current)await db.update(focusKey,current.token,null);
      return false;
    }
    const present=(text,rows=[])=>render(text,{inline_keyboard:[...rows,[home]]});
    const context=data=>({
      api,store,orders,ownerId,today,requestKey:'guided:'+data?.requestId,
      execute:command=>executeText(command,{store,orders,ownerId,today,updateId:'guided:'+data?.requestId}),
    });
    const showSection=id=>{
      const screen=ownerSectionScreen(id==='all'?'manage':id);
      if(screen)return present(screen.text,screen.rows);
      return present('This section is no longer available. Open Home to continue.');
    };
    const fresh=(w,parent,slot=w.id)=>({id:w.id,slot,parent:parent??null,values:{},labels:{},requestId:crypto.randomUUID(),digits:'',page:0,sort:false,search:'',step:0});
    async function focus(record,kind){
      const stamp={id:slotOf(record.data),token:record.token,kind,until:clock()+120000,after:Number.isSafeInteger(seq)?seq:0};
      const v=await db.read(focusKey);
      return v?db.update(focusKey,v.token,stamp):db.start(focusKey,stamp);
    }
    async function closeFocus(){
      const v=await db.read(focusKey);
      if(v)await db.update(focusKey,v.token,null);
    }
    async function recordFor(w,parent,slot=w.id){
      const record=await db.read(prefix+slot)??await db.start(prefix+slot,fresh(w,parent,slot));
      if(!parent||record.data.parent===parent)return record;
      const bound=await db.update(prefix+slot,record.token,{...record.data,parent});
      return bound??await db.read(prefix+slot);
    }
    const swap=(record,d)=>db.update(storageFor(record.data),record.token,d);
    function filtered(d){
      const term=(d.search??'').toLocaleLowerCase('en-US');
      const list=(d.options??[]).filter(x=>!term||x.label.toLocaleLowerCase('en-US').includes(term));
      return d.sort?[...list].sort((a,b)=>a.label.localeCompare(b.label)):list;
    }
    async function screen(record,notice=''){
      if(!record)return present('This form changed. Reopen the saved draft.',[[btn('Saved drafts','gw:drafts')]]);
      const d=record.data,w=index.get(d.id),ctx=context(d);
      if(!w)return present('This draft belongs to an older workflow.',[[btn('Saved drafts','gw:drafts')]]);
      const fields=await resolveFields(w,d.values,ctx);
      let step=d.step;
      const f=fields[step], rows=[];
      const b=(label,action)=>btn(label,'gw:t:'+record.token+':'+action);
      let text=(notice?notice+'\n\n':'')+w.title;
      if(w.lookup&&!f){
        const back=[[b('Back to results','lookup-back')],[btn('Customers','gw:s:customers')]];
        try {return await present((await w.submit(ctx,d.values)).slice(0,3800),back);}
        catch(error){if(error instanceof BuildaError)return present(clean(error.message),back);throw error;}
      }
      if(d.posting&&!isReadOnly(w))return present(text+'\n\nThe last confirmation may have reached the ledger. Retry the same confirmation to check it without recording twice.',[[b('Retry same confirmation','yes')],[btn('Saved drafts','gw:drafts')]]);
      if(!f){
        text+=isReadOnly(w)?'\n\nReview the selection.':'\n\nReview before confirming.';
        for(const a of fields)if(!a.skipOnAdvance||d.values[a.key]!==null)text+='\n'+a.label+': '+clean(d.labels[a.key]??labelFor(a,null,d.values[a.key]));
        let previewReady=true;
        if(w.preview)try {text+='\n\n'+clean(await w.preview(ctx,d.values)).slice(0,1000);}
        catch(error){
          previewReady=false;
          text+='\n\n'+(error instanceof BuildaError?clean(error.message).split(' Use /')[0]:'The preview could not be verified. Edit the draft or come back later.');
        }
        if(text.length>3400)text=text.slice(0,3380)+'\nUse Edit to review individual fields.';
        const reviewActions=[...(previewReady?[b(isReadOnly(w)?(w.resultLabel??'Show result'):(w.confirmLabel??'Confirm'),isReadOnly(w)?'show':'yes')]:[]),...(fields.length?[b('Edit','edit')]:[])];
        if(reviewActions.length)rows.push(reviewActions);
      }else{
        text+=w.lookup?'\nChoose a customer.':'\n'+(step+1)+' of '+fields.length+' · '+f.label;
        if(f.kind==='choice'){
          if(d.optionKey!==f.key){
            const next=await swap(record,{...d,optionKey:f.key,options:await choicesFor(f,ctx,d.values)});
            if(!next)return screen(await db.read(storageFor(d)),'A more recent action was saved.');
            return screen(next,notice);
          }
          const choices=filtered(d);const page=Math.min(d.page??0,Math.max(0,Math.ceil(choices.length/7)-1));
          const prerequisite=!isReadOnly(w)&&f.create&&index.get(f.create);
          if(!choices.length)text+=d.search?'\nNo matches. Clear search to see all options.':prerequisite?'\nNo eligible records. Choose '+prerequisite.title+' to continue.':'\nNo eligible records yet.';
          rows.push(...choices.slice(page*7,page*7+7).map((x,i)=>[b(x.label,'p'+(page*7+i))]));
          const paging=[];
          if(page>0)paging.push(b(w.lookup?'Previous customers':'Previous','prev'));
          if((page+1)*7<choices.length)paging.push(b(w.lookup?'Next customers':'Next','next'));
          if(paging.length)rows.push(paging);
          if(d.search)rows.push([b('Clear search','clear')]);
          if(w.lookup&&d.options.length)rows.push([b(d.search?'Change search':'Search by name','search')]);
          else if(d.more&&d.options.length>1)rows.push([b(d.search?'Change search':'Search','search'),b(d.sort?'Original order':'Sort A–Z','sort')]);
          if(prerequisite&&(!d.options.length||f.showCreate||d.more))rows.push([b(prerequisite.title,'create')]);
        }else if(f.kind==='text') {
          text+=f.directText?'\nSend '+f.label.toLowerCase()+' here, or tap Enter '+f.label.toLowerCase()+' to retry.':'\nTap Type, then send only this field.';
          if(Object.hasOwn(d.values,f.key)&&d.values[f.key]!==null)text+='\nSaved: '+clean(d.values[f.key]).slice(0,230);
          rows.push([b(f.directText?'Enter '+f.label.toLowerCase():'Type '+f.label,'type')]);
        }else if(f.kind==='date'){
          const month=d.month??today.slice(0,7);
          rows.push([b('Today','today'),b(d.month?'Hide calendar':'Choose date','calendar')]);
          if(d.month){
          text+='\n'+month;
          for(let i=1;i<=daysIn(month);i+=7) {
            const cells=Array.from({length:Math.min(7,daysIn(month)-i+1)},(_,j)=>i+j)
              .filter(n=>f.future||day(month,n)<=today).map(n=>b(n,'d'+n));
            if(cells.length)rows.push(cells);
          }
          const calendarNav=[b('Earlier','prevmonth')];
          if(f.future||month<today.slice(0,7))calendarNav.push(b('Later','nextmonth'));
          rows.push(calendarNav);
          }
        }else{
          text+='\n'+(d.digits||'0');
          for(const row of grouped(Array.from({length:9},(_,i)=>b(i+1,'n'+(i+1))),3))rows.push(row);
          rows.push([b('0','n0'),...(f.kind!=='integer'?[b('.','point')]:[]),b('Delete','del')]);
          rows.push([...(f.signed?[b('+ / −','sign')]:[]),b('Use amount','value')]);
          const preset=f.preset?.(d.values);
          if(preset)rows.push([b(preset.label,'preset')]);
        }
        if(f.optional)rows.push([b('Skip','skip')]);
        if(Object.hasOwn(d.values,f.key))rows.push([b('Keep saved value','keep')]);
      }
      if(w.lookup)return present(text,[...rows,[btn('Customers','gw:s:customers')]]);
      if(step>0||d.parent)rows.push([b('Back','back')]);
      if(isReadOnly(w)){
        if(f?.kind==='choice'&&(d.options?.length??0)>1)rows.push([b(d.more?'Fewer options':'More options','more')]);
        return present(text,[...rows,[btn(chapters[w.section]??'Sections','gw:s:'+w.section)]]);
      }
      const catalogCreate=w.id==='category-create'||w.id==='product-create'||w.catalogAction;
      rows.push([b('Save draft','save'),...(catalogCreate?[b('Cancel draft','cancel')]:[]),b(d.more?'Fewer options':'More options','more')]);
      if(d.more){
        const extras=catalogCreate?[]:[b('Cancel draft','cancel')];
        if(!d.parent)extras.push(btn('Start another','gw:n:'+w.id));
        if(extras.length)rows.push(extras);
      }
      if(f?.directText&&f.kind==='text'){
        let armed=false;
        try {armed=Boolean(await focus(record,'text'));} catch {}
        if(!armed)text=text.replace('Send '+f.label.toLowerCase()+' here, or tap Enter '+f.label.toLowerCase()+' to retry.',
          'Input is not ready. Tap Enter '+f.label.toLowerCase()+' to retry.');
      }
      return present(text,rows);
    }
    async function sendReceipt(r,page=0){
      if(!r)return present('No current receipt.',[[btn('Saved drafts','gw:drafts')]]);
      const parts=[];
      let pageText='';
      for(const item of r.data.text.split('\n')) {
        let line=item;
        while(line.length>2900){if(pageText)parts.push(pageText);parts.push(line.slice(0,2900));pageText='';line=line.slice(2900);}
        if(pageText.length+line.length>2900){parts.push(pageText);pageText='';}
        pageText+=(pageText?'\n':'')+line;
      }
      if(pageText||!parts.length)parts.push(pageText);
      const p=Math.min(Math.max(0,page),parts.length-1),nav=[];
      if(p>0)nav.push(btn('Previous','gw:r:'+r.token+':'+(p-1)));
      if(p+1<parts.length)nav.push(btn('Next','gw:r:'+r.token+':'+(p+1)));
      const rows=nav.length?[nav]:[];
      if(r.data.reportSlot)rows.push([btn('Back to selection','gw:u:'+r.data.reportSlot)]);
      if(idOk.test(r.data.catalogProduct??'')){
        rows.push([btn('Set price','gw:n:product-price:'+r.data.catalogProduct),
          btn('Add opening stock','gw:n:opening-stock:'+r.data.catalogProduct)]);
      }
      if(r.data.section)rows.push([btn(chapters[r.data.section]??'Sections','gw:s:'+r.data.section)]);
      return present((parts.length>1?'Page '+(p+1)+' of '+parts.length+'\n\n':'')+parts[p],rows);
    }
    async function assign(record,fields,f,value,label,notice){
      const d=record.data,ctx=context(d);
      const err=await validateField(f,value,ctx,d.values);
      if(err)return screen(record,err);
      const values={...d.values,[f.key]:value},labels={...d.labels,[f.key]:label??labelFor(f,null,value)};
      const nextFields=await resolveFields(index.get(d.id),values,ctx);
      let step=nextFields.findIndex(x=>x.key===f.key)+1;
      if(step<=0)step=Math.min(d.step,nextFields.length);
      while(step<nextFields.length){
        const next=nextFields[step];
        if(next.skipIfSelected&&values[next.key]!=null&&!(await validateField(next,values[next.key],ctx,values))){step++;continue;}
        if(next.optional&&next.skipOnAdvance){
          if(!Object.hasOwn(values,next.key)){values[next.key]=null;labels[next.key]='Skipped';}
          step++;continue;
        }
        break;
      }
      const reset=index.get(d.id).lookup?{}:{digits:'',options:[],optionKey:null,page:0,search:'',month:null,more:false};
      const next=await swap(record,{...d,...reset,values,labels,step});
      if(!next&&notice)throw Error('Parent draft changed during confirmation.');
      return screen(next,notice);
    }
    if(typed){
      const active=await db.read(focusKey);
      if(!active)return false;
      if(!Number.isSafeInteger(seq)||seq<=active.data.after)return false;
      const d=await db.read(prefix+active.data.id);
      if(clock()>active.data.until){
        if(!await db.update(focusKey,active.token,null))return false;
        const w=d&&index.get(d.data.id);
        if(w&&d.token===active.data.token&&active.data.kind==='text'){
          const fields=await resolveFields(w,d.data.values,context(d.data));
          if(fields[d.data.step]?.directText){
            await screen(d,'The prompt timed out. Nothing was changed; send the value again.');
            return true;
          }
        }
        return false;
      }
      if(!d||d.token!==active.data.token)return false;
      if(!await db.update(focusKey,active.token,null))return true;
      const fs=await resolveFields(index.get(d.data.id),d.data.values,context(d.data)),f=fs[d.data.step], value=clean(msg.text);
      if(active.data.kind==='search'&&f?.kind==='choice')await screen(await swap(d,{...d.data,search:value.slice(0,80),page:0}));
      else if(active.data.kind==='text'&&f?.kind==='text'){
        if(f.directText&&/[\n\r|]/.test(msg.text))await screen(d,'Send one value on one line, without a pipe.');
        else await assign(d,fs,f,value);
      }
      else return false;
      return true;
    }
    ack(api,cb.id);
    await closeFocus();
    if(route==='gw:drafts'||/^gw:drafts:\d+$/.test(route)){
      const list=(await db.drafts()).filter(id=>index.has(slotName(id))&&!isReadOnly(index.get(slotName(id))));
      const count=Math.max(1,Math.ceil(list.length/9));
      const p=Math.min(Number(route.split(':')[2])||0,count-1);
      const visible=list.slice(p*9,p*9+9);
      const rows=await Promise.all(visible.map(async id=>{
        const draft=await db.read(prefix+id),w=index.get(slotName(id));
        const first=Object.values(draft?.data?.labels??{}).find(Boolean);
        return [btn(w.title+(first?' · '+clean(first).slice(0,22):id.includes('~')?' · separate draft':''),'gw:u:'+id)];
      }));
      const nav=[];
      if(p>0)nav.push(btn('Previous','gw:drafts:'+(p-1)));
      if(p+1<count)nav.push(btn('Next','gw:drafts:'+(p+1)));
      if(nav.length)rows.push(nav);
      await present(list.length?'Saved drafts'+(count>1?' · '+(p+1)+'/'+count:''):'No drafts yet. Choose a section to start.',[...rows,[btn('Sections','gw:s:all')]]);return true;
    }
    const [,kind,id,page]=route.split(':');
    if(kind==='s'){await showSection(id);return true;}
    if(kind==='r'&&idOk.test(id)){const r=await db.read(receiptKey);await sendReceipt(r?.token===id?r:null,Number(page)||0);return true;}
    if(kind==='u'&&index.has(slotName(id))){
      const draft=await db.read(prefix+id);
      await screen(draft);return true;
    }
    if((kind==='o'||kind==='n')&&index.has(id)){
      const w=index.get(id);
      if(kind==='n'&&isReadOnly(w)){await showSection(w.section);return true;}
      const slot=kind==='n'?id+'~'+crypto.randomUUID().slice(0,8):id;
      if(kind==='n'&&page&&idOk.test(page)){
        const start=fresh(w,null,slot),ctx=context(start);
        const fields=await resolveFields(w,start.values,ctx);
        const target=w.seedField?fields.find(f=>f.key===w.seedField):fields[0];
        const selected=target?.kind==='choice'&&(await choicesFor(target,ctx,start.values)).find(o=>o.value===page);
        if(!selected){await present('That item is no longer available for this action.',[[btn(chapters[w.section]??'Sections','gw:s:'+w.section)]]);return true;}
        const rec=await recordFor(w,null,slot);
        if(target===fields[0])await assign(rec,fields,target,selected.value,selected.label);
        else await screen(await swap(rec,{...rec.data,values:{[target.key]:selected.value},labels:{[target.key]:selected.label}}));
        return true;
      }
      const rec=await recordFor(w,null,slot);
      if(w.lookup||(isReadOnly(w)&&!page)){
        await screen(await swap(rec,fresh(w,null,slot))??await db.read(prefix+slot));return true;
      }
      if(page&&idOk.test(page)&&Object.keys(rec.data.values).length===0){
        const ctx=context(rec.data),fs=await resolveFields(w,rec.data.values,ctx);
        const selected=w.seedField?fs.find(f=>f.key===w.seedField):fs[0];
        if(selected?.kind==='choice'){
          const match=(await choicesFor(selected,ctx,rec.data.values)).find(o=>o.value===page);
          if(match){
            if(selected===fs[0])await assign(rec,fs,selected,match.value,match.label);
            else await screen(await swap(rec,{...rec.data,values:{[selected.key]:match.value},labels:{[selected.key]:match.label}}));
            return true;
          }
        }
      }
      await screen(rec);return true;
    }
    if(kind!=='t'||!idOk.test(id)||!page){await present('This control is out of date.',[[btn('Saved drafts','gw:drafts')]]);return true;}
    let record=await db.byToken?.(id);
    if(!db.byToken)for(const name of await db.drafts()){
      const found=await db.read(prefix+name);
      if(found?.token===id){record=found;break;}
    }
    if(!record||!index.has(record.data.id)){await present('This control is out of date. Resume the current draft.',[[btn('Saved drafts','gw:drafts')]]);return true;}
    const d=record.data,w=index.get(d.id),ctx=context(d),fields=await resolveFields(w,d.values,ctx),f=fields[d.step], action=page;
    if(w.lookup&&['lookup-back','edit','back'].includes(action)){
      await screen(await swap(record,{...d,step:0,values:{},labels:{},optionKey:null}));
    }else if(w.lookup&&['yes','save','more','cancel'].includes(action)){
      await screen(record);
    }else if(isReadOnly(w)&&['yes','save','cancel','create'].includes(action)){
      await screen(record);
    }else if(isReadOnly(w)&&action==='show'&&!f){
      try{
        for(const [i,field] of fields.entries()){
          const error=await validateField(field,d.values[field.key],ctx,d.values);
          if(error){await screen(await swap(record,{...d,step:i,optionKey:null,digits:'',page:0}),error);return true;}
        }
        const result=await w.submit(ctx,d.values);
        const text=String(result?.text??result??'No results.').split('\n').filter(x=>!/^\s*(order|customer credit|decision) id:/i.test(x)).join('\n');
        const details={text,section:w.section,reportSlot:slotOf(d)};
        const prior=await db.read(receiptKey);
        const receipt=prior?await db.update(receiptKey,prior.token,details):await db.start(receiptKey,details);
        if(!receipt)throw Error('Result changed');
        await sendReceipt(receipt);
      }catch(error){
        await screen(record,error instanceof BuildaError?clean(error.message).split(' Use /')[0]:'This result is unavailable. Try again or change your selection.');
      }
    }else if(action==='yes'&&!f){
      if(!d.posting){
        if(w.preview)try {await w.preview(ctx,d.values);}
        catch {await screen(record,'The preview must be verified before confirmation.');return true;}
        for(const [i,field] of fields.entries()){
          if(!Object.hasOwn(d.values,field.key)){await screen(await swap(record,{...d,step:i}),'Complete this field before confirming.');return true;}
          const err=await validateField(field,d.values[field.key],ctx,d.values);
          if(err){await screen(await swap(record,{...d,step:i,optionKey:null,digits:'',page:0}),err);return true;}
        }
        const claimed=await swap(record,{...d,posting:true});
        if(!claimed){await screen(await db.read(storageFor(d)));return true;}
        record=claimed;
      }
      let confirmed=false;
      try{
        const posted=d.posting&&await store.findRecordedRequest?.(ownerId,ctx.requestKey);
        const result=posted?(w.resumePosted?await w.resumePosted(ctx):'Already recorded. No duplicate entry was posted.'):await w.submit(ctx,d.values);
        confirmed=true;
        if(d.parent&&index.has(slotName(d.parent))){
          const parent=await db.read(prefix+d.parent);
          if(parent){
            const parentCtx=context(parent.data);
            const parentFields=await resolveFields(index.get(parent.data.id),parent.data.values,parentCtx);
            const field=parentFields[parent.data.step], created=result?.created;
            if(created && field?.kind==='choice' && field.create===created.kind){
              const choice=(await choicesFor(field,parentCtx,parent.data.values)).find(o=>o.value===created.id);
              if(choice){await assign(parent,parentFields,field,choice.value,choice.label,choice.label+' saved and selected.');await db.update(storageFor(d),record.token,null);return true;}
            }
            const refreshed=await swap(parent,{...parent.data,optionKey:null,page:0});
            if(!refreshed)throw Error('Parent draft changed during confirmation.');
            await screen(refreshed,'Record saved. Continue your previous form.');
            await db.update(storageFor(d),record.token,null);
            return true;
          }
        }
        const receipt=String(result?.text??result??'Saved.').split('\n').filter(x=>!/^\s*(order|customer credit|decision) id:/i.test(x)).join('\n');
        const prior=await db.read(receiptKey);
        const details={text:receipt,section:w.section,...(idOk.test(result?.catalogProduct??'')?{catalogProduct:result.catalogProduct}:{})};
        const r=prior?await db.update(receiptKey,prior.token,details):await db.start(receiptKey,details);
        if(!r)throw Error('Receipt changed during confirmation.');
        await sendReceipt(r);
        await db.update(storageFor(d),record.token,null);
      }catch(error){
        if(!confirmed&&error instanceof BuildaError){
          await screen(await swap(record,{...d,posting:false,step:Math.max(0,fields.length-1),optionKey:null}),clean(error.message).split(' Use /')[0]);
        }else await screen(record,'Builda could not verify the result.');
      }
    }else if(d.posting)await screen(record);
    else if(action==='more')await screen(await swap(record,{...d,more:!d.more}));
    else if(action==='save')await present('Draft saved. Nothing has been posted.',[[btn('Saved drafts','gw:drafts'),btn(chapters[w.section]??'Sections','gw:s:'+w.section)]]);
    else if(action==='cancel'){
      if(await db.update(storageFor(d),record.token,null)){
        const parent=d.parent&&index.has(slotName(d.parent))&&await db.read(prefix+d.parent);
        if(parent)await screen(parent,'New-record draft canceled.');
        else await present('Draft canceled. Nothing has been posted.',[[btn('Back to section','gw:s:'+w.section)]]);
      }
    }else if(action==='back'&&d.step===0&&d.parent){
      const parent=await db.read(prefix+d.parent);if(parent)await screen(parent);else await showSection(w.section);
    }else if(action==='edit'||action==='back')await screen(await swap(record,{...d,step:action==='edit'?0:Math.max(0,d.step-1),optionKey:null,digits:'',page:0,search:'',month:null}));
    else if(action==='skip'&&f?.optional)await assign(record,fields,f,null,'Skipped');
    else if(action==='keep'&&f&&Object.hasOwn(d.values,f.key))await assign(record,fields,f,d.values[f.key],d.labels[f.key]);
    else if(action==='type'&&f?.kind==='text'||action==='search'&&f?.kind==='choice'){
      if(!await focus(record,action==='type'?'text':'search')){
        await screen(await db.read(storageFor(d)),'This prompt changed. Use the current form to try again.');
        return true;
      }
      await present(action==='type'?'Type '+f.label.toLowerCase()+' and send it now. This only edits your draft.':'Type a search term and send it now.',[[btn('Back to form','gw:u:'+slotOf(d))]]);
    }else if(action==='create'&&f?.create&&index.has(f.create)){
      // Keep prerequisite drafts independent of a standalone form of the same type.
      const slot=f.create+'~'+d.requestId.replaceAll('-','').slice(0,8);
      await screen(await recordFor(index.get(f.create),slotOf(d),slot));
    }
    else if(f?.kind==='choice'){
      if(/^p\d+$/.test(action)){
        const chosen=filtered(d)[Number(action.slice(1))];
        if(chosen)await assign(record,fields,f,chosen.value,chosen.label);else await screen(record,'That selection is no longer current.');
      }else if(['prev','next','sort','clear'].includes(action)){
        const modifier=action==='sort'?{sort:!d.sort,page:0}:action==='clear'?{search:'',page:0}:{page:Math.max(0,(d.page??0)+(action==='prev'?-1:1))};
        await screen(await swap(record,{...d,...modifier}));
      }else await screen(record);
    }else if(f?.kind==='date'){
      const month=d.month??today.slice(0,7);
      if(action==='calendar')await screen(await swap(record,{...d,month:d.month?null:today.slice(0,7)}));
      else if(action==='prevmonth'||action==='nextmonth'){
        const next=monthMove(month,action==='prevmonth'?-1:1);
        if(next>='1900-01'&&(f.future?next<='2100-12':next<=today.slice(0,7)))await screen(await swap(record,{...d,month:next}));
        else await screen(record);
      }else if(action==='today')await assign(record,fields,f,today);
      else if(/^d\d{1,2}$/.test(action)){
        const n=Number(action.slice(1)),date=day(month,n);
        if(n>0&&n<=daysIn(month)&&(f.future||date<=today))await assign(record,fields,f,date);
        else await screen(record,'Choose a valid date.');
      }else await screen(record);
    }else if(f&&['money','decimal','integer','percent'].includes(f.kind)){
      if(action==='value')await assign(record,fields,f,d.digits);
      else if(action==='preset'){
        const preset=f.preset?.(d.values);
        if(preset)await assign(record,fields,f,preset.value);
        else await screen(record);
      }
      else{
        let digits=d.digits;
        if(/^n[0-9]$/.test(action)&&digits.length<20)digits+=action[1];
        else if(action==='point'&&f.kind!=='integer'&&!digits.includes('.'))digits=(digits==='-'?'-0':digits||'0')+'.';
        else if(action==='del')digits=digits.slice(0,-1);
        else if(action==='sign'&&f.signed)digits=digits.startsWith('-')?digits.slice(1):'-'+digits;
        await screen(await swap(record,{...d,digits}));
      }
    }else await screen(record);
    return true;
  };
}
