export class TelegramApi {
  constructor(token) {
    this.base = `https://api.telegram.org/bot${token}`;
    this.fileBase = `https://api.telegram.org/file/bot${token}`;
  }
  async call(method, body = {}) {
    const response = await fetch(`${this.base}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(25_000),
    });
    const data = await response.json();
    if (!response.ok || !data.ok) {
      const error = new Error(`Telegram API error: ${method}`);
      error.status = Number(data.error_code ?? response.status);
      error.code = 'TELEGRAM_API_ERROR';
      if (method === 'editMessageText' && error.status === 400) {
        const description = String(data.description ?? '');
        if (description.startsWith('Bad Request: message is not modified')) error.editOutcome = 'unchanged';
        if (description === 'Bad Request: message to edit not found') error.editOutcome = 'missing-target';
      }
      throw error;
    }
    return data.result;
  }
  getUpdates(offset, timeout = 25) {
    return this.call('getUpdates', { offset, timeout, allowed_updates: ['message', 'callback_query'] });
  }
  sendMessage(chatId, text, keyboard) {
    return this.call('sendMessage', {
      chat_id: chatId,
      text: String(text).slice(0, 3900),
      ...(keyboard ? { reply_markup: keyboard } : {}),
      disable_web_page_preview: true,
    });
  }
  editMessage(chatId, messageId, text, keyboard) {
    return this.call('editMessageText', {
      chat_id: chatId, message_id: messageId, text: String(text).slice(0, 3900),
      ...(keyboard ? { reply_markup: keyboard } : {}),
      disable_web_page_preview: true,
    });
  }
  answerCallback(callbackId, text = '') {
    return this.call('answerCallbackQuery', { callback_query_id: callbackId, text: text.slice(0, 180) });
  }
  async sendDocument(chatId, filename, content) {
    const form = new FormData();
    form.set('chat_id', String(chatId));
    form.set('document', new Blob([content], { type: 'application/json' }), filename);
    const response = await fetch(`${this.base}/sendDocument`, { method: 'POST', body: form });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error('Telegram document upload failed.');
    return data.result;
  }
  async downloadFile(fileId) {
    const meta = await this.call('getFile', { file_id: fileId });
    if (!meta.file_path || meta.file_size > 20 * 1024 * 1024) throw new Error('Backup file is missing or exceeds the 20 MB limit.');
    const response = await fetch(`${this.fileBase}/${meta.file_path}`);
    if (!response.ok) throw new Error('Unable to download backup file.');
    return response.text();
  }
  async setCommands(ownerId) {
    const customerCommands = [
      { command: 'start', description: 'Open the customer menu' },
      { command: 'shop', description: 'Browse product categories' },
      { command: 'cart', description: 'Review your cart' },
      { command: 'myorders', description: 'Check your orders' },
      { command: 'cancelorder', description: 'Cancel an active order' },
      { command: 'help', description: 'Ordering help' },
    ];
    const ownerCommands = [
      ...customerCommands,
      { command: 'menu', description: 'Open Builda owner menu' },
      { command: 'orders', description: 'Customer order inbox' },
      { command: 'orderhistory', description: 'Prior customer orders' },
      { command: 'orderfulfill', description: 'Record settled order fulfillment' },
      { command: 'report', description: 'Financial summary' },
      { command: 'stock', description: 'Inventory on hand' },
      { command: 'catalog', description: 'Products and categories' },
      { command: 'categories', description: 'Browse product categories' },
      { command: 'products', description: 'Browse products' },
      { command: 'pricing', description: 'Product prices and revenue options' },
      { command: 'quote', description: 'Calculate a product price' },
      { command: 'categoryadd', description: 'Create a product category' },
      { command: 'categoryfields', description: 'Customize category fields' },
      { command: 'product', description: 'Create a categorized product' },
      { command: 'productedit', description: 'Edit product classification' },
      { command: 'price', description: 'Set a product unit price' },
      { command: 'discount', description: 'Set a quantity discount' },
      { command: 'recommend', description: 'Business recommendations' },
      { command: 'customers', description: 'Customer records' },
      { command: 'creditbalance', description: 'Customer credit balances' },
      { command: 'loyalty', description: 'Loyalty stamps and rewards' },
      { command: 'rewardreview', description: 'Review reward value economics' },
      { command: 'creditissue', description: 'Issue customer credit' },
      { command: 'creditadjust', description: 'Adjust unused customer credit' },
      { command: 'rewardvalue', description: 'Approve fixed reward value' },
      { command: 'rewardissue', description: 'Issue earned reward credit' },
      { command: 'loyaltyadjust', description: 'Acknowledge loyalty exception' },
      { command: 'orderclose', description: 'Close a multi-line order' },
      { command: 'history', description: 'Recent ledger entries' },
      { command: 'backup', description: 'Encrypted ledger backup' },
      { command: 'restore', description: 'Restore encrypted ledger backup' },
    ];
    await this.call('setMyCommands', { commands: customerCommands, scope: { type: 'default' } });
    await this.call('setMyCommands', { commands: ownerCommands, scope: { type: 'chat', chat_id: ownerId } });
  }
}
