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
    });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(`Telegram API error: ${method}`);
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
  setCommands() {
    return this.call('setMyCommands', { commands: [
      { command: 'menu', description: 'Open Builda menu' },
      { command: 'report', description: 'Financial summary' },
      { command: 'stock', description: 'Inventory on hand' },
      { command: 'catalog', description: 'Product categories and prices' },
      { command: 'category', description: 'Create a product category' },
      { command: 'product', description: 'Create a categorized product' },
      { command: 'price', description: 'Set a product measurement price' },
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
      { command: 'help', description: 'Command reference' },
    ] });
  }
}
