import { isOwnerMoneyRoute, ownerMoneyPage } from './owner-money.mjs';
import { takeHomeDashboard } from './take-home-dashboard.mjs';
import { takeHomeTrackingWorkflows } from './take-home-tracking.mjs';
import { customerAliasWorkflows } from './customer-alias-workflows.mjs';
import { handleCustomerIdentity, handleOwnerIdentity } from './identity-telegram.mjs';
import { executeText, executeCallback, mainMenu } from './commands.mjs';
import { ownerHomeText } from './owner-navigation.mjs';
import { handleAccountingUpdate, dismissAccountingText } from './accounting-telegram.mjs';
import { handleMonthUpdate, dismissMonthText } from './month-telegram.mjs';
import { recoverOwnerDashboard, showOwnerDashboard } from './owner-dashboard.mjs';
import { createGuidedWorkflows, dismissGuidedFocus } from './guided-workflows.mjs';
import { catalogWorkflows } from './catalog-workflows.mjs';
import { catalogOrganizationWorkflows } from './catalog-organization-workflows.mjs';
import { customerCatalogPages } from './catalog-presentation.mjs';
import { financeWorkflows } from './finance-workflows.mjs';
import { routineWorkflows } from './routine-workflows.mjs';
import { operationsWorkflows } from './operations-workflows.mjs';
import { handleOwnerSupport } from './owner-support.mjs';
import { dayAt, BuildaError } from '../builda-engine.mjs';
import { handleCustomerOrderUpdate, handleOwnerOrderUpdate } from './order-telegram.mjs';

const handleGuidedUpdate=createGuidedWorkflows([...catalogWorkflows,...catalogOrganizationWorkflows,...financeWorkflows,...operationsWorkflows,...customerAliasWorkflows,...routineWorkflows,...takeHomeTrackingWorkflows]);
const legacyGuides={
  categoryaddhelp:'category-create',productaddhelp:'product-create',productcategory:'product-create',
  categoryfieldshelp:'category-edit-field',categoryarchiveid:'category-archive',categoryrestoreid:'category-restore',
  productedithelp:'product-classify',productarchiveid:'product-archive',productrestoreid:'product-restore',
  pricehelp:'product-price',discounthelp:'discount-set',decisionhelp:'finance-decision',
};
function workflowRoute(raw){
  const [key,seed]=String(raw??'').split(' ');
  if(!Object.hasOwn(legacyGuides,key))return raw;
  const route='gw:o:'+legacyGuides[key];
  return /^[\da-f-]{36}$/i.test(seed??'')&&(route.length+1+seed.length)<=64?route+':'+seed:route;
}
function safeCallbackApi(api,callback){
  if(!callback)return api;
  const scoped=Object.create(api);
  let done=false;
  scoped.answerCallback=(id,text)=>{
    if(!done){done=true;Promise.resolve().then(()=>api.answerCallback(id,text)).catch(()=>{});}
    return Promise.resolve();
  };
  return scoped;
}
const ownerMessage = 'This bot is private and restricted to its configured owner.';
const helpError = 'That action could not be verified. Check Financial activity before trying to record it again.';

const restoreAction = /^ledgerrestore:(confirm|cancel):([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;
const keepOwnerInput = Symbol('keepOwnerInput');
const maxRestoreBytes = 16 * 1024 * 1024;
const restoreError = 'Restore could not be completed. No unverified backup can be applied. Check the ledger before trying again.';

const largeLedgerBackup = 'This ledger is too large for Telegram recovery. Use the full encrypted database backup and restore guide (docs/BACKUP-AND-RESTORE.md) instead; no ledger file was sent.';
async function sendLedgerBackup(api, store, ownerId, chatId) {
  const backup = JSON.stringify(await store.backup(ownerId));
  if (new TextEncoder().encode(backup).length > maxRestoreBytes) return false;
  await api.sendDocument(chatId, `builda-backup-${new Date().toISOString().slice(0,10)}.json`, backup);
  return true;
}

async function showRestoreResult(api, chat, callback, text) {
  try { await api.editMessage(chat.id, callback.message.message_id, text, { inline_keyboard: [] }); }
  catch (error) {
    if (error?.editOutcome === 'missing-target') await api.sendMessage(chat.id,text).catch(()=>{});
  }
}

export async function handleUpdate(update, config) {
  const api=safeCallbackApi(config.api,update.callback_query);
  const input=update.message;
  const ownerInput=input?.chat?.type==='private'&&
    String(input.chat.id)===String(config.ownerId)&&String(input.from?.id)===String(config.ownerId);
  try {
    const result=await dispatchUpdate(update,{...config,api});
    // Delete only the exact incoming owner message, never a bot reply or an
    // entire chat. Cleanup follows processing and is not a ledger dependency.
    const id=Number(input?.message_id);
    if(ownerInput&&result!==keepOwnerInput&&Number.isSafeInteger(id)&&id>0&&typeof api.deleteMessage==='function'){
      try { await api.deleteMessage(input.chat.id,id); } catch { /* Telegram may reject deletion. */ }
    }
  } catch {
    const actor=input?.from??update.callback_query?.from;
    const chat=input?.chat??update.callback_query?.message?.chat;
    if(chat?.type==='private'&&String(chat.id)===String(config.ownerId)&&String(actor?.id)===String(config.ownerId)){
      if(update.callback_query)void api.answerCallback(update.callback_query.id,'Open Builda to try again.').catch(()=>{});
      await showOwnerDashboard({
        api,store:config.store,ownerId:config.ownerId,chat,source:null,text:helpError,keyboard:mainMenu,
      }).catch(()=>{});
    }
  }
}
async function dispatchUpdate(update, { api, store, orders, ownerId }) {
  const message = update.message;
  const callback = update.callback_query;
  const actor = message?.from ?? callback?.from;
  const chat = message?.chat ?? callback?.message?.chat;
  if (!actor || !chat) return;
  if (chat.type !== 'private' || String(chat.id) !== String(actor.id)) return;
  if (String(actor.id) !== String(ownerId)) {
    if(await handleCustomerIdentity(update,{api,store,ownerId}))return;
    await handleCustomerOrderUpdate(update, { api, orders, ownerId });
    return;
  }
  if(callback){
    const raw=String(callback.data??'');
    if(!raw.startsWith('aw:')&&!raw.startsWith('ac:')&&raw!=='acct')await dismissAccountingText(store,ownerId);
    if(!raw.startsWith('gw:'))await dismissGuidedFocus(store,ownerId);
    if(!raw.startsWith('mo:')&&!raw.startsWith('mp:')&&raw!=='monthly')await dismissMonthText(store,ownerId);
  }else if(typeof message?.text==='string'&&message.text.trimStart().startsWith('/')){
    await dismissAccountingText(store,ownerId);
    await dismissGuidedFocus(store,ownerId);
    await dismissMonthText(store,ownerId);
  }
  if (callback && await recoverOwnerDashboard({ api, store, ownerId, callback, mainMenu })) return;
  if (callback && await handleOwnerSupport({api,store,orders,ownerId,callback,mainMenu})) return;
  const renderDashboard = (text, keyboard = mainMenu, source = null) =>
    showOwnerDashboard({ api, store, ownerId, chat, source, text, keyboard });
  // The owner may have cleared Telegram history only on their device. An
  // ordinary edit can then succeed on Telegram's side without showing it again.
  // This explicit recovery entry point replaces only the tracked dashboard.
  if (message && /^\/recover$/i.test(String(message.text ?? '').trim())) {
    await showOwnerDashboard({
      api,store,ownerId,chat,source:null,text:ownerHomeText,keyboard:mainMenu,replace:true,
    });
    return;
  }
  const restore = callback && restoreAction.exec(String(callback.data ?? ''));
  if (restore) {
    await api.answerCallback(callback.id).catch(()=>{});
    const [,action,token] = restore;
    let outcome;
    try {
      if (action === 'cancel') {
        outcome = await store.cancelRestore(ownerId,token) ? 'Restore canceled. No ledger entries changed.' : 'This restore preview is no longer current.';
      } else {
        const result = await store.confirmRestore(ownerId,token);
        outcome = result ? `Restore complete. ${result.restored} ledger entries verified and restored.` : 'This restore preview is no longer current. Upload the backup again if needed.';
      }
    } catch {
      outcome = restoreError;
    }
    await showRestoreResult(api,chat,callback,outcome);
    return;
  }
  if (callback && typeof store.ownerDashboard === 'function') {
    const dashboard = await store.ownerDashboard(ownerId);
    if (dashboard.pending || (dashboard.messageId !== null && dashboard.messageId !== Number(callback.message.message_id))) {
      await api.answerCallback(callback.id, 'This menu is no longer current. Open the owner menu again.').catch(() => {});
      if(!dashboard.pending&&typeof api.editMessage==='function')
        await api.editMessage(chat.id,callback.message.message_id,'This menu is out of date.',{inline_keyboard:[[{text:'Open Builda',callback_data:'owner:open'}]]}).catch(()=>{});
      return;
    }
  }
  const renderWorkflow = (text, keyboard) => renderDashboard(text, keyboard, callback?.message);
  const catalogPreview=callback&&/^co:preview:(\d{1,6})$/.exec(callback.data??'');
  if(catalogPreview&&typeof orders?.catalogLayout==='function'){
    await api.answerCallback(callback.id);
    const pages=customerCatalogPages(await orders.catalogLayout(ownerId));
    const page=Math.min(Number(catalogPreview[1]),Math.max(0,pages.length-1));
    const b=(text,callback_data)=>({text,callback_data});
    const nav=[...(page>0?[b('Previous','co:preview:'+(page-1))]:[]),...(page+1<pages.length?[b('Next','co:preview:'+(page+1))]:[])];
    await renderWorkflow('Customer catalog preview'+(pages.length>1?' · '+(page+1)+' of '+pages.length:'')+'\n\n'+(pages[page]||'There are no visible, orderable entries.'),{
      inline_keyboard:[...(nav.length?[nav]:[]),[b('Back','gw:s:catalog-org'),b('Home','menu')]],
    });
    return;
  }
  if(callback&&isOwnerMoneyRoute(callback.data)){
    await api.answerCallback(callback.id);
    const {state}=await store.state(ownerId,dayAt(Date.now()));
    const result=ownerMoneyPage(callback.data,state);
    await renderWorkflow(result.text,result.keyboard);
    return;
  }
  if(callback?.data==='take-home:path'&&store.pool){
    await api.answerCallback(callback.id);
    const today=dayAt(Date.now());
    const {state,rows}=await store.state(ownerId,today);
    const result=takeHomeDashboard(state,rows,today);
    await renderWorkflow(result.text,result.keyboard);
    return;
  }
  if(callback&&await handleOwnerIdentity(callback,{api,store,ownerId,render:renderWorkflow}))return;
  const guided=callback?{...update,callback_query:{...callback,data:workflowRoute(callback.data)}}:update;
  if(store.pool&&await handleGuidedUpdate(guided,{api,store,orders,ownerId,render:renderWorkflow}))return;
  const renderOrder = (text, keyboard) => {
    const rows = keyboard?.inline_keyboard ?? [];
    const orderMenu = { inline_keyboard: rows.flat().some(b=>b.callback_data==='menu')?rows:[...rows,[{text:'Home',callback_data:'menu'}]] };
    return renderDashboard(text,orderMenu,callback?.message);
  };
  if (await handleOwnerOrderUpdate(update, { api, orders, ownerId,
    renderOwner: typeof store.ownerDashboard === 'function' ? renderOrder : null,
  })) return;

  if (await handleMonthUpdate(update, {api, store, ownerId, render:renderWorkflow})) return;
  if (await handleAccountingUpdate(update, {api, store, ownerId, render:renderWorkflow})) return;

  if (callback) {
    // Telegram acknowledgement must not be a prerequisite for the update itself.
    await api.answerCallback(callback.id);
    try {
      const result = await executeCallback(callback.data, {
        store, orders, ownerId, updateId: update.update_id, today: dayAt(Date.now()),
      });
      if (result.action === 'backup') {
        if (!await sendLedgerBackup(api,store,ownerId,chat.id))
          await renderDashboard(largeLedgerBackup,mainMenu,callback.message);
      } else {
        await renderDashboard(result.text, result.keyboard ?? mainMenu, callback.message);
      }
    } catch (error) {
      await renderDashboard(error instanceof BuildaError ? error.message : helpError, mainMenu, callback.message).catch(() => {});
    }
    return;
  }

  if (message.document) {
    try {
      if (Number(message.document.file_size ?? 0) > maxRestoreBytes) throw Error('Restore document too large');
      const raw = await api.downloadFile(message.document.file_id);
      if (new TextEncoder().encode(raw).length > maxRestoreBytes) throw Error('Restore document too large');
      const preview = await store.stageRestore(ownerId,JSON.parse(raw),update.update_id);
      if (!preview) return keepOwnerInput;
      await api.sendMessage(chat.id,`Backup verified: ${preview.records} ledger entries. Nothing has changed. Restore is allowed only into an empty ledger. The preview expires in 15 minutes.`,{
        inline_keyboard: [
          [{text:'Confirm restore',callback_data:'ledgerrestore:confirm:'+preview.token}],
          [{text:'Cancel',callback_data:'ledgerrestore:cancel:'+preview.token}],
        ],
      });
    } catch (error) {
      await api.sendMessage(chat.id, restoreError+' Your upload was kept so you can retry.');
      return keepOwnerInput;
    }
    // A restore preview is temporary. Never delete the original recovery file.
    return keepOwnerInput;
  }

  // Ordinary messages are accepted only by the current armed workflow.
  // An unrelated note must not discard the owner's visible place in the menu.
  if (typeof message.text !== 'string' || !message.text.trimStart().startsWith('/')) return;
  try {
    const result = await executeText(message.text, {
      store, orders, ownerId, updateId: update.update_id, today: dayAt(Date.now()),
    });
    if (result.action === 'backup') {
      if (!await sendLedgerBackup(api,store,ownerId,chat.id))
        await renderDashboard(largeLedgerBackup,mainMenu);
    } else {
      await renderDashboard(result.text, result.keyboard ?? mainMenu);
    }
  } catch (error) {
    const messageText = error instanceof BuildaError ? error.message : helpError;
    await renderDashboard(messageText);
    return keepOwnerInput;
  }
}

function waitForRetry(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      signal?.removeEventListener('abort', abort);
      resolve();
    };
    const timer = setTimeout(done, ms);
    const abort = () => {
      clearTimeout(timer);
      done();
    };
    signal?.addEventListener('abort', abort, { once: true });
  });
}

export async function runBot({ api, store, orders, ownerId, signal }) {
  await api.call('deleteWebhook', { drop_pending_updates: false });
  await api.setCommands(ownerId);
  let offset = 0;
  let nextRestoreSweep = 0;
  while (!signal?.aborted) {
    if (Date.now() >= nextRestoreSweep && typeof store.purgeExpiredRestorePreviews === 'function') {
      nextRestoreSweep = Date.now() + 60_000;
      await store.purgeExpiredRestorePreviews(ownerId).catch(() => {});
    }
    await orders.expire(ownerId).catch(() => []);
    await orders.deliverNotifications(api, ownerId).catch(() => {});
    let updates;
    try {
      updates = await api.getUpdates(offset, 25);
    } catch {
      await waitForRetry(3000, signal);
      continue;
    }
    for (const update of updates) {
      if (signal?.aborted) break;
      offset = Math.max(offset, update.update_id + 1);
      try {
        await handleUpdate(update, { api, store, orders, ownerId });
      } catch {
        // Keep identifiers, message bodies, secrets and exceptions out of logs.
        console.warn('Builda update could not be handled');
      }
    }
  }
}
