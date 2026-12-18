import { executeText, executeCallback, mainMenu } from './commands.mjs';
import { dayAt } from '../builda-engine.mjs';
import { handleCustomerOrderUpdate, handleOwnerOrderUpdate } from './order-telegram.mjs';

const ownerMessage = 'This bot is private and restricted to its configured owner.';
const helpError = 'That action could not be verified. Check /history before retrying a financial entry.';

export async function handleUpdate(update, { api, store, orders, ownerId }) {
  const message = update.message;
  const callback = update.callback_query;
  const actor = message?.from ?? callback?.from;
  const chat = message?.chat ?? callback?.message?.chat;
  if (!actor || !chat) return;
  if (chat.type !== 'private' || String(chat.id) !== String(actor.id)) return;
  if (String(actor.id) !== String(ownerId)) {
    await handleCustomerOrderUpdate(update, { api, orders, ownerId });
    return;
  }
  if (await handleOwnerOrderUpdate(update, { api, orders, ownerId })) return;

  if (callback) {
    try {
      const result = await executeCallback(callback.data, {
        store, orders, ownerId, updateId: update.update_id, today: dayAt(Date.now()),
      });
      await api.answerCallback(callback.id);
      if (result.action === 'backup') {
        const backup = await store.backup(ownerId);
        await api.sendDocument(chat.id, `builda-backup-${new Date().toISOString().slice(0,10)}.json`, JSON.stringify(backup));
      } else {
        try {
          await api.editMessage(chat.id, callback.message.message_id, result.text, result.keyboard ?? mainMenu);
        } catch (error) {
          // An unchanged message is already correct. An ambiguous response may
          // have applied the edit; sending again can fork the owner dashboard.
          if (error?.editOutcome !== 'missing-target') return;
          await api.sendMessage(chat.id, result.text, result.keyboard ?? mainMenu).catch(() => {});
        }
      }
    } catch (error) {
      await api.answerCallback(callback.id, 'Unable to complete.').catch(() => {});
      await api.sendMessage(chat.id, error instanceof Error ? error.message : helpError, mainMenu).catch(() => {});
    }
    return;
  }

  if (message.document) {
    try {
      const raw = await api.downloadFile(message.document.file_id);
      const backup = JSON.parse(raw);
      const result = await store.restore(ownerId, backup);
      await api.sendMessage(chat.id, `Restore complete. ${result.restored} ledger entries verified and restored.`, mainMenu);
    } catch (error) {
      await api.sendMessage(chat.id, error instanceof Error ? error.message : helpError, mainMenu);
    }
    return;
  }

  if (typeof message.text !== 'string') return;
  try {
    const result = await executeText(message.text, {
      store, orders, ownerId, updateId: update.update_id, today: dayAt(Date.now()),
    });
    if (result.action === 'backup') {
      const backup = await store.backup(ownerId);
      await api.sendDocument(chat.id, `builda-backup-${new Date().toISOString().slice(0,10)}.json`, JSON.stringify(backup));
    } else {
      await api.sendMessage(chat.id, result.text, result.keyboard ?? mainMenu);
    }
  } catch (error) {
    const messageText = error instanceof Error ? error.message : helpError;
    await api.sendMessage(chat.id, messageText, mainMenu);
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
  while (!signal?.aborted) {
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
        // Never log message bodies, ledger data, tokens, or owner identifiers.
      }
    }
  }
}
