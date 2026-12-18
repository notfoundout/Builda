# Cloudflare Workers + Neon PostgreSQL deployment

Builda's Cloudflare runtime uses Telegram webhooks and keeps the existing PostgreSQL event ledger. It does not use D1 and does not run the polling loop. The existing EthioDeploy polling entry point remains available.

## Architecture

- Cloudflare Worker receives Telegram updates at `POST /telegram`.
- A Cloudflare Cron Trigger runs every minute to expire pending orders and notify the customer and owner; the database lock makes overlapping expiry checks safe.
- Telegram's `X-Telegram-Bot-Api-Secret-Token` header authenticates webhook requests.
- The Worker reuses the existing `handleUpdate`, command handlers, ledger reducer, encryption and PostgreSQL store.
- Cloudflare Hyperdrive connects the Worker to Neon PostgreSQL.
- The existing PostgreSQL schema and append-only event history remain authoritative.

## Required accounts and resources

1. A Cloudflare account with Workers enabled.
2. A Neon PostgreSQL project and database.
3. A Hyperdrive configuration pointing to the Neon connection string. Use Neon’s direct (unpooled) connection string for Hyperdrive and keep its password private.
4. A Telegram bot token and the owner's numeric Telegram ID.

Do not point Cloudflare at the production database until a staging deployment and backup/restore test have passed. Use a separate Neon database and a separate Telegram bot token for staging.

## Configure Cloudflare

1. In Neon, create a dedicated database role for Hyperdrive. In Connection Details, select the intended branch/database/role, choose the psql connection string, and turn connection pooling off. Create a Hyperdrive configuration in Cloudflare using that direct Neon connection string. Copy its Hyperdrive ID.
2. Replace `REPLACE_WITH_HYPERDRIVE_ID` in `wrangler.toml` with that ID.
3. Connect this repository to Cloudflare Workers Builds, or deploy with Wrangler from a local checkout.
4. Set the Worker secrets:
   - `TELEGRAM_BOT_TOKEN`
   - `BUILDA_OWNER_TELEGRAM_ID`
   - `BUILDA_LEDGER_KEY` (64 hexadecimal characters; preserve the existing key if migrating an existing ledger)
   - `TELEGRAM_WEBHOOK_SECRET` (1–256 characters using letters, digits, underscore or hyphen)
5. Deploy the Worker. Each authenticated webhook request applies the idempotent PostgreSQL schema migration before processing the update. Hyperdrive manages the underlying connection pool; the Worker opens and closes one short-lived driver pool per invocation.

Never commit secrets or paste them into GitHub issues, pull requests, or chat. Keep `BUILDA_LEDGER_KEY` backed up separately: losing it makes encrypted ledger events unreadable.

## Configure Telegram webhook

After deployment, set Telegram's webhook URL to:

`https://<your-worker-domain>/telegram`

Use the exact same random secret value configured as `TELEGRAM_WEBHOOK_SECRET`. Call Telegram's `setWebhook` method with:
- `url`: the Worker URL above
- `secret_token`: the configured webhook secret
- `allowed_updates`: `["message","callback_query"]`
- `drop_pending_updates`: `false`

Telegram supports a secret-token header for webhook authentication. Do not enable polling at the same time: Telegram does not allow getUpdates polling while a webhook is configured. The existing polling runtime calls `deleteWebhook`, so never run it against the same bot token while Cloudflare is active.

Also call `setMyCommands` with the command list in `src/telegram.mjs`. The Worker does not make Telegram setup calls automatically during ordinary HTTP requests.

## Acceptance tests before production

- Worker root health endpoint returns `{"service":"Builda","status":"ok"}`.
- Requests to `/telegram` without the correct Telegram secret header receive HTTP 401.
- Invalid JSON/update IDs are rejected.
- A valid owner update is processed; non-owner and non-private chats remain rejected by the shared handler.
- Customer catalog, cart, checkout reservations, customer-scoped order history, cancellation confirmation, owner order transitions, expiry release, and settled fulfillment work through the same `OrderService` as the polling runtime.
- Duplicate Telegram updates do not create duplicate ledger events.
- Credit issuance, adjustments, mixed cash/credit settlement, order stamps, reward review/approval/redemption and correction exceptions behave identically to the polling deployment.
- A full PostgreSQL backup is restored into a separate staging database and checked for ledger, cart, order, reservation and idempotency-table integrity. Separately, the encrypted `/backup` + `/restore` ledger-only path is tested against an empty ledger; it does not restore operational order tables. Compare ledger revision, stock, active reservations, order states and financial report totals.
- Restart/redeploy the Worker and verify the ledger remains readable and appendable.

## Rollback

To return to the polling deployment, first remove the Telegram webhook with `deleteWebhook` while preserving pending updates, then start exactly one polling worker against the intended PostgreSQL database. Never run polling and webhook delivery concurrently for the same bot token. Keep the same database and ledger key during rollback.

## Deployment boundary

Repository configuration does not create Cloudflare or Neon accounts, provision a database, create Hyperdrive, enter secrets, or configure Telegram. Those authenticated account actions must be completed in the provider dashboards. Do not treat a successful GitHub build as proof of a live Telegram deployment.

## Connection and migration notes

Use the Neon direct connection string when creating Cloudflare Hyperdrive. Hyperdrive provides Worker-side connection pooling; the repository migration uses a transaction-scoped advisory lock to serialize concurrent schema creation. Keep administrative backup and restore operations on a direct PostgreSQL connection where required. See [Cloudflare's Neon integration guidance](https://developers.cloudflare.com/workers/databases/third-party-integrations/neon/) and [Neon's connection pooling guidance](https://neon.com/docs/connect/connection-pooling).

The repository does not contain live account credentials or a Hyperdrive ID. Replace the placeholder in `wrangler.toml`, configure secrets in the provider dashboard, and complete staging backup/restore before production.
