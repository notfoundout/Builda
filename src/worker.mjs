import { handleUpdate } from './app.mjs';
import { createWorkerPool, WorkerPostgresStore } from './store/worker-postgres.mjs';
import { TelegramApi } from './telegram.mjs';
import { OrderService } from './order-service.mjs';

let runtimePromise;

export function orderExpiryMinutes(env) {
  const raw = env.BUILDA_ORDER_EXPIRY_MINUTES?.trim() || '30';
  const value = Number(raw);
  if (!/^[0-9]+$/.test(raw) || !Number.isInteger(value) || value < 5 || value > 1440)
    throw new Error('BUILDA_ORDER_EXPIRY_MINUTES must be an integer from 5 to 1440.');
  return value;
}

export function createWorkerServices(pool, key, expiryMinutes = 30) {
  const store = new WorkerPostgresStore(pool, key);
  const orders = new OrderService(store, { expiryMinutes });
  return { store, orders };
}

export async function notifyExpiredOrders(orders, api, ownerId) {
  const expiredOrders = await orders.expire(ownerId);
  const delivery = await orders.deliverNotifications(api, ownerId);
  return { expired: expiredOrders.length, ...delivery };
}

function required(env, name) {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Missing required Worker secret: ${name}`);
  return value;
}

async function runtime(env) {
  if (!runtimePromise) {
    runtimePromise = (async () => {
      if (!env.HYPERDRIVE?.connectionString) throw new Error('Hyperdrive binding HYPERDRIVE is not configured.');
      const token = required(env, 'TELEGRAM_BOT_TOKEN');
      const ownerId = required(env, 'BUILDA_OWNER_TELEGRAM_ID');
      const key = required(env, 'BUILDA_LEDGER_KEY');
      const webhookSecret = required(env, 'TELEGRAM_WEBHOOK_SECRET');
      const expiryMinutes = orderExpiryMinutes(env);
      if (!/^[0-9]{1,20}$/.test(ownerId)) throw new Error('Invalid BUILDA_OWNER_TELEGRAM_ID.');
      if (!/^[a-f0-9]{64}$/i.test(key)) throw new Error('Invalid BUILDA_LEDGER_KEY.');
      if (!/^[A-Za-z0-9_-]{1,256}$/.test(webhookSecret)) throw new Error('Invalid TELEGRAM_WEBHOOK_SECRET.');
      return { api: new TelegramApi(token), ownerId, key, webhookSecret, expiryMinutes };
    })().catch((error) => {
      runtimePromise = undefined;
      throw error;
    });
  }
  return runtimePromise;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/') {
      return Response.json({ service: 'Builda', status: 'ok' });
    }
    if (request.method !== 'POST' || url.pathname !== '/telegram') {
      return new Response('Not found', { status: 404 });
    }
    const expected = env.TELEGRAM_WEBHOOK_SECRET?.trim();
    if (!expected) return new Response('Webhook is not configured', { status: 503 });
    const supplied = request.headers.get('X-Telegram-Bot-Api-Secret-Token') ?? '';
    if (supplied !== expected) return new Response('Unauthorized', { status: 401 });
    const length = Number(request.headers.get('content-length') ?? 0);
    if (length > 1_000_000) return new Response('Payload too large', { status: 413 });
    let update;
    try {
      update = await request.json();
    } catch {
      return new Response('Invalid JSON', { status: 400 });
    }
    if (!update || !Number.isSafeInteger(update.update_id)) return new Response('Invalid update', { status: 400 });
    try {
      const configured = await runtime(env);
      const pool = await createWorkerPool(env.HYPERDRIVE?.connectionString);
      try {
        const { store, orders } = createWorkerServices(pool, configured.key, configured.expiryMinutes);
        await store.migrate();
        await orders.migrate();
        await handleUpdate(update, { api: configured.api, store, orders, ownerId: configured.ownerId });
        await orders.deliverNotifications(configured.api, configured.ownerId);
      } finally {
        await pool.end();
      }
      return new Response('ok');
    } catch {
      // Return a failure so Telegram retries; never expose secrets or ledger details.
      return new Response('Temporarily unavailable', { status: 500 });
    }
  },
  async scheduled(controller, env, ctx) {
    ctx.waitUntil((async () => {
      const configured = await runtime(env);
      const pool = await createWorkerPool(env.HYPERDRIVE?.connectionString);
      try {
        const { store, orders } = createWorkerServices(pool, configured.key, configured.expiryMinutes);
        await store.migrate();
        await orders.migrate();
        await notifyExpiredOrders(orders, configured.api, configured.ownerId);
      } finally {
        await pool.end();
      }
    })());
  },
};
