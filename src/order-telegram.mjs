import { catalogTree, customerCatalogPages } from './catalog-presentation.mjs';
import { recoverOwnerDashboard, showOwnerDashboard } from './owner-dashboard.mjs';
import { BuildaError } from '../builda-engine.mjs';
import { checkoutFingerprint } from './order-service.mjs';
import { quantityInNanograms, quotePrice, RETAIL_UNITS } from '../builda-catalog.mjs';

const dollars = (c) => '$' + (Number(c) / 100).toFixed(2);
const clean = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,100);
const kb = (rows) => ({inline_keyboard:rows});
const ownerHome=[{text:'Home',callback_data:'menu'}];
const customerHome=[{text:'Shop home',callback_data:'chome'}];
const statusTitle=Object.freeze({pending:'Awaiting review',accepted:'Accepted',processing:'In progress',ready:'Ready',completed:'Completed',declined:'Declined',cancelled:'Cancelled',expired:'Expired'});
const statusLabel=value=>statusTitle[value]??'Status unavailable';
const activeOrderStatuses=['pending','accepted','processing','ready'];
const orderStatus=(order)=>order.status==='pending'&&order.expires_at&&
  new Date(order.expires_at).getTime()<=Date.now()?'expired':order.status;
const stockSupports=(item,line,adding=false)=>{
  if(line&&line.unit!==item.unit)return false;
  if(item.availableNanograms==null)return true;
  try {
    const held=line?BigInt(quantityInNanograms(line.quantity,line.unit)):0n;
    const added=adding?BigInt(RETAIL_UNITS[item.unit]):0n;
    return held+added<=BigInt(item.availableNanograms);
  } catch { return false; }
};
const when=value=>{const date=new Date(value);return value&&Number.isFinite(date.getTime())?date.toISOString().slice(0,10):'';};
const linePageSize=12;
function detailPage(lines,callback,pageValue=1) {
  const count=Math.max(1,Math.ceil(lines.length/linePageSize));
  const current=pageNumber(pageValue,count);
  const body=lines.slice((current-1)*linePageSize,current*linePageSize)
    .map(x=>clean(x.product_name)+' — '+x.quantity+' '+x.unit+' — '+dollars(x.line_total_cents)).join('\n');
  const nav=[];
  if(current>1)nav.push({text:'Previous items',callback_data:callback+':'+(current-1)});
  if(current<count)nav.push({text:'Next items',callback_data:callback+':'+(current+1)});
  return {text:(count>1?'Items · '+current+' of '+count+'\n':'')+(body||'No items recorded.'),rows:nav.length?[nav]:[]};
}

export async function handleCustomerOrderUpdate(update,{api,orders,ownerId}) {
  const message=update.message, callback=update.callback_query;
  const actor=message?.from??callback?.from, chat=message?.chat??callback?.message?.chat;
  if(!actor||!chat||chat.type!=='private'||String(chat.id)!==String(actor.id)||String(actor.id)===String(ownerId)) return false;
  const customerId=String(actor.id), name=[actor.first_name,actor.last_name].filter(Boolean).join(' ')||'Telegram customer';
  const store=orders?.store;
  const tracked=typeof store?.ownerDashboard==='function';
  const dashboardKey='shop:'+JSON.stringify([String(ownerId),customerId]);
  // A receipt/legacy callback opens the canonical screen; it is never adopted as the screen.
  const view=tracked?{sendMessage:(_id,text,keyboard)=>showOwnerDashboard({
    api,store,ownerId:dashboardKey,chat,source:null,text,keyboard,kind:'shop',
  })}:api;
  try {
    if(tracked&&callback&&await recoverOwnerDashboard({api,store,ownerId:dashboardKey,callback,mainMenu:customerNav(),kind:'shop'}))return true;
    if(callback){
      const data=String(callback.data??'');
      const editsCartOrOrder=/^(?:cadd:|cinc:|cdec:|cremove:|cocancel:|ccheckout:)/.test(data);
      if(tracked&&editsCartOrOrder){
        const active=await store.ownerDashboard(dashboardKey);
        if(active.pending||active.messageId===null||active.messageId!==Number(callback.message?.message_id)){
          await api.answerCallback(callback.id,'This shop screen is out of date. Try the current shop screen.').catch(()=>{});
          await view.sendMessage(chat.id,'Shop\nChoose where to go.',customerNav());
          return true;
        }
      }
      if(data==='chome'){
        await api.answerCallback(callback.id);
        await view.sendMessage(chat.id,'Shop\nChoose where to go.',customerNav());
      }else if(data.startsWith('corder:')){
        const [,id,page]=data.split(':'), detail=await orders.customerDetail(ownerId,id,customerId), o=detail.order;
        const lines=detailPage(detail.lines,'corder:'+id,page);
        const rows=[...lines.rows];
        if(activeOrderStatuses.includes(orderStatus(o))) rows.push([{text:'Cancel this order',callback_data:'cocancelask:'+id}]);
        rows.push([{text:'Back to my orders',callback_data:'cmyorders'}],customerHome);
        await api.answerCallback(callback.id);
        await view.sendMessage(chat.id,'ORDER DETAILS\nStatus: '+orderStatus(o)+'\nPayment: '+o.payment_status+'\nTotal: '+dollars(o.total_cents)+'\n\n'+lines.text,kb(rows));
      } else if(data==='cmyorders'||data.startsWith('cmyorders:')){
        await api.answerCallback(callback.id);
        await showCustomerOrders(view,chat.id,orders,ownerId,customerId,data.startsWith('cmyorders:')?data.slice(10):null);
      } else if(data.startsWith('cocancelask:')){
        const id=data.slice(12);
        const {order}=await orders.customerDetail(ownerId,id,customerId);
        await api.answerCallback(callback.id);
        if(!activeOrderStatuses.includes(orderStatus(order))){
          await view.sendMessage(chat.id,'This order can no longer be cancelled.',kb([
            [{text:'View order',callback_data:'corder:'+id}],customerHome,
          ]));
          return true;
        }
        await view.sendMessage(chat.id,'Cancel this order? This releases its reserved inventory.',kb([
          [{text:'Confirm cancellation',callback_data:'cocancel:'+id}],
          [{text:'Keep order',callback_data:'corder:'+id}],
        ]));
      } else if(data.startsWith('cinc:')){
        const [,productId,unit]=data.split(':');
        const item=(await orders.catalog(ownerId)).find(x=>x.id===productId&&x.unit===unit);
        if(!item) throw new BuildaError('That unit is no longer available.');
        await orders.add(ownerId,customerId,productId,'1',unit,String(update.update_id));
        await api.answerCallback(callback.id,'Quantity increased.');
        await showCart(view,chat.id,orders,ownerId,customerId);
      } else if(data.startsWith('cdec:')){
        await orders.decrease(ownerId,customerId,data.slice(5),String(update.update_id));
        await api.answerCallback(callback.id,'Quantity decreased.');
        await showCart(view,chat.id,orders,ownerId,customerId);
      } else if(data.startsWith('cocancel:')){
        const id=data.slice(9);
        const result=await orders.cancelCustomer(ownerId,id,customerId,String(update.update_id));
        await api.answerCallback(callback.id,result.duplicate?'Already cancelled.':'Order cancelled. Reserved stock released.');
        if(!result.duplicate) {
          await api.sendMessage(chat.id,'Order cancelled. Its inventory reservation has been released.',kb([[{text:'My orders',callback_data:'cmyorders'}],customerHome]));

        }
        if(tracked)await showCustomerOrders(view,chat.id,orders,ownerId,customerId);
      } else if(data.startsWith('cadd:')){
        const [,productId,unit]=data.split(':');
        const catalog=await orders.catalog(ownerId), item=catalog.find(x=>x.id===productId&&x.unit===unit);
        if(!item) throw new BuildaError('This product or price is no longer available.');
        await orders.add(ownerId,customerId,productId,'1',unit,String(update.update_id));
        await api.answerCallback(callback.id,'Added to cart.');
        if(tracked)await showCart(view,chat.id,orders,ownerId,customerId);
        else await view.sendMessage(chat.id,'Added: '+item.name+' — 1 '+unit+'.',kb([[{text:'View cart',callback_data:'ccart'}],[{text:'Continue shopping',callback_data:'cshop'}]]));
      } else if(data==='cshop'||data.startsWith('cshop:')){
        await api.answerCallback(callback.id);
        if(await showShopHierarchy(view,chat.id,orders,ownerId,customerId)) return true;
        if(data==='cshop') await showShop(view,chat.id,orders,ownerId);
        else if(data.startsWith('cshop:p:')) await showShop(view,chat.id,orders,ownerId,null,Number(data.split(':')[2]));
        else if(data.startsWith('cshop:c:')) {
          const [, , categoryId, page, categoryPage] = data.split(':');
          await showShop(view,chat.id,orders,ownerId,categoryId,Number(page||1),Number(categoryPage||1));
        } else await showShop(view,chat.id,orders,ownerId,data.slice(6),1);
      } else if(/^ct:(\d{1,6})$/.test(data)&&typeof orders.catalogLayout==='function'){
        await api.answerCallback(callback.id);
        const pages=customerCatalogPages(await orders.catalogLayout(ownerId));
        const page=Math.min(Number(data.slice(3)),Math.max(0,pages.length-1));
        const nav=[...(page>0?[{text:'Previous',callback_data:'ct:'+(page-1)}]:[]),
          ...(page+1<pages.length?[{text:'Next',callback_data:'ct:'+(page+1)}]:[])];
        await view.sendMessage(chat.id,(pages.length>1?(page+1)+' of '+pages.length+'\n\n':'')+(pages[page]||'No products are available.'),
          kb([...(nav.length?[nav]:[]),[{text:'Browse products',callback_data:'cshop'}],customerHome]));
      } else if(data.startsWith('ch:')){
        const [,id,page]=data.split(':');
        await api.answerCallback(callback.id);
        if(!await showShopHierarchy(view,chat.id,orders,ownerId,customerId,id,Number(page??1)))
          await showShop(view,chat.id,orders,ownerId);
      } else if(data.startsWith('cview:')){
        const [, productId, productPage, categoryPage] = data.split(':');
        await api.answerCallback(callback.id);
        if(!await showShopHierarchy(view,chat.id,orders,ownerId,customerId,productId))
          await showProduct(view,chat.id,orders,ownerId,customerId,productId,Number(productPage||1),Number(categoryPage||1));
      } else if(data==='ccart'||/^ccart:[1-9]\d{0,5}$/.test(data)){
        await api.answerCallback(callback.id);
        await showCart(view,chat.id,orders,ownerId,customerId,Number(data.split(':')[1]??1));
      } else if(data==='ccheckout'){
        await api.answerCallback(callback.id);
        await showCart(view,chat.id,orders,ownerId,customerId);
      } else if(/^ccheckout:[A-Za-z0-9_-]{43}$/.test(data)){
        const result=await orders.submit(ownerId,customerId,name,String(update.update_id),data.slice(10));
        if(result.needsReview){
          await api.answerCallback(callback.id,'Cart or prices changed. Review the current total.');
          await showCart(view,chat.id,orders,ownerId,customerId);
          return true;
        }
        await api.answerCallback(callback.id,result.duplicate?'Already submitted.':'Order submitted.');
        const reply=kb([[{text:'My orders',callback_data:'cmyorders'}]]);
        if(result.duplicate) {
          await api.sendMessage(chat.id,'That checkout was already submitted.',reply);
        } else {
          await api.sendMessage(chat.id,'Order submitted. Total '+dollars(result.totalCents??0)+'. Your items are reserved for '+orders.expiryMinutes+' minutes while the business reviews the order.',reply);
        }
        if(tracked)await showCustomerOrders(view,chat.id,orders,ownerId,customerId);
      } else if(data.startsWith('cremove:')){
        await orders.remove(ownerId,customerId,data.slice(8),String(update.update_id));
        await api.answerCallback(callback.id,'Removed.');
        await showCart(view,chat.id,orders,ownerId,customerId);
      } else {
        await api.answerCallback(callback.id,'Unknown action.');
      }
      return true;
    }
    const text=String(message?.text??'').trim();
    if(!text) return true;
    const command=text.split(/\s+/)[0].split('@')[0].toLowerCase();
    if(command==='/recover'&&tracked){
      // An edit can succeed even if this customer hid the old screen locally.
      await showOwnerDashboard({api,store,ownerId:dashboardKey,chat,source:null,
        text:'Shop\nChoose where to go.',keyboard:customerNav(),kind:'shop',replace:true});
    }else if(command==='/start'||command==='/shop'||command==='/menu'){
      await view.sendMessage(chat.id,'Shop\nChoose where to go.',customerNav());
    } else if(command==='/cart') await showCart(view,chat.id,orders,ownerId,customerId);
    else if(command==='/myorders'){
      await showCustomerOrders(view,chat.id,orders,ownerId,customerId);
    } else if(command==='/cancelorder'){
      const id=text.slice(command.length).trim();
      if(!id){await showCustomerOrders(view,chat.id,orders,ownerId,customerId);return true;}
      await view.sendMessage(chat.id,'Confirm cancellation? This will release the reserved inventory.',kb([
        [{text:'Confirm cancellation',callback_data:'cocancel:'+id}],
        [{text:'Keep order',callback_data:'corder:'+id}],
      ]));
    } else if(command==='/help'){
      await view.sendMessage(chat.id,'Choose what you need below.',customerNav());
    }else {
      await view.sendMessage(chat.id,'Choose an action below.',customerNav());
    }
    return true;
  } catch(error) {
    if(callback) await api.answerCallback(callback.id,'Unable to complete.').catch(()=>{});
    await view.sendMessage(chat.id,error instanceof BuildaError?error.message:'Couldn’t finish that action. Try again from your cart or orders.',customerNav()).catch(()=>{});
    return true;
  }
}

const customerNav=()=>kb([[{text:'Browse products',callback_data:'cshop'},{text:'View cart',callback_data:'ccart'}],[{text:'My orders',callback_data:'cmyorders'}]]);

const SHOP_PAGE_SIZE = 30;

function pageNumber(value, totalPages) {
  const page = Number(value);
  if (!Number.isSafeInteger(page) || page < 1 || page > totalPages) {
    throw new BuildaError('That catalog page does not exist. Refresh the shop and try again.');
  }
  return page;
}

async function showCustomerOrders(api,chatId,orders,ownerId,customerId,after=null){
  const rows=await orders.list(ownerId,customerId,{paged:true,after});
  const page=rows.slice(0,30);
  const buttons=page.map(x=>[{text:[when(x.created_at),statusLabel(orderStatus(x)),dollars(x.total_cents)].filter(Boolean).join(' · '),callback_data:'corder:'+x.id}]);
  if(rows.length>30)buttons.push([{text:'Next orders',callback_data:'cmyorders:'+page.at(-1).id}]);
  if(after)buttons.push([{text:'First page',callback_data:'cmyorders'}]);
  await api.sendMessage(chatId,page.length?'My orders\nChoose an order to check its progress.':after?'My orders\nNo more orders.':'My orders\nNo orders yet.',kb([...buttons,[{text:'Browse products',callback_data:'cshop'}],customerHome]));
}

async function showShop(api,chatId,orders,ownerId,categoryId=null,page=1,categoryPage=1){
  const items=await orders.catalog(ownerId);
  if(!categoryId){
    const categories=[...new Map(items.map(x=>[x.categoryId,{id:x.categoryId,name:x.category}])).values()]
      .sort((a,b)=>a.name.localeCompare(b.name));
    const totalPages=Math.max(1,Math.ceil(categories.length/SHOP_PAGE_SIZE));
    const currentPage=pageNumber(page,totalPages);
    const shown=categories.slice((currentPage-1)*SHOP_PAGE_SIZE,currentPage*SHOP_PAGE_SIZE);
    const rows=shown.map(x=>[{text:clean(x.name).slice(0,60),callback_data:'cshop:c:'+x.id+':1:'+currentPage}]);
    const navigation=[];
    if(currentPage>1) navigation.push({text:'Previous',callback_data:'cshop:p:'+(currentPage-1)});
    if(currentPage<totalPages) navigation.push({text:'Next',callback_data:'cshop:p:'+(currentPage+1)});
    if(navigation.length) rows.push(navigation);
    rows.push([{text:'View cart',callback_data:'ccart'}],customerHome);
    await api.sendMessage(chatId,categories.length?'Browse products'+(totalPages>1?'\nPage '+currentPage+' of '+totalPages:'')+'\nChoose a category to browse.':'No products are currently published for ordering.',kb(rows));
    return;
  }
  const shown=items.filter(x=>x.categoryId===categoryId);
  if(!shown.length){await api.sendMessage(chatId,'No available products in this category.',kb([[{text:'Back to categories',callback_data:categoryPage>1?'cshop:p:'+categoryPage:'cshop'}],[{text:'View cart',callback_data:'ccart'}],customerHome]));return;}
  const products=[...new Map(shown.map(x=>[x.id,{id:x.id,name:x.name}])).values()]
    .sort((a,b)=>a.name.localeCompare(b.name));
  const totalPages=Math.max(1,Math.ceil(products.length/SHOP_PAGE_SIZE));
  const currentPage=pageNumber(page,totalPages);
  const pageProducts=products.slice((currentPage-1)*SHOP_PAGE_SIZE,currentPage*SHOP_PAGE_SIZE);
  const rows=pageProducts.map(x=>[{text:clean(x.name).slice(0,60),callback_data:'cview:'+x.id+':'+currentPage+':'+categoryPage}]);
  const navigation=[];
  if(currentPage>1) navigation.push({text:'Previous',callback_data:'cshop:c:'+categoryId+':'+(currentPage-1)+':'+categoryPage});
  if(currentPage<totalPages) navigation.push({text:'Next',callback_data:'cshop:c:'+categoryId+':'+(currentPage+1)+':'+categoryPage});
  if(navigation.length) rows.push(navigation);
  rows.push([{text:'Back to categories',callback_data:categoryPage>1?'cshop:p:'+categoryPage:'cshop'}],[{text:'View cart',callback_data:'ccart'}]);
  await api.sendMessage(chatId,'Browse · '+clean(shown[0].category)+(totalPages>1?'\nPage '+currentPage+' of '+totalPages:'')+'\nSelect a product to view its details and selling units.',kb(rows));
}
async function showShopHierarchy(api,chatId,orders,ownerId,customerId,id=null,page=1){
  if(typeof orders.catalogLayout!=='function')return false;
  const {state,items,organization}=await orders.catalogLayout(ownerId);
  if(!organization?.length)return false;
  const tree=catalogTree(state,organization,{publicOnly:true,sellableIds:new Set(items.map(x=>x.id))});
  const byId=new Map();
  const index=(nodes,parent=null)=>nodes.forEach((node,i)=>{
    byId.set(node.id,{node,parent,page:Math.floor(i/SHOP_PAGE_SIZE)+1});
    index(node.children,node.id);
  });
  index(tree);
  const link=(target,p=1)=>'ch:'+(target??'@')+':'+p;
  const current=id&&id!=='@'?byId.get(id):null;
  if(id&&id!=='@'&&!current){
    await api.sendMessage(chatId,'This section is no longer available.',kb([[{text:'Browse products',callback_data:'cshop'}],customerHome]));
    return true;
  }
  const node=current?.node;
  const back=current?link(current.parent,current.page):'cshop';
  if(node?.kind==='product'){
    await showProduct(api,chatId,orders,ownerId,customerId,id,1,1,{items,back,meta:node});
    return true;
  }
  const children=node?.children??tree;
  const pages=Math.max(1,Math.ceil(children.length/SHOP_PAGE_SIZE));
  const currentPage=Number.isSafeInteger(page)?Math.max(1,Math.min(pages,page)):1;
  const shown=children.slice((currentPage-1)*SHOP_PAGE_SIZE,currentPage*SHOP_PAGE_SIZE);
  const label=x=>[x.emoji,x.name,x.descriptor,x.status].filter(Boolean).join(' ');
  const rows=shown.map(x=>[{text:(label(x)||'Open section').slice(0,60),callback_data:link(x.id)}]);
  const nav=[];
  if(currentPage>1)nav.push({text:'Previous',callback_data:link(node?.id,currentPage-1)});
  if(currentPage<pages)nav.push({text:'Next',callback_data:link(node?.id,currentPage+1)});
  if(nav.length)rows.push(nav);
  if(current)rows.push([{text:'Back',callback_data:back}]);
  else if(children.length)rows.push([{text:'View full catalog',callback_data:'ct:0'}]);
  rows.push([{text:'View cart',callback_data:'ccart'}],customerHome);
  const text=[node?(label(node)||'Browse products'):'Browse products',node?.description,
    pages>1?'Page '+currentPage+' of '+pages:'',children.length?'Choose a section or product.':'No products are available.'].filter(Boolean).join('\n');
  await api.sendMessage(chatId,text,kb(rows));
  return true;
}

async function showProduct(api,chatId,orders,ownerId,customerId,productId,productPage=1,categoryPage=1,layout){
  const items=(layout?.items??await orders.catalog(ownerId)).filter(x=>x.id===productId);
  if(!items.length){await api.sendMessage(chatId,'This product is no longer available.',customerNav());return;}
  const product=items[0];
  const line=(await orders.cart(ownerId,customerId)).find(x=>x.product_id===productId);
  const eligible=items.filter(item=>stockSupports(item,line,true));
  const hint=eligible.length?'Available selling units and prices:':
    'No more can be added to this cart. View the cart to reduce the quantity or remove the item to change units.';
  const heading=layout?[layout.meta.emoji,layout.meta.name,layout.meta.descriptor,layout.meta.status].filter(Boolean).join(' '):clean(product.name);
  const description=layout?.meta.description??product.description;
  const text=(heading||clean(product.name))+'\nCategory: '+clean(product.category)+(description?'\n'+clean(description):'')+'\n\n'+hint;
  const rows=eligible.map(x=>[{text:'Add 1 '+x.unit+' · $'+x.price,callback_data:'cadd:'+x.id+':'+x.unit}]);
  await api.sendMessage(chatId,text,kb([...rows,[{text:'Back to products',callback_data:layout?.back??'cshop:c:'+product.categoryId+':'+productPage+':'+categoryPage}],[{text:'View cart',callback_data:'ccart'}]]));
}
async function showCart(api,chatId,orders,ownerId,customerId,page=1){
  const cart=await orders.cart(ownerId,customerId);
  if(!cart.length){await api.sendMessage(chatId,'Your cart is empty.',kb([[{text:'Browse products',callback_data:'cshop'}],customerHome]));return;}
  const catalog=await orders.catalog(ownerId);
  const lines=cart.map(x=>{
    const p=catalog.find(y=>y.id===x.product_id&&y.unit===x.unit);
    let quote=null;
    if(p) {
      try { quote=quotePrice(p.pricing,x.unit,x.quantity); } catch {}
    }
    return {x,p,quote};
  });
  const totalCents=lines.reduce((sum,line)=>sum+(line.quote?.totalCents??0),0);
  const hasUnavailable=lines.some(({p,x,quote})=>!p||!quote||quote.totalCents<=0||!stockSupports(p,x));
  const perPage=8, pages=Math.ceil(lines.length/perPage);
  const current=Math.min(pages,Math.max(1,page));
  const shown=lines.slice((current-1)*perPage,current*perPage);
  const text='YOUR CART\n'+(pages>1?'Items · '+current+' of '+pages+'\n':'')+shown.map(({x,p,quote})=>{
    if(!p||!quote||quote.totalCents<=0||!stockSupports(p,x)) return clean(p?.name??'Unavailable product')+' — '+x.quantity+' '+x.unit+' — price or availability changed';
    return clean(p.name)+' — '+x.quantity+' '+x.unit+' — '+dollars(quote.totalCents)+
      (quote.discountPercent>0?' ('+quote.discountPercent+'% quantity discount)':'');
  }).join('\n')+'\n\n'+(hasUnavailable?'Review unavailable items before submitting.':'Estimated total: '+dollars(totalCents))+'\nPrices and availability are revalidated at checkout.';
  const rows=shown.map(({x,p,quote})=>[
    {text:'−',callback_data:'cdec:'+x.product_id},
    ...(p && quote && quote.totalCents>0 && stockSupports(p,x,true) ? [{text:'+',callback_data:'cinc:'+x.product_id+':'+x.unit}] : []),
    {text:'Remove '+clean(p?.name??'Unavailable item').slice(0,35),callback_data:'cremove:'+x.product_id},
  ]);
  const nav=[];
  if(current>1)nav.push({text:'Previous items',callback_data:'ccart:'+(current-1)});
  if(current<pages)nav.push({text:'Next items',callback_data:'ccart:'+(current+1)});
  if(nav.length)rows.push(nav);
  if(!hasUnavailable && totalCents>0){
    const token=checkoutFingerprint(ownerId,customerId,lines.map(({x,quote})=>({
      productId:x.product_id,unit:x.unit,quantity:x.quantity,pricing:quote,
    })),cart[0].generation??'legacy');
    rows.push([{text:'Confirm order · '+dollars(totalCents),callback_data:'ccheckout:'+token}]);
  }
  rows.push([{text:'Continue shopping',callback_data:'cshop'}],customerHome);
  await api.sendMessage(chatId,text,kb(rows));
}

export async function handleOwnerOrderUpdate(update,{api,orders,ownerId,renderOwner}) {
  const ownerView = renderOwner ? {sendMessage:(_chat,text,keyboard)=>renderOwner(text,keyboard)} : api;
  const message=update.message,callback=update.callback_query;
  if(callback){
    const data=String(callback.data??'');
    if(data==='orders'||data.startsWith('orders:')){
      await api.answerCallback(callback.id);
      await showOwnerOrders(ownerView,callback.message.chat.id,orders,ownerId,data.startsWith('orders:')?data.slice(7):null);return true;
    }
    if(data==='orderhistory'||data.startsWith('orderhistory:')){
      await api.answerCallback(callback.id);
      await showOwnerHistory(ownerView,callback.message.chat.id,orders,ownerId,data.startsWith('orderhistory:')?data.slice(13):null);return true;
    }
    if(data.startsWith('o:')){
      const [,id,page]=data.split(':'),detail=await orders.detail(ownerId,id),o=detail.order;
      const lines=detailPage(detail.lines,'o:'+id,page),status=orderStatus(o);
      const text='Order · '+clean(o.customer_name)+'\n'+statusLabel(status)+' · '+dollars(o.total_cents)+'\nPayment: '+o.payment_status+'\n\n'+lines.text;
      const rows=[...lines.rows];
      if(status==='pending') rows.push([{text:'Accept order',callback_data:'oa:'+id+':accepted'},{text:'Decline order',callback_data:'oask:'+id+':declined'}]);
      if(status==='accepted') rows.push([{text:'Start work',callback_data:'oa:'+id+':processing'},{text:'Cancel order',callback_data:'oask:'+id+':cancelled'}]);
      if(status==='processing') rows.push([{text:'Mark ready',callback_data:'oa:'+id+':ready'},{text:'Cancel order',callback_data:'oask:'+id+':cancelled'}]);
      if(status==='ready') rows.push([{text:'Settle or resume',callback_data:'of:'+id},{text:'Cancel order',callback_data:'oask:'+id+':cancelled'}]);
      rows.push([{text:'Back to '+(activeOrderStatuses.includes(status)?'orders':'history'),callback_data:activeOrderStatuses.includes(status)?'orders':'orderhistory'}],ownerHome);
      await api.answerCallback(callback.id);
      await ownerView.sendMessage(callback.message.chat.id,text,kb(rows));return true;
    }
    if(data.startsWith('oask:')||data.startsWith('oconfirm:')||(data.startsWith('oa:')&&/:(declined|cancelled)$/.test(data))){
      const [,id,next]=data.split(':');
      const {order}=await orders.detail(ownerId,id);
      const status=orderStatus(order);
      const action=next==='declined'&&status==='pending'?'Decline':
        next==='cancelled'&&['accepted','processing','ready'].includes(status)?'Cancel':null;
      await api.answerCallback(callback.id);
      if(!action){
        await ownerView.sendMessage(callback.message.chat.id,'This action is no longer available. Open the order to check its status.',
          kb([[{text:'Open order',callback_data:'o:'+id}],ownerHome]));return true;
      }
      await ownerView.sendMessage(callback.message.chat.id,action+' this order?\n'+clean(order.customer_name)+' · '+
        statusLabel(order.status)+' · '+dollars(order.total_cents)+'\nReserved stock will be released.',kb([
        [{text:'Confirm '+action.toLowerCase(),callback_data:'ocf:'+id+':'+next+':'+order.status}],
        [{text:'Keep order',callback_data:'o:'+id}],ownerHome,
      ]));return true;
    }
    const confirmation=/^ocf:([0-9a-f-]{36}):(declined|cancelled):(pending|accepted|processing|ready)$/i.exec(data);
    if(confirmation||data.startsWith('oa:')){
      const [,id,next,expectedStatus]=confirmation??data.split(':');
      let result;
      try{
        result=await orders.transition(ownerId,id,next,String(update.update_id),{expectedStatus});
      }catch(error){
        if(!confirmation||!(error instanceof BuildaError))throw error;
        await api.answerCallback(callback.id);
        await ownerView.sendMessage(callback.message.chat.id,error.message,
          kb([[{text:'Open order',callback_data:'o:'+id}],ownerHome]));
        return true;
      }
      await api.answerCallback(callback.id,result.duplicate?'Already processed.':'Order updated: '+statusLabel(next));
      await showOwnerOrders(ownerView,callback.message.chat.id,orders,ownerId);return true;
    }
    if(data.startsWith('of:')||data.startsWith('os:')){
      if(String(callback.from?.id)!==String(ownerId)||String(callback.message?.chat?.id)!==String(ownerId)||callback.message.chat.type!=='private')return false;
      const chatId=callback.message.chat.id;
      await api.answerCallback(callback.id).catch(()=>{});
      try {
        if(data.startsWith('of:')){
          const id=data.slice(3);
          if(!/^[a-f0-9-]{36}$/.test(id))throw new BuildaError('Reopen the order to complete it.');
          await showSettlement(ownerView,chatId,await orders.openSettlement(ownerId,id),0,callback.message.message_id);
        }else{
          const match=/^os:([ampcbxydrfv]):([a-f0-9-]{36})(?::([0-9]{1,6}))?$/.exec(data);
          if(!match)throw new BuildaError('Reopen the order to complete it.');
          const [,action,token,raw]=match;
          const index=Number(raw??'0');
          if(action==='y'){
            const result=await orders.confirmSettlement(ownerId,token);
            await ownerView.sendMessage(chatId,result.duplicate?'This order was already fulfilled.':'Order fulfilled. Payment and fulfillment are recorded.',kb([[{text:'Back to orders',callback_data:'orders'}]]));
          }else{
            const next=await orders.changeSettlement(ownerId,token,action,index);
            if(next)await showSettlement(ownerView,chatId,next,action==='p'?index:0,callback.message.message_id);
            else await ownerView.sendMessage(chatId,'Settlement draft canceled. The order has not changed.',kb([[{text:'Back to orders',callback_data:'orders'}]]));
          }
        }
      }catch(error){
        console.error('Builda settlement workflow:', error instanceof BuildaError?'validation':'operation failed');
        const message=error instanceof BuildaError ? error.message : 'Settlement could not be verified. Check the order before trying again.';
        await ownerView.sendMessage(chatId,message,kb([[{text:'Back to orders',callback_data:'orders'}]]));
      }
      return true;
    }
  }
  if(message?.text&&String(message.from?.id)===String(ownerId)){
    const command=message.text.trim().split(/\s+/)[0].split('@')[0].toLowerCase();
    if(command==='/orders'){
      await orders.expire(ownerId);
      await showOwnerOrders(ownerView,message.chat.id,orders,ownerId);return true;
    }
    if(command==='/orderhistory'){
      await showOwnerHistory(ownerView,message.chat.id,orders,ownerId);return true;
    }
    if(command==='/orderfulfill'){
      const args=message.text.trim().slice('/orderfulfill'.length).trim().split('|').map(x=>x.trim());
      if(![4,6].includes(args.length)||args.slice(0,4).some(x=>!x)||(args.length===6&&(!args[4]||!args[5]))) throw new BuildaError('Syntax: /orderfulfill Order-ID | business cash account | pickup or delivery | cash received | Credit-ID (optional) | credit applied (optional)');
      if(!['pickup','delivery'].includes(args[2].toLowerCase())) throw new BuildaError('Choose pickup or delivery.');
      const result=await orders.fulfill(ownerId,args[0],{account:args[1],method:args[2].toLowerCase(),cashReceived:args[3],creditId:args[4]==='none'?'':(args[4]??''),creditApplied:args[5]??'0',requestKey:'fulfill:'+args[0]});
      await ownerView.sendMessage(message.chat.id,result.duplicate?'This order was already fulfilled.':'Order fulfilled. '+result.sales.length+' sale line(s) recorded and fully settled.');
      return true;
    }
  }
  return false;
}
async function showSettlement(api,chatId,draft,page=0,messageId){
  const {selection:s,token}=draft;
  const button=(text,action,index)=>({text,callback_data:'os:'+action+':'+token+(index===undefined?'':':'+index)});
  const rows=[];
  let text='ORDER SETTLEMENT\nTotal: '+dollars(s.total)+'\n';
  let options=[];
  if(s.account===undefined) {
    text+='Choose the business account receiving payment.';
    options=s.accounts.map((name,i)=>button(clean(name).slice(0,45),'a',i));
  }else if(s.method===undefined){
    text+='Business account: '+clean(s.account)+'\nChoose fulfillment method.';
    options=['Pickup','Delivery'].map((name,i)=>button(name,'m',i));
  }else if(s.credit===undefined && s.selectedCredit){
    const amount=Number(s.amountDigits||'0');
    text+='Available credit: '+dollars(s.selectedCredit.amount)+'\nCredit to apply: '+dollars(amount)+'\nTap digits to enter an amount in cents.';
    rows.push([button('Use full available · '+dollars(s.selectedCredit.amount),'f')]);
    for(let i=1;i<10;i+=3)rows.push([i,i+1,i+2].map(d=>button(String(d),'d',d)));
    rows.push([button('0','d',0),button('Delete digit','r')]);
    if(amount>0&&amount<=s.selectedCredit.amount)rows.push([button('Use '+dollars(amount)+' credit','v')]);
  }else if(s.credit===undefined){
    text+='Business account: '+clean(s.account)+'\nMethod: '+s.method+'\nChoose available customer credit or no credit.';
    options=[button('No credit','c',0),...s.credits.map((credit,i)=>button('Credit '+(i+1)+' · '+clean(credit.type)+' · '+dollars(credit.amount),'c',i+1))];
  }else{
    const applied=s.credit?.amount??0;
    text+='Business account: '+clean(s.account)+'\nMethod: '+s.method+'\nCustomer credit: '+dollars(applied)+
      '\nCash received: '+dollars(s.total-applied)+'\nConfirm only after the full cash amount has been received.';
    rows.push([button('Confirm full settlement','y')]);
  }
  if(options.length){
    const current=Math.min(page,Math.floor((options.length-1)/8));
    rows.push(...options.slice(current*8,current*8+8).map(x=>[x]));
    const nav=[];
    if(current>0)nav.push(button('Previous','p',current-1));
    if((current+1)*8<options.length)nav.push(button('Next','p',current+1));
    if(nav.length)rows.push(nav);
  }
  rows.push([...(s.account!==undefined?[button('Back','b')]:[]),button('Cancel draft','x')]);
  rows.push([{text:'Orders · keep draft',callback_data:'orders'}]);
  if(messageId&&api.editMessage){
    try{await api.editMessage(chatId,messageId,text,kb(rows));return;}catch{}
  }
  await api.sendMessage(chatId,text,kb(rows));
}
async function showOwnerHistory(api,chatId,orders,ownerId,after=null){
  const rows=await orders.list(ownerId,null,{paged:true,after});
  const page=rows.slice(0,30);
  const buttons=page.map(x=>[{text:clean(x.customer_name).slice(0,24)+' · '+statusLabel(orderStatus(x))+' · '+dollars(x.total_cents),callback_data:'o:'+x.id}]);
  if(rows.length>30)buttons.push([{text:'Next',callback_data:'orderhistory:'+page.at(-1).id}]);
  if(after)buttons.push([{text:'First page',callback_data:'orderhistory'}]);
  await api.sendMessage(chatId,page.length?'Order history\nChoose an order to view details.':'Order history\nNo orders on this page.',kb([...buttons,[{text:'Back to orders',callback_data:'orders'}],ownerHome]));
}
async function showOwnerOrders(api,chatId,orders,ownerId,after=null){
  await orders.expire(ownerId);
  const rows=await orders.list(ownerId,null,{activeOnly:true,after});
  const page=rows.slice(0,30);
  const buttons=page.map(x=>[{text:clean(x.customer_name).slice(0,24)+' · '+statusLabel(orderStatus(x))+' · '+dollars(x.total_cents),callback_data:'o:'+x.id}]);
  if(rows.length>30)buttons.push([{text:'Next',callback_data:'orders:'+page.at(-1).id}]);
  await api.sendMessage(chatId,page.length?'Orders\nChoose an active order.':'Orders\nNo active orders.',kb([...buttons,[{text:after?'First page':'Refresh',callback_data:'orders'},{text:'Order history',callback_data:'orderhistory'}],ownerHome]));
}
