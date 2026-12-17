# Builda architecture

## Runtime

- Node.js 22+ long-polling Telegram bot.
- PostgreSQL is the sole durable production ledger.
- Telegram private chat is the only user interface. There is no website, dashboard, webhook, or Mini App.
- One active polling process is enforced with a PostgreSQL advisory lock.
- The bot accepts only the configured Telegram user ID in a private chat.

## Product catalog and Telegram interaction

The owner menu uses Telegram inline keyboards and edits the current bot message for category and product navigation. There is no Mini App or web storefront. Catalog controls remain inside the existing private-owner authorization boundary.

Catalog categories, product-to-category assignments, archive status and retail price tiers live in separate PostgreSQL catalog tables. Categories are flat and customizable. A product must be assigned to a category before it is registered in the catalog. Archiving hides a product from active catalog browsing but does not delete its category, inventory, journal entries or financial history.

Retail prices are configured independently for g, eighth, quarter, half, oz, qp, hp and p. Each product/unit pair has one current price; updating one tier does not overwrite the others. These are catalog reference prices. They do not silently create sales, receipts, discounts or accounting entries. Recorded sales continue to require the explicit amount and settlement fields validated by the existing domain engine.

Catalog metadata is included in encrypted owner backups and restored with the ledger. Existing ledger products created before categorization remain intact and appear in a separate “Needs category” list until assigned.

## Financial integrity

The original deterministic domain engine remains the accounting authority. It is not rewritten by the Telegram layer. All events are replayed through the same engine before a write is committed.

Each owner has an independent sequence and revision row. A transaction locks that row, checks the Telegram update idempotency key, decrypts and replays the existing ledger plus the candidate event, then appends the encrypted event and advances the revision atomically. A failed replay does not commit.

Corrections are new immutable `correct` events that point to the original event ID and carry a reason. The original event remains in the ledger. The engine replays the corrected history, so impossible downstream balances reject the correction.

Money remains integer USD cents inside the engine. Weight remains integer nanograms. The Telegram interface accepts decimal USD and grams/ounces and passes original strings to the domain engine for its existing exact rounding rules.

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

- No bank feeds, payment processing, automatic purchasing, settlement, checkout, or customer-facing product recommendations.
- No external supplier lead-time or minimum-order feed. Replenishment quantities remain unavailable until those constraints are explicitly recorded.
- A 30-day stock age triggers a private disposition evaluation, not an alert or automatic markdown.
- A markdown price is never fabricated. The engine reports historic realized price and weighted cost per gram and calculates a break-even floor when the data supports it.
- The six-month sustainable income measure still requires six months of owner-recorded close and reconciliation evidence.
