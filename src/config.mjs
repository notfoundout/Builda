export function loadConfig(env = process.env) {
  const required = (key) => {
    const value = env[key]?.trim();
    if (!value) throw new Error(`Missing required environment variable: ${key}`);
    return value;
  };
  const ownerId = required('BUILDA_OWNER_TELEGRAM_ID');
  if (!/^\d{1,20}$/.test(ownerId)) throw new Error('BUILDA_OWNER_TELEGRAM_ID must be a numeric Telegram user ID.');
  const token = required('TELEGRAM_BOT_TOKEN');
  if (!/^\d{6,}:[A-Za-z0-9_-]{20,}$/.test(token)) throw new Error('TELEGRAM_BOT_TOKEN has an invalid format.');
  const key = required('BUILDA_LEDGER_KEY');
  if (!/^[a-f0-9]{64}$/i.test(key)) throw new Error('BUILDA_LEDGER_KEY must be 32 bytes encoded as 64 hexadecimal characters.');
  const databaseUrl = required('DATABASE_URL');
  let parsed;
  try { parsed = new URL(databaseUrl); } catch { throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL.'); }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) throw new Error('DATABASE_URL must use the PostgreSQL protocol.');
  const rawExpiry=env.BUILDA_ORDER_EXPIRY_MINUTES?.trim() || '30';
  if(!/^\d+$/.test(rawExpiry)||Number(rawExpiry)<5||Number(rawExpiry)>1440) throw new Error('BUILDA_ORDER_EXPIRY_MINUTES must be an integer from 5 to 1440.');
  return { ownerId, token, key, databaseUrl, orderExpiryMinutes:Number(rawExpiry) };
}
