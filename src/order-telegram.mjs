import { BuildaError } from '../builda-engine.mjs';
import { checkoutFingerprint } from './order-service.mjs';
import { quotePrice } from '../builda-catalog.mjs';

const dollars = (c) => '$' + (Number(c) / 100).toFixed(2);
const clean = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,100);
const kb = (rows) => ({inline_keyboard:rows});

export async function handleCustomerOrderUpdate(update,{api,orders,ownerId}) {
  const message=update.message, callback=update.callback_query;
  const actor=message?.from??callback?.from, chat=message?.chat??callback?.message?.chat;
  if(!actor||!chat||chat.type!=='private'||String(chat.id)!==String(actor.id)||String(actor.id)===String(ownerId)) return false;
  const customerId=String(actor.id), name=[actor.first_name,actor.last_name].filter(Boolean).join(' ')||'Telegram customer';
  try {
    if(callback){
      const data=String(callback.data??'');
      if(data.startsWith('corder:')){
        const id=data.slice(7), detail=await orders.customerDetail(ownerId,id,customerId), o=detail.order;
        const lines=detail.lines.map(x=>clean(x.product_name)+' — '+x.quantity+' '+x.unit+' — '+dollars(x.line_total_cents)).join('\n');
        const rows=[];
        if(['pending','accepted','processing','ready'].includes(o.status)) rows.push([{text:'Cancel this order',callback_data:'cocancelask:'+id}]);
        rows.push([{text:'Back to my orders',callback_data:'cmyorders'}]);
        await api.answerCallback(callback.id);
        await api.sendMessage(chat.id,'ORDER '+o.id+'\nStatus: '+o.status+'\nPayment: '+o.payment_status+'\nTotal: '+dollars(o.total_cents)+'\n\n'+lines,kb(rows));
      } else if(data==='cmyorders'){
        await api.answerCallback(callback.id);
        await showCustomerOrders(api,chat.id,orders,ownerId,customerId);
      } else if(data.startsWith('cocancelask:')){
        const id=data.slice(12);
        await api.answerCallback(callback.id);
        await api.sendMessage(chat.id,'Cancel order '+id+'? This releases its reserved inventory.',kb([
          [{text:'Confirm cancellation',callback_data:'cocancel:'+id}],
          [{text:'Keep order',callback_data:'corder:'+id}],
        ]));
      } else if(data.startsWith('cinc:')){
        const [,productId,unit]=data.split(':');
        const item=(await orders.catalog(ownerId)).find(x=>x.id===productId&&x.unit===unit);
        if(!item) throw new BuildaError('That unit is no longer available.');
        await orders.add(ownerId,customerId,productId,'1',unit,String(update.update_id));
        await api.answerCallback(callback.id,'Quantity increased.');
        await showCart(api,chat.id,orders,ownerId,customerId);
      } else if(data.startsWith('cdec:')){
        await orders.decrease(ownerId,customerId,data.slice(5),String(update.update_id));
        await api.answerCallback(callback.id,'Quantity decreased.');
        await showCart(api,chat.id,orders,ownerId,customerId);
      } else if(data.startsWith('cocancel:')){
        const id=data.slice(9);
        const result=await orders.cancelCustomer(ownerId,id,customerId,String(update.update_id));
        await api.answerCallback(callback.id,result.duplicate?'Already cancelled.':'Order cancelled. Reserved stock released.');
        if(!result.duplicate) {
          await api.sendMessage(chat.id,'Order '+id+' cancelled. Its inventory reservation has been released.');
          await api.sendMessage(ownerId,'CUSTOMER CANCELLED ORDER\n'+id).catch(()=>{});
        }
      } else if(data.startsWith('cadd:')){
        const [,productId,unit]=data.split(':');
        const catalog=await orders.catalog(ownerId), item=catalog.find(x=>x.id===productId&&x.unit===unit);
        if(!item) throw new BuildaError('This product or price is no longer available.');
        await orders.add(ownerId,customerId,productId,'1',unit,String(update.update_id));
        await api.answerCallback(callback.id,'Added to cart.');
        await api.sendMessage(chat.id,'Added: '+item.name+' — 1 '+unit+'. Use /cart to review.',kb([[{text:'View cart',callback_data:'ccart'}],[{text:'Continue shopping',callback_data:'cshop'}]]));
      } else if(data==='cshop'||data.startsWith('cshop:')){
        await api.answerCallback(callback.id);
        if(data==='cshop') await showShop(api,chat.id,orders,ownerId);
        else if(data.startsWith('cshop:p:')) await showShop(api,chat.id,orders,ownerId,null,Number(data.split(':')[2]));
        else if(data.startsWith('cshop:c:')) {
          const [, , categoryId, page, categoryPage] = data.split(':');
          await showShop(api,chat.id,orders,ownerId,categoryId,Number(page||1),Number(categoryPage||1));
        } else await showShop(api,chat.id,orders,ownerId,data.slice(6),1);
      } else if(data.startsWith('cview:')){
        const [, productId, productPage, categoryPage] = data.split(':');
        await api.answerCallback(callback.id);
        await showProduct(api,chat.id,orders,ownerId,productId,Number(productPage||1),Number(categoryPage||1));
      } else if(data==='ccart'){
        await api.answerCallback(callback.id);
        await showCart(api,chat.id,orders,ownerId,customerId);
      } else if(data==='ccheckout'){
        await api.answerCallback(callback.id);
        await showCart(api,chat.id,orders,ownerId,customerId);
      } else if(/^ccheckout:[A-Za-z0-9_-]{43}$/.test(data)){
        const result=await orders.submit(ownerId,customerId,name,String(update.update_id),data.slice(10));
        if(result.needsReview){
          await api.answerCallback(callback.id,'Cart or prices changed. Review the current total.');
          await showCart(api,chat.id,orders,ownerId,customerId);
          return true;
        }
        await api.answerCallback(callback.id,result.duplicate?'Already submitted.':'Order submitted.');
        if(result.duplicate) {
          await api.sendMessage(chat.id,'That checkout was already submitted as order '+result.id+'. Use /myorders to check its status.');
        } else {
          await api.sendMessage(chat.id,'Order '+result.id+' submitted. Total '+dollars(result.totalCents??0)+'. Your items are reserved for '+orders.expiryMinutes+' minutes while the business reviews the order. Use /myorders to check status.');
          await api.sendMessage(ownerId,'NEW CUSTOMER ORDER\n'+result.id+'\nCustomer: '+clean(name)+'\nTotal: '+dollars(result.totalCents??0),kb([[{text:'Review order',callback_data:'o:'+result.id}]]));
        }
      } else if(data.startsWith('cremove:')){
        await orders.remove(ownerId,customerId,data.slice(8),String(update.update_id));
        await api.answerCallback(callback.id,'Removed.');
        await showCart(api,chat.id,orders,ownerId,customerId);
      } else {
        await api.answerCallback(callback.id,'Unknown action.');
      }
      return true;
    }
    const text=String(message?.text??'').trim();
    if(!text) return true;
    const command=text.split(/\s+/)[0].split('@')[0].toLowerCase();
    if(command==='/start'||command==='/shop'||command==='/menu'){
      await api.sendMessage(chat.id,'Welcome. Browse the current catalog, add products to your cart, then submit your order for owner approval.',kb([[{text:'Browse products',callback_data:'cshop'}],[{text:'View cart',callback_data:'ccart'}]]));
    } else if(command==='/cart') await showCart(api,chat.id,orders,ownerId,customerId);
    else if(command==='/myorders'){
      await showCustomerOrders(api,chat.id,orders,ownerId,customerId);
    } else if(command==='/cancelorder'){
      const id=text.slice(command.length).trim();
      if(!id) throw new BuildaError('Syntax: /cancelorder Order-ID');
      await api.sendMessage(chat.id,'Confirm cancellation of order '+id+'? This will release its reserved inventory.',kb([
        [{text:'Confirm cancellation',callback_data:'cocancel:'+id}],
        [{text:'Keep order',callback_data:'corder:'+id}],
      ]));
    } else if(command==='/help'){
      await api.sendMessage(chat.id,'/shop — browse products\n/cart — review your cart\n/myorders — check order status\n/cancelorder Order-ID — cancel an active order');
    }else {
      await api.sendMessage(chat.id,'Use /shop to browse, /cart to review your cart, /myorders to check order status, or /cancelorder Order-ID to cancel an active order.');
    }
    return true;
  } catch(error) {
    if(callback) await api.answerCallback(callback.id,'Unable to complete.').catch(()=>{});
    await api.sendMessage(chat.id,error instanceof Error?error.message:'Unable to process that request.').catch(()=>{});
    return true;
  }
}

const SHOP_PAGE_SIZE = 30;

function pageNumber(value, totalPages) {
  const page = Number(value);
  if (!Number.isSafeInteger(page) || page < 1 || page > totalPages) {
    throw new BuildaError('That catalog page does not exist. Refresh the shop and try again.');
  }
  return page;
}

async function showCustomerOrders(api,chatId,orders,ownerId,customerId){
  const rows=await orders.list(ownerId,customerId);
  const buttons=rows.map(x=>[{text:x.id.slice(0,8)+' · '+x.status+' · '+dollars(x.total_cents),callback_data:'corder:'+x.id}]);
  await api.sendMessage(chatId,rows.length?'YOUR ORDERS\nSelect an order to inspect its status and items.':'No orders yet.',kb(buttons));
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
    rows.push([{text:'View cart',callback_data:'ccart'}]);
    await api.sendMessage(chatId,categories.length?'PRODUCT CATEGORIES'+(totalPages>1?'\nPage '+currentPage+' of '+totalPages:'')+'\nChoose a category to browse.':'No products are currently published for ordering.',kb(rows));
    return;
  }
  const shown=items.filter(x=>x.categoryId===categoryId);
  if(!shown.length){await api.sendMessage(chatId,'No available products in this category.',kb([[{text:'Back to categories',callback_data:'cshop'}],[{text:'View cart',callback_data:'ccart'}]]));return;}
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
  await api.sendMessage(chatId,'AVAILABLE PRODUCTS — '+clean(shown[0].category)+(totalPages>1?'\nPage '+currentPage+' of '+totalPages:'')+'\nSelect a product to view its details and selling units.',kb(rows));
}
async function showProduct(api,chatId,orders,ownerId,productId,productPage=1,categoryPage=1){
  const items=(await orders.catalog(ownerId)).filter(x=>x.id===productId);
  if(!items.length){await api.sendMessage(chatId,'This product is no longer available.');return;}
  const product=items[0];
  const text='PRODUCT\n'+clean(product.name)+'\nCategory: '+clean(product.category)+'\n\nAvailable selling units and prices:';
  const rows=items.map(x=>[{text:'Add 1 '+x.unit+' · $'+x.price,callback_data:'cadd:'+x.id+':'+x.unit}]);
  await api.sendMessage(chatId,text,kb([...rows,[{text:'Back to products',callback_data:'cshop:c:'+product.categoryId+':'+productPage+':'+categoryPage}],[{text:'View cart',callback_data:'ccart'}]]));
}
async function showCart(api,chatId,orders,ownerId,customerId){
  const cart=await orders.cart(ownerId,customerId);
  if(!cart.length){await api.sendMessage(chatId,'Your cart is empty.',kb([[{text:'Browse products',callback_data:'cshop'}]]));return;}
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
  const hasUnavailable=lines.some(line=>!line.p||!line.quote);
  const text='YOUR CART\n'+lines.map(({x,p,quote})=>{
    if(!p||!quote) return clean(p?.name??'Unavailable product')+' — '+x.quantity+' '+x.unit+' — price or availability changed';
    return clean(p.name)+' — '+x.quantity+' '+x.unit+' — '+dollars(quote.totalCents)+
      (quote.discountPercent>0?' ('+quote.discountPercent+'% quantity discount)':'');
  }).join('\n')+'\n\n'+(hasUnavailable?'Review unavailable items before submitting.':'Estimated total: '+dollars(totalCents))+'\nPrices and availability are revalidated at checkout.';
  const rows=lines.flatMap(({x,p})=>[
    [{text:'−',callback_data:'cdec:'+x.product_id},{text:'+',callback_data:'cinc:'+x.product_id+':'+x.unit},{text:'Remove '+clean(p?.name??x.product_id).slice(0,35),callback_data:'cremove:'+x.product_id}],
  ]);
  if(!hasUnavailable && totalCents>0){
    const token=checkoutFingerprint(ownerId,customerId,lines.map(({x,quote})=>({
      productId:x.product_id,unit:x.unit,quantity:x.quantity,pricing:quote,
    })),cart[0].generation??'legacy');
    rows.push([{text:'Confirm order · '+dollars(totalCents),callback_data:'ccheckout:'+token}]);
  }
  rows.push([{text:'Continue shopping',callback_data:'cshop'}]);
  await api.sendMessage(chatId,text,kb(rows));
}

export async function handleOwnerOrderUpdate(update,{api,orders,ownerId}) {
  const message=update.message,callback=update.callback_query;
  if(callback){
    const data=String(callback.data??'');
    if(data==='orders'||data.startsWith('orders:')){
      await api.answerCallback(callback.id);
      await showOwnerOrders(api,callback.message.chat.id,orders,ownerId,data.startsWith('orders:')?data.slice(7):null);return true;
    }
    if(data==='orderhistory'||data.startsWith('orderhistory:')){
      await api.answerCallback(callback.id);
      await showOwnerHistory(api,callback.message.chat.id,orders,ownerId,data.startsWith('orderhistory:')?data.slice(13):null);return true;
    }
    if(data.startsWith('o:')){
      const id=data.slice(2),detail=await orders.detail(ownerId,id),o=detail.order;
      const text='ORDER '+o.id+'\nCustomer: '+clean(o.customer_name)+'\nStatus: '+o.status+'\nPayment: '+o.payment_status+'\nTotal: '+dollars(o.total_cents)+'\n'+detail.lines.map(x=>x.product_name+' — '+x.quantity+' '+x.unit+' — '+dollars(x.line_total_cents)).join('\n');
      const rows=[];
      if(o.status==='pending') rows.push([{text:'Accept',callback_data:'oa:'+id+':accepted'},{text:'Decline',callback_data:'oa:'+id+':declined'}]);
      if(o.status==='accepted') rows.push([{text:'Start processing',callback_data:'oa:'+id+':processing'},{text:'Cancel',callback_data:'oa:'+id+':cancelled'}]);
      if(o.status==='processing') rows.push([{text:'Mark ready',callback_data:'oa:'+id+':ready'},{text:'Cancel',callback_data:'oa:'+id+':cancelled'}]);
      if(o.status==='ready') rows.push([{text:'Complete fulfillment',callback_data:'of:'+id},{text:'Cancel',callback_data:'oa:'+id+':cancelled'}]);
      rows.push([{text:'Back to orders',callback_data:'orders'}]);
      await api.answerCallback(callback.id);
      await api.sendMessage(callback.message.chat.id,text,kb(rows));return true;
    }
    if(data.startsWith('oa:')){
      const [,id,next]=data.split(':');
      const result=await orders.transition(ownerId,id,next,String(update.update_id));
      await api.answerCallback(callback.id,result.duplicate?'Already processed.':'Order updated: '+next);
      if(!result.duplicate) {
        const detail=await orders.detail(ownerId,id);
        await api.sendMessage(detail.order.customer_id,'Your order '+id+' is now '+next+'.'+(['declined','cancelled'].includes(next)?' The inventory reservation has been released.':'')).catch(()=>{});
      }
      await showOwnerOrders(api,callback.message.chat.id,orders,ownerId);return true;
    }
    if(data.startsWith('of:')){
      await api.answerCallback(callback.id);
      await api.sendMessage(callback.message.chat.id,'To post this order as a fully settled sale, send:\n/orderfulfill '+data.slice(3)+' | Business cash account | pickup | cash received\nUse delivery instead of pickup when applicable. If using customer credit, append | Credit-ID | credit applied. Cash plus credit must equal the order total.');
      return true;
    }
  }
  if(message?.text&&String(message.from?.id)===String(ownerId)){
    const command=message.text.trim().split(/\s+/)[0].split('@')[0].toLowerCase();
    if(command==='/orders'){
      await orders.expire(ownerId);
      await showOwnerOrders(api,message.chat.id,orders,ownerId);return true;
    }
    if(command==='/orderhistory'){
      await showOwnerHistory(api,message.chat.id,orders,ownerId);return true;
    }
    if(command==='/orderfulfill'){
      const args=message.text.trim().slice('/orderfulfill'.length).trim().split('|').map(x=>x.trim());
      if(![4,6].includes(args.length)||args.slice(0,4).some(x=>!x)||(args.length===6&&(!args[4]||!args[5]))) throw new BuildaError('Syntax: /orderfulfill Order-ID | business cash account | pickup or delivery | cash received | Credit-ID (optional) | credit applied (optional)');
      if(!['pickup','delivery'].includes(args[2].toLowerCase())) throw new BuildaError('Choose pickup or delivery.');
      const result=await orders.fulfill(ownerId,args[0],{account:args[1],method:args[2].toLowerCase(),cashReceived:args[3],creditId:args[4]==='none'?'':(args[4]??''),creditApplied:args[5]??'0',requestKey:'fulfill:'+args[0]});
      await api.sendMessage(message.chat.id,result.duplicate?'This order was already fulfilled.':'Order fulfilled. '+result.sales.length+' sale line(s) recorded and fully settled.');
      if(!result.duplicate) {
        const detail=await orders.detail(ownerId,args[0]);
        await api.sendMessage(detail.order.customer_id,'Your order '+args[0]+' has been completed. Payment and fulfillment are recorded.').catch(()=>{});
      }
      return true;
    }
  }
  return false;
}
async function showOwnerHistory(api,chatId,orders,ownerId,after=null){
  const rows=await orders.list(ownerId,null,{paged:true,after});
  const page=rows.slice(0,30);
  const buttons=page.map(x=>[{text:clean(x.customer_name).slice(0,24)+' · '+x.status+' · '+dollars(x.total_cents),callback_data:'o:'+x.id}]);
  if(rows.length>30)buttons.push([{text:'Next',callback_data:'orderhistory:'+page.at(-1).id}]);
  if(after)buttons.push([{text:'First page',callback_data:'orderhistory'}]);
  await api.sendMessage(chatId,page.length?'ORDER HISTORY\nSelect an order to inspect its saved lines and payment status.':'No orders on this page.',kb([...buttons,[{text:'Back to inbox',callback_data:'orders'}]]));
}
async function showOwnerOrders(api,chatId,orders,ownerId,after=null){
  await orders.expire(ownerId);
  const rows=await orders.list(ownerId,null,{activeOnly:true,after});
  const page=rows.slice(0,30);
  const buttons=page.map(x=>[{text:clean(x.customer_name).slice(0,24)+' · '+x.status+' · '+dollars(x.total_cents),callback_data:'o:'+x.id}]);
  if(rows.length>30)buttons.push([{text:'Next',callback_data:'orders:'+page.at(-1).id}]);
  await api.sendMessage(chatId,page.length?'ORDER INBOX\nSelect an active order to review.':'No active orders on this page.',kb([...buttons,[{text:after?'First page':'Refresh',callback_data:'orders'},{text:'Order history',callback_data:'orderhistory'}]]));
}
