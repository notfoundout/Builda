# Local operation and release

## Required secrets

- `TELEGRAM_BOT_TOKEN`: token from BotFather.
- `BUILDA_OWNER_TELEGRAM_ID`: numeric Telegram user ID authorized to use the bot.
- `BUILDA_LEDGER_KEY`: 32 random bytes encoded as 64 hex characters.
- `DATABASE_URL`: managed PostgreSQL connection string from the host.
- `BUILDA_BACKUP_KEY`: separate 32-byte/64-hex key required only for complete encrypted PostgreSQL backups and restores. Keep it separate from the ledger key.

Generate an encryption key with:

```sh
openssl rand -hex 32
```

Never rotate `BUILDA_LEDGER_KEY` without a tested decrypt-and-re-encrypt migration. Losing it makes encrypted ledger records and backups unreadable.

## Local setup

```sh
cp .env.example .env
npm install
npm test
npm start
```

For local development and the legacy polling worker, `DATABASE_URL` is a PostgreSQL connection string. For the Cloudflare runtime, the Worker connects through the `HYPERDRIVE` binding configured in `wrangler.toml`; do not also set a second direct database URL in Worker variables. Leave PostgreSQL TLS verification enabled unless a trusted private host explicitly requires otherwise. The current preferred deployment is [Cloudflare Workers + Neon PostgreSQL](CLOUDFLARE.md); [EthioDeploy](ETHIODEPLOY.md) documents the legacy polling path.

## Telegram behavior

The legacy polling runtime uses long polling and removes any configured webhook on startup. The Cloudflare runtime uses Telegram webhooks. These transports are mutually exclusive for a bot token: never run polling while the webhook is configured. A PostgreSQL advisory lock prevents two polling workers from running simultaneously; the Cloudflare webhook handler uses request idempotency and PostgreSQL transaction locks.

Only a private chat whose sender and chat ID both match `BUILDA_OWNER_TELEGRAM_ID` is accepted. Do not add group support.

## Backup and restore

The Telegram `/backup` and `/restore` commands remain **ledger-only**. They preserve encrypted ledger events and sequence but do not preserve carts, orders, order-line snapshots, reservations, callback idempotency, or notification state. They are not a complete application backup.

For complete recovery, use the encrypted PostgreSQL-native backup utility in [Backup and Restore](BACKUP-AND-RESTORE.md). It takes a consistent `pg_dump` snapshot, encrypts the full custom-format archive with AES-256-GCM, authenticates a manifest, and verifies schema versions, table counts, ledger revision, inventory, lots, reservations, orders, customer balances, credit/loyalty liabilities, idempotency state, notification state, and financial summary after restoring into a separate empty database. It refuses to overwrite existing backup artifacts or a non-empty restore target.

Required full-backup secrets: the exact existing `BUILDA_LEDGER_KEY` and a separate `BUILDA_BACKUP_KEY`. Escrow both independently; never store them in the repository or manifest. Install `pg_dump` and `pg_restore` compatible with the source PostgreSQL major version.

Do not run Telegram `/restore` after a full database restore; the full database archive already contains the ledger and operational tables.

## Release gates

Do not deploy until:
1. All CI domain and PostgreSQL integration tests pass.
2. A real private Telegram bot is tested with the configured owner account.
3. A complete encrypted PostgreSQL backup is restored into a separate empty staging database and all integrity comparisons pass. Separately verify the Telegram ledger-only `/backup` + `/restore` commands.
4. PostgreSQL TLS, backups, retention and restore procedures are confirmed with the hosting provider.
5. The ledger key is stored as a protected secret and independently escrowed.
6. The single-worker lock and shutdown behavior are verified in the target host.
7. Product, customer, sale, purchase, correction, and report flows are accepted by the owner.

A green unit test suite is not a substitute for staging acceptance.

## Preferred production runtime

Use [Cloudflare Workers + Neon PostgreSQL](CLOUDFLARE.md) for the webhook deployment. The Cloudflare runtime uses the existing PostgreSQL event ledger through Hyperdrive and does not use D1. Configure the `HYPERDRIVE` binding and Worker secrets in Cloudflare; the repository cannot provision accounts or enter secrets. The [EthioDeploy Background Worker](ETHIODEPLOY.md) remains a legacy polling option and must not run concurrently with the webhook runtime.

## Recovery procedure

1. Keep `BUILDA_LEDGER_KEY` in a separate encrypted recovery escrow. Losing that exact key makes encrypted ledger events unreadable.
2. For a portable complete recovery, run `node scripts/database-backup.mjs backup <output.dump.enc>` with the existing ledger key and separately escrowed backup key. Restore with `node scripts/database-backup.mjs restore <output.dump.enc>` into a separate empty database. Provider PostgreSQL snapshot/PITR is an additional recovery layer, not a substitute for an application restore drill.
3. Deploy the same application revision and exact existing ledger key against the restored staging database. Do **not** run `/restore` on this database; the full database recovery already includes the ledger.
4. Separately test the `/backup` + `/restore` ledger-only path against a different empty staging database. Verify that the limitation is understood: ledger-only restore does not recreate carts, orders, reservations or callback-idempotency rows.
5. Compare ledger revision, stock quantities and lot provenance, active reservations, order states and line snapshots, carts, customer balances, credit/loyalty liabilities, notification state, cash, receivables, inventory cost and key financial report totals against the full-database source. Exercise a new append, an order lifecycle transition and a fresh backup.
6. Record backup timestamp, source database branch, application commit, ledger revision and key-escrow location in the recovery record. Do not put the key itself in that record. Only point production at a recovered database after staging recovery passes and webhook/polling transport, single-runtime rule and owner identity are confirmed.

Provider backup retention and point-in-time recovery availability depend on the selected Neon plan and configuration; verify those settings in the Neon console. A provider snapshot does not replace the encrypted application export, and the encrypted export does not replace database-level recovery.