# Optional post-deployment acceptance checklist

This checklist is optional operational guidance, not a release gate. Builda does not require a separate staging environment. Automated PostgreSQL CI is the required code-verification path. Run live Telegram smoke tests only after the owner explicitly authorizes deployment. This document does not authorize merging or deployment.

## Prerequisites

- A separate staging Telegram bot and private owner Telegram ID.
- A staging PostgreSQL 16 database with TLS configured and a dedicated database user.
- Node.js 22 and npm.
- `TELEGRAM_BOT_TOKEN`, `BUILDA_OWNER_TELEGRAM_ID`, `BUILDA_LEDGER_KEY`, and `DATABASE_URL`.
- If the authorized deployment uses Cloudflare Workers + Neon: its configured Worker, Neon database, Hyperdrive binding, webhook secret, and Cron Trigger.
- `pg_dump` and `pg_restore` compatible with the database major version.
- A separately escrowed `BUILDA_BACKUP_KEY` for complete backup drills.

## Clean database and migration

1. Create a new empty PostgreSQL 16 database.
2. Run `npm install`, then `npm test` with `TEST_DATABASE_URL` pointing to the disposable database.
3. Start Builda once so both ledger and order-service migrations run.
4. Verify `builda_schema_migrations` and `builda_application_schema_migrations` contain the expected version markers.
5. Restart the process and verify migrations are idempotent.
6. Repeat against a copy of an existing database snapshot. Confirm no existing event, product, customer, order, reservation, or notification record is overwritten.

## Authorization and privacy

- Confirm the configured owner can use the private bot.
- Confirm another Telegram account cannot access owner reports, inventory, supplier terms, customer records, credits, loyalty, backups, or failed-notification details.
- Confirm group and supergroup messages are ignored.
- Confirm a customer can see only their own catalog, cart, and orders.
- Confirm two Telegram users with identical display names retain separate immutable identities and credit balances.

## Telegram navigation and task timing

- Verify the owner main menu and Help menu use inline buttons rather than command-reference dumps.
- Test Back and Cancel from every multi-step workflow, including product/category editing, customer credit, order review, and recommendation detail.
- Test pagination at the first, middle, and last page; return from a product detail screen and confirm the previous list position is preserved.
- Test confirmation prompts for irreversible or financially consequential actions. Declining a confirmation must leave records unchanged.
- Test empty catalog, empty inventory, no customers, empty cart, no orders, no history, and no failed notifications.
- Replay identical callback IDs and Telegram update IDs. Confirm the action is idempotent and the user receives a clear duplicate/already-processed response.
- Interrupt a multi-step interaction, restart the process, and verify the user can return to the main menu without a stuck conversation.
- Verify owner and customer keyboards expose only their permitted actions and that customer order history and credit remain isolated.
- Verify navigation after editing a product returns to the correct product/category context and that archived products cannot be ordered.

Measure five routine tasks with a screen recording and stopwatch: open inventory and find a product; view a product's price; record a stock adjustment; find a customer balance; and review/accept a valid customer order. Run each task three times from the main menu. Record all elapsed times, including Telegram response time, and report median and maximum. A routine task should have a median under 15 seconds without sacrificing confirmation or validation. Record any task that misses the target as a UX acceptance defect; do not hide it by excluding taps or network delays.

## Catalog, inventory, and pricing

- Create and archive categories; confirm historical product classifications remain intact.
- Create and edit products with required and optional attributes.
- Exercise weight inventory in g, eighth, quarter, half, oz, qp, hp, and p.
- Exercise countable inventory with whole-number `unit` quantities, separate from weight.
- Configure unit prices and quantity discounts; change prices after checkout and verify historical order snapshots do not change.
- Record opening stock, supplier purchases, count adjustments, and stock losses.
- Verify FIFO lot depletion/provenance and weighted-average ledger costing reconciliation.
- Verify archived products/categories cannot be ordered or replenished.
- Attempt negative stock and overselling; the database/service layer must reject both.

## Sales, finance, credit, and loyalty

- Record a cash sale and a mixed cash/customer-credit sale.
- Verify financial reports, inventory cost, customer balance, credit liability, and ledger revision.
- Test goodwill and sale-related credit issuance, redemption, insufficient balance, duplicate application, and adjustment.
- Test the $100 loyalty boundary at $99.99, $100.00, and $100.01.
- Test multi-line orders, ten-stamp entitlement creation, unused-stamp carryover, reward approval, activation, and redemption.
- Confirm cancelled/expired orders create no revenue or stamps and completed orders cannot settle or earn rewards twice.
- Reconcile customer-credit and loyalty liabilities to the ledger.

## Customer ordering and reservations

- Add items to a cart and increase quantities up to and beyond available stock.
- Submit multiple customer carts against the same remaining inventory concurrently; only a valid atomic reservation may win.
- Confirm checkout revalidates all lines atomically.
- Exercise owner acceptance, processing, ready, decline, cancellation, and customer cancellation.
- Verify accepted/processing/ready orders retain reservations; cancellation, decline, and expiry release them.
- Fulfill an order once; replay the same callback and restart the worker during processing. Inventory and ledger events must remain single-posted.
- Verify expired reservations, stale carts, order history, customer privacy, and immutable line snapshots.

## Notifications and recovery

- Cause a pending order to expire.
- Confirm expiry, reservation release, and both outbox rows commit together.
- Simulate Telegram 429, 5xx, network failure, and permanent 4xx responses.
- Run two delivery workers concurrently; they must not claim the same notification.
- Restart the process with pending and leased notifications; verify recovery and bounded retries.
- Verify failed notifications appear in the owner-only Notifications screen and can be retried without changing order or ledger state.

## Recommendations and replenishment

- Verify all five 30-day paths: hold, controlled markdown, bundle, liquidation, discontinuation.
- Verify actual costs, realized sales, remaining lot age, incoming stock, supplier lead time and MOQ are used when present.
- Confirm missing bundle composition, liquidation price, supplier terms, demand evidence, and servicing costs remain explicitly unknown.
- Confirm below-cost markdowns disclose expected loss and all decisions require owner approval.
- Confirm recommendations do not execute purchases, price changes, markdowns, or fulfillment automatically.

## Complete backup and restore

1. Create an encrypted full PostgreSQL backup with `scripts/database-backup.mjs`.
2. Restore it into a separate empty PostgreSQL 16 recovery database.
3. Verify manifest authentication, checksum, schema versions, ledger revision, inventory, reservations, order states, customer balances, loyalty liabilities, financial summary totals, and table counts.
4. Verify carts, order-line snapshots, callback idempotency, and notification delivery state survive.
5. Separately test Telegram `/backup` and `/restore` and confirm that they remain ledger-only.
6. Confirm the backup and ledger keys are recoverable from escrow without putting either key in logs or documentation.

## Runtime and acceptance record

- Test the Node.js polling runtime with one active process and a clean shutdown/restart.
- If using Cloudflare, test webhook authentication, duplicate updates, Cron expiry, Hyperdrive connectivity, and retry after transient Telegram failures.
- Never run polling and webhook transports simultaneously with the same bot token.
- Record the tested commit, PostgreSQL version, database migration versions, test results, Telegram bot identity, known limitations, and owner acceptance.
- A passing PostgreSQL CI run is the required code-verification baseline. This checklist is optional and does not require a staging environment.
