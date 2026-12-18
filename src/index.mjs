import { loadConfig } from './config.mjs';
import { createPool, PostgresStore } from './store/postgres.mjs';
import { TelegramApi } from './telegram.mjs';
import { runBot } from './app.mjs';
import { OrderService } from './order-service.mjs';

const config = loadConfig();
const pool = await createPool(config.databaseUrl);
const store = new PostgresStore(pool, config.key);
const orders = new OrderService(store, { expiryMinutes: config.orderExpiryMinutes });
const api = new TelegramApi(config.token);
const lockClient = await pool.connect();
let stopping = false;
const controller = new AbortController();

try {
  await store.migrate();
  await orders.migrate();
  const lock = await lockClient.query("SELECT pg_try_advisory_lock(hashtext('builda-telegram-poller')) AS locked");
  if (!lock.rows[0].locked) throw new Error('Another Builda polling worker already holds the PostgreSQL advisory lock.');
  const stop = () => {
    if (stopping) return;
    stopping = true;
    controller.abort();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  await runBot({ api, store, orders, ownerId: config.ownerId, signal: controller.signal });
} finally {
  await lockClient.query("SELECT pg_advisory_unlock(hashtext('builda-telegram-poller'))").catch(() => {});
  lockClient.release();
  await pool.end();
}
