# Builda architecture

## Runtime

- Node.js 22+ long-polling Telegram bot.
- PostgreSQL is the sole durable production ledger.
- Telegram private chat is the only user interface. The runtime may use a Telegram webhook on Cloudflare Workers or the legacy long-polling worker; there is no website, dashboard, or Mini App.
- One active polling process is enforced with a PostgreSQL advisory lock.
- The bot accepts only the configured Telegram user ID in a private chat.

## Financial integrity

The original deterministic domain engine remains the accounting authority. It is not rewritten by the Telegram layer. All events are replayed through the same engine before a write is committed.

Each owner has an independent sequence and revision row. A transaction locks that row, checks the Telegram update idempotency key, decrypts and replays the existing ledger plus the candidate event, then appends the encrypted event and advances the revision atomically. A failed replay does not commit.

Corrections are new immutable `correct` events that point to the original event ID and carry a reason. The original event remains in the ledger. The engine replays the corrected history, so impossible downstream balances reject the correction.

Money remains integer USD cents inside the engine. Weight inventory uses integer nanograms; countable inventory uses whole item counts encoded at the same integer scale as nanounits, guarded by an explicit product dimension. The Telegram interface accepts decimal USD, weight units and whole `unit` quantities, preserving exact integer arithmetic.

## Durable notification outbox

Order-expiry notifications are inserted into PostgreSQL in the same transaction as order expiry and reservation release. A unique `(owner_id, notification_key)` prevents repeated expiry checks from duplicating outbox records. Workers claim due rows with `FOR UPDATE SKIP LOCKED`, a bounded lease, and retry state persisted in the database. Polling and webhook runtimes share the same implementation. Notification delivery never posts ledger events or changes order/stock state. The owner-only Notifications menu exposes permanent failures and a safe retry action. Telegram does not provide sendMessage idempotency keys, so the external delivery boundary is at-least-once if a process dies after Telegram accepts a send but before acknowledgement is persisted.

## Backup and restore

The Telegram JSON export is ledger-only. Full application recovery uses a PostgreSQL-native custom-format dump encrypted with AES-256-GCM and an authenticated manifest. Backup and restore compare schema versions, ledger revision, inventory and lot state, reservations, orders and immutable line snapshots, carts, idempotency records, notifications, customer credit and loyalty liabilities, and financial summaries. Restore is restricted to a separate empty database of the same PostgreSQL major version. See [Backup and Restore](BACKUP-AND-RESTORE.md).

## Product catalog, inventory units and pricing

The product catalog is replayed from the same encrypted event ledger as accounting. Categories are flat, customizable owner-managed records with stable IDs; each category defines its own product fields. For example, Flower can define Brand and Strain, while other categories can define their own descriptors. These are product attributes, not nested subcategories.

New products require an active category and all required category fields. Legacy products remain visible as uncategorized until explicitly classified; historical purchase and sale events are never rewritten. Product names remain immutable ledger-facing identities because legacy inventory and sale events reference products by name. New opening-stock, purchase and sale events also carry the stable product ID and a transaction-time snapshot of category and product attributes. Replay validates each snapshot against the catalog at that ledger position; later classification changes cannot rewrite prior history. Legacy records remain replayable without retroactive snapshots.

Category creation, rename, field changes, archive and restore; product classification, archive and restore; and product pricing changes are append-only events. Category field changes are replay-validated against every product assigned to that category, preventing schema changes from leaving invalid product attributes. New product creation is also enforced at the PostgreSQL write boundary: it must include a stable product ID and category ID. New opening-stock, purchase and sale writes must include the stable product ID and matching transaction-time classification snapshot; the engine validates that snapshot during replay. Historical uncategorized product events and historical inventory transactions without snapshots remain replayable. Archived categories retain product associations. Archived products retain stock and history; remaining stock may be sold down, but stock cannot be added until the product is restored. Archiving a category blocks new assignments but does not freeze existing active products.

The accounting engine continues to store weight as integer nanograms and money as integer USD cents. Retail weight units (g, eighth, quarter, half, retail oz=28g, qp, hp and p) are converted to grams before new inventory events enter the engine. Countable products use a separate `unit` dimension with whole-number quantities; count is never converted to grams. This is a retail package convention. Historical events with `unit: "oz"` keep their original conversion and are not migrated.

Pricing is product-specific and supports configured unit prices, quantity thresholds and percentage discounts. The strongest single applicable discount is used; discounts do not stack. Product detail exposes linked, paginated transaction history. Opening-stock, purchase and sale projections carry product IDs, entered retail units, sequence numbers and transaction-time classification snapshots. Automatic sale quotes store a pricing snapshot and the actual sale amount. During every replay, the engine verifies that the snapshot quantity, unit price, discount and total match the product pricing in effect at that ledger position. Later price changes affect future sales only. Projected revenue is shown separately for each possible package size; those scenarios are alternatives, not additive, because the same stock cannot be sold in multiple package sizes simultaneously.

## Encryption

The ledger key is a 32-byte hex secret held only in the deployment secret store. Each event is encrypted using AES-256-GCM. Authenticated additional data binds ciphertext to the owner ID, event ID and creation timestamp. A ciphertext copied to another owner or row cannot be decrypted as if it belonged there.

The PostgreSQL database stores encrypted event payloads. Derived reports are recomputed from the encrypted ledger and are not separately persisted. The backup file contains encrypted event payloads and metadata; it does not contain the encryption key.

## PostgreSQL

See `migrations/001_initial.sql`. `builda_ledger_heads` serializes writes per owner. `builda_events` has per-owner sequence, UUID and idempotency uniqueness. The migration is safe to rerun.

The application currently replays the full owner ledger on each append and report. This is intentionally simple and auditable for the initial single-owner deployment. It is not an infinite-scale architecture; checkpointing can be added later only if it preserves replay equivalence and is covered by tests.

## Customer credit and loyalty

Customer and order identities are stable ledger data. Customer creation assigns an immutable `customerId`; matching display names are normalized for case, Unicode compatibility and repeated whitespace. Every sale line stores the resolved customer ID and an order ID. A single-line sale gets an automatic order ID and closes immediately; multi-line orders share an ID and close explicitly. Only a closed, fully settled, named-customer order with at least $100.00 of merchandise subtotal earns one stamp.

The engine projects these subledgers from immutable events:
- `credits`: sale-related, goodwill and loyalty credit issuance with original amount and remaining balance.
- `creditApplications`: credit ID, customer ID, order ID, sale event and applied amount.
- `creditAdjustments`: reasoned cancellation of unused credit; reward credit can only be cancelled in full before redemption.
- `loyaltyOrders` and `loyaltyStamps`: aggregate eligible order totals and one stamp per qualifying order.
- `loyaltyEntitlements`: permanent ten-stamp rewards, including unvalued entitlements.
- `loyaltyExceptions`: redeemed rewards preserved after a later sale correction invalidates their qualifying order.

The general ledger separates issued customer-credit liability from pending loyalty-reward payable. Goodwill credit debits expense; sale-related credit debits contra-revenue; reward earning debits loyalty expense and credits pending payable; reward issuance reclassifies pending payable to customer-credit liability without a second expense; redemption reduces issued liability. Both liability balances reduce business equity. The journal is rebuilt from the same event stream.

New sales are validated at the PostgreSQL write boundary: cash plus one customer credit must settle the full sale amount. Legacy partial sales, refund events and physical-return events remain replayable for history, but new entries cannot create them. Corrections cannot directly erase or replace credit issuance, adjustments, reward issuance, reward-value approval or loyalty-exception events; dedicated reasoned commands are required.

The fixed reward value is a one-time owner-approved configuration. Both the Telegram command and PostgreSQL write boundary require an evidence-based ceiling from recorded gross profit, recent qualifying-order frequency, sustainable-income headroom, operating reserve, open payables and recorded customer-credit liabilities. If the data is insufficient or fairness/correction exceptions remain unresolved, approval is rejected. The review also analyzes each customer's historical product mix against historical cost, realized contribution per gram and current stock, without imposing product restrictions on redemption. It reports sensitivity scenarios and verified-month trend-based milestone timing, explicitly labelled as estimates rather than forecasts.

## Known boundaries

- No bank feeds, external payment processing, automatic supplier purchasing, or customer-facing product recommendations. Customer checkout, order reservations, and owner-controlled fulfillment are recorded through the existing ledger; the owner must record full settlement before fulfillment.
- No external supplier lead-time or minimum-order feed. Replenishment quantities remain unavailable until those constraints are explicitly recorded.
- A 30-day stock age triggers a private disposition evaluation, not an alert or automatic markdown.
- A markdown price is never fabricated. The engine reports historic realized price and weighted cost per gram and calculates a break-even floor when the data supports it.
- The six-month sustainable income measure still requires six months of owner-recorded close and reconciliation evidence.

## Inventory dimensions and lot traceability

Weight inventory remains stored in integer nanograms. Countable products use a distinct `unit` dimension represented in integer nanounits solely to reuse exact integer arithmetic; count is never converted to grams. Select a product's inventory dimension before the first stock movement; it cannot change after stock or sales exist.

Opening-stock and purchase events create lots with receipt date, supplier, original cost and remaining quantity/cost. Sales and stock losses deplete lot quantities FIFO for age and provenance reporting. Official COGS and carrying value remain weighted-average outputs from the existing deterministic accounting engine; lot-level remaining cost is operational traceability, not a second valuation method.

## Batch accounting boundary

FIFO lot depletion supports inventory age and supplier provenance only. The ledger's weighted-average COGS calculation remains unchanged and authoritative. The two representations must not be added together or treated as separate inventory balances.
