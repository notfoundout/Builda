# Complete PostgreSQL backup and recovery

Builda has two distinct backup mechanisms. They are not interchangeable.

## 1. Encrypted ledger-only export

The Telegram `/backup` and `/restore` commands export and restore only encrypted ledger events for one owner. They do not contain carts, orders, order lines, stock reservations, notification delivery state, or operational idempotency rows. Ledger restore refuses to overwrite a non-empty ledger.

Use this only for ledger-level transfer or recovery into an empty ledger. It is not a complete application recovery.

## 2. Complete encrypted PostgreSQL backup

The complete backup uses PostgreSQL-native `pg_dump` custom-format archives and `pg_restore`. The archive includes the whole Builda database: encrypted ledger events and sequence heads, schema markers, catalog-derived ledger state, carts, cart lines, orders, immutable order-line snapshots, active and historical reservations, cart/order callback idempotency, notification outbox and delivery state, and other application tables present in the database.

The archive is encrypted with AES-256-GCM. A separately authenticated manifest records the PostgreSQL major version, migration versions, ciphertext checksum, table counts, and per-owner integrity fingerprints. The manifest does not contain database credentials, Telegram IDs, customer names, or the encryption keys. Ledger event payloads remain encrypted at rest inside the dump as well.

### Prerequisites

- Node.js 22 or later.
- PostgreSQL client utilities compatible with the source PostgreSQL major version: `pg_dump`, `pg_restore`.
- A reachable PostgreSQL source or target database.
- `DATABASE_URL` for backup or `RESTORE_DATABASE_URL` for restoration.
- `BUILDA_LEDGER_KEY`: the exact 32-byte/64-hex key already used by Builda.
- `BUILDA_BACKUP_KEY`: a separate, randomly generated 32-byte/64-hex backup-encryption key.

Generate a new backup key once and escrow it separately:

```sh
openssl rand -hex 32
```

Do not generate a new key for each backup. Store the key in a protected secret manager and an independently accessible encrypted recovery escrow. Never put either key in the repository, backup manifest, ticket, chat, or application logs. Losing the backup key makes full archives unreadable; losing the ledger key makes encrypted ledger events unreadable after restoration.

### Create a complete backup

```sh
export DATABASE_URL='postgresql://...'
export BUILDA_LEDGER_KEY='64-hex-character-existing-ledger-key'
export BUILDA_BACKUP_KEY='64-hex-character-backup-key'

node scripts/database-backup.mjs backup ./recovery/builda.dump.enc
```

The command writes two files:

- `builda.dump.enc`: encrypted PostgreSQL custom-format archive.
- `builda.dump.enc.manifest.json`: authenticated integrity and compatibility manifest.

Existing output files are never overwritten. The dump is taken using an exported PostgreSQL repeatable-read snapshot. Integrity metrics are collected from that same snapshot, so the manifest and archive describe one consistent database state. The PostgreSQL archive is streamed directly through AES-256-GCM during backup and decrypted directly into `pg_restore` during recovery; no plaintext database archive is written to disk.

### Restore into a separate database

Provision an empty PostgreSQL database on the same major version as the source. Do not point restoration at the source database or at a database containing Builda records.

```sh
export RESTORE_DATABASE_URL='postgresql://.../builda_recovery'
export BUILDA_LEDGER_KEY='64-hex-character-existing-ledger-key'
export BUILDA_BACKUP_KEY='64-hex-character-backup-key'

node scripts/database-backup.mjs restore ./recovery/builda.dump.enc
```

Restoration verifies the manifest authentication, ciphertext checksum, AES-GCM authentication tag, archive readability, source/target database identity, empty target, PostgreSQL major version, and schema migration versions before accepting the restore. `pg_restore` runs with `--single-transaction --exit-on-error`; a failed restore does not leave a partially restored database.

After restoration, Builda recomputes and compares:

- Ledger revision and event sequence integrity.
- Product inventory quantities, inventory dimensions, and carrying-cost state.
- Active stock reservations and their product quantities.
- Order-state counts and immutable operational records.
- Customer balances and loyalty stamp/reward state.
- Customer-credit liability and loyalty reward payable.
- Financial summary totals.
- Application table counts and schema migration versions.

A mismatch is a failed recovery, not a warning to ignore. Do not route a live bot to a restored database until the mismatch is understood and corrected.

### Recovery limitations and operational controls

- Restore requires an empty, separate target database. It does not overwrite or merge existing records.
- Source and target PostgreSQL major versions must match.
- The exact original `BUILDA_LEDGER_KEY` and `BUILDA_BACKUP_KEY` are both required.
- PostgreSQL roles, provider credentials, networking, TLS configuration, and external Telegram/Cloudflare secrets are not database contents. Recreate required access roles and external configuration separately.
- Provider snapshots/PITR remain useful for rapid infrastructure recovery; the encrypted portable archive is an independent recovery layer.
- Keep the manifest beside the encrypted archive. The manifest is authenticated but is not a substitute for retaining the backup key.
- Run restore drills against isolated databases and record the application commit, backup timestamp, database major version, and escrow location. Never record secret values.
- The ledger-only Telegram commands remain available and retain their existing behavior.
