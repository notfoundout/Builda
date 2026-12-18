# EthioDeploy production deployment

Builda is a long-running Telegram polling bot, not an HTTP web service. Deploy it as an EthioDeploy **Background Worker**. Do not configure it as a Web Service or add a dummy HTTP server.

## Repository readiness

- Runtime: Node.js 22 or later, declared in `package.json`.
- Start command: `npm start` (runs `node src/index.mjs`).
- Database: managed PostgreSQL; `DATABASE_URL` is read from the environment.
- Startup: `store.migrate()` applies the idempotent SQL schema before polling.
- Process control: SIGINT/SIGTERM aborts polling; the worker releases its PostgreSQL advisory lock and closes the pool.
- Concurrency: only one production worker may poll a given bot/database pair. A PostgreSQL advisory lock prevents a second process from becoming active.
- No HTTP port or health-check route is required for the Background Worker service type.

## Create the production project

1. Sign in to EthioDeploy with the GitHub account that owns `n0tf0und0ut/Builda`.
2. Install the EthioDeploy GitHub App and grant it access to this repository only.
3. Create a new project from `n0tf0und0ut/Builda`, using the protected `main` branch.
4. Set the service type to **Background Worker**.
5. Leave the install/build commands at their Node.js defaults. Set the start command to `npm start` if it is not auto-detected.
6. Add a managed PostgreSQL addon. Use the injected `DATABASE_URL`; do not hardcode a database URL in the repository.
7. Add the environment variables below before starting the worker.
8. Deploy and inspect the build/runtime logs. The process should migrate the database, acquire the advisory lock, call Telegram `deleteWebhook` and `setMyCommands`, then long-poll `getUpdates`.

## Required environment variables

| Variable | Value |
|---|---|
| `TELEGRAM_BOT_TOKEN` | Production token from BotFather |
| `BUILDA_OWNER_TELEGRAM_ID` | Numeric Telegram user ID authorized to use Builda |
| `BUILDA_LEDGER_KEY` | Fresh 32-byte random key encoded as 64 hexadecimal characters |
| `DATABASE_URL` | EthioDeploy-managed PostgreSQL connection string |

Generate the ledger key locally with `openssl rand -hex 32`. Store it only in EthioDeploy's encrypted environment-variable settings and in a separate, secure recovery escrow. Never put it in GitHub, Telegram messages, or the database.

EthioDeploy documents its managed database as private-network accessible without additional SSL options. If the injected internal connection requires a non-TLS connection, set `PGSSLMODE=disable` in the project environment. Otherwise leave `PGSSLMODE` unset; the application defaults to certificate-verified TLS. Do not disable TLS for an internet-accessible database.

## Staging before production

Use a separate EthioDeploy staging project with:
- A separate PostgreSQL database.
- A separate Telegram bot token.
- The same owner Telegram ID only if the staging bot is private to that owner.
- A separate ledger encryption key.
- A non-production branch.

Never run a preview worker against the production database or production bot token. The advisory lock prevents concurrent polling, but it does not make staging data safe to mix with production data.

Acceptance sequence:
1. Deploy staging and confirm the schema migration succeeds.
2. Test owner-only/private-chat enforcement.
3. Create a category with custom fields; add a product and confirm required/optional field validation.
4. Record opening stock and purchases in g, eighth, quarter, half, retail oz, qp, hp and p; verify exact gram balances and package equivalents.
5. Configure unit prices and quantity discounts; quote and record an automatic sale. Change the price afterward and confirm the historical sale snapshot remains unchanged.
6. Archive and restore products and categories; confirm stock, history and reports remain intact and archived items are excluded from replenishment recommendations.
7. Test customer creation, fully cash-settled sales, credit issuance, mixed cash/credit sales, over-application rejection and credit adjustments.
8. Test $99.99/$100.00/$100.01 thresholds, multi-line orders, 10/11/20 stamps, reward approval, issuance, redemption and correction exceptions.
9. Run `/backup` and restore it into a separate empty ledger; this command is ledger-only. Separately run the encrypted full PostgreSQL backup/restore procedure in [Backup and Restore](BACKUP-AND-RESTORE.md) and compare operational records and integrity metrics.
10. Restart the worker and confirm the advisory lock is released/reacquired cleanly. Verify durable notification retries and owner-only failed-notification recovery, reports, customer profiles, credits, loyalty and reward review.
11. Only then connect the production bot token and production database.

## Hosting constraints

EthioDeploy's Background Worker is the correct service type for Telegram long polling; it does not need a web health check. The Free plan's worker can run continuously but consumes its monthly usage quota. Check current plan limits and upgrade if the bot or database exceeds them.

## Deployment status

This repository contains the application-side configuration and instructions. Creating the EthioDeploy project, granting its GitHub App access, entering production secrets, selecting Background Worker, and running a live staging acceptance test require the account owner to perform the authenticated setup in EthioDeploy. Those actions are not represented as completed by a GitHub code change.

## Deployment status clarification

This is the legacy long-polling deployment path. The current preferred deployment specification is [Cloudflare Workers + Neon PostgreSQL](CLOUDFLARE.md), using Telegram webhooks and the existing PostgreSQL ledger. Never run polling and webhook deployments against the same bot token concurrently. EthioDeploy setup is not required for the Cloudflare deployment path.
