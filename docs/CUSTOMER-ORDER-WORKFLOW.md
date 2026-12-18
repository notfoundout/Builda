# Customer Orders and Inventory Reservations

## User experience

Builda uses the existing Telegram bot and PostgreSQL database. No Mini App, separate storefront, parallel catalog, or second accounting system is introduced.

Customers use private bot chat:
- `/shop`: browse active categories and published products through paginated Telegram inline keyboards; returning from product details preserves the current catalog page.
- Select a product to view its available selling units and public prices; add one unit per tap.
- `/cart`: increase/decrease quantities or remove cart lines; every change is checked against current availability. The cart displays current quantity discounts and a correctly quoted estimated total, which is recalculated at checkout.
- Submit: create a pending order and reserve every line atomically.
- `/myorders`: open customer-scoped order details to inspect line items, status, and payment status. Cancelling an active order requires a separate confirmation tap.
- `/cancelorder Order-ID`: request cancellation; a separate confirmation tap is required before the order is cancelled and its reservation released.

Owners use the private owner dashboard:
- `/orders`: active order inbox and order detail.
- `/orderhistory`: inspect recent completed, declined, cancelled, and expired orders.
- Accept, decline, move to processing, mark ready, or cancel.
- `/orderfulfill Order-ID | business cash account | pickup or delivery | cash received | optional credit ID | optional credit applied`: post the fully settled order through the existing sale engine.

The customer interface displays only product/category names, configured selling units, and public prices. Arbitrary category attributes are kept private because custom fields may contain supplier or other internal information. It does not display cost basis, margin, supplier notes, internal inventory quantities, or owner financial information.

## Cart retention and stale carts

Customer carts are editable drafts and do not reserve or decrement stock. A stale cart therefore cannot block inventory or guarantee availability. Every quantity change and final checkout revalidates live stock and pricing; checkout creates the actual reservation atomically. Carts currently have no automatic time-to-live cleanup because no retention period has been approved. Clearing or editing a stale cart is safe; an old cart must never be treated as a stock promise.

## Durable expiry notifications

Order expiry and reservation release enqueue customer and owner notifications in the same PostgreSQL transaction. Both polling and webhook runtimes drain the durable outbox. Claims use PostgreSQL row locking with `SKIP LOCKED`, time-limited leases, bounded exponential backoff, and a maximum of eight attempts. Permanently failed notifications are visible in the owner-only Notifications menu and can be retried without repeating an order transition or financial event. See [Durable Notifications](NOTIFICATIONS.md) for the state machine and the Telegram Bot API exactly-once delivery boundary.

## Inventory correctness

The encrypted ledger remains the sole authority for physical stock. All quantities are converted by the existing `quantityInNanograms` function and stored as integer nanograms in order lines and reservations.

Available stock is:

`ledger on-hand nanograms - active reservation nanograms`

The existing PostgreSQL ledger-head row is the serialization lock shared by every ledger append and every order stock operation. Checkout locks that row, replays the current ledger, rechecks every line against active reservations, and writes the order, immutable line snapshots, and reservations in one transaction. The cart itself does not reserve stock.

Every normal ledger append replays the candidate event and checks the resulting product stock against active reservations before commit. A purchase, sale, stock loss, correction, or other inventory-changing event cannot reduce on-hand below quantities already promised to customers. This avoids a second inventory-balance authority or a projection that could drift from the encrypted ledger.

Fulfillment locks the same ledger head and order/reservation rows. It validates that active reservation quantities exactly match the immutable order lines, appends every line as a normal fully settled `sale` event, replay-validates the complete candidate ledger, verifies other active reservations remain covered, marks reservations consumed, and marks the order paid/completed in the same transaction. The existing financial calculations are unchanged.

## Immutable order snapshots

At submission, each line stores product ID, name, category ID/name, attributes, quantity, selling unit, canonical nanograms, unit price, discount/quote snapshot, and line total. The order stores Telegram customer identity, customer display name, total, status, and expiry. Later catalog price changes do not rewrite an existing order's price.

The ledger sale uses the product's current catalog identity at the sale's ledger position because the existing replay validator requires that snapshot to match the catalog at that point. The original submitted product/category/price snapshot remains immutable on the order line.

## Lifecycle and payment

Order statuses: `pending`, `accepted`, `processing`, `ready`, `completed`, `declined`, `cancelled`, `expired`.

Payment statuses are stored separately: `unpaid`, `partially_paid`, `paid`. This workflow only marks an order paid when the full order total is settled. The fulfillment command requires cash received plus any applied existing customer credit to equal the exact order total. No partial sale or revenue is recorded at submission.

Pending orders expire after `BUILDA_ORDER_EXPIRY_MINUTES` (default 30; valid range 5–1440). The polling loop runs expiry processing, and all stock-changing operations also perform synchronous expiry checks. Expiry, decline, and cancellation release active reservations exactly once. Acceptance and processing retain the reservation.

Telegram update IDs are used for cart actions, checkout, and owner lifecycle actions. Fulfillment uses a stable order-scoped idempotency key. Replayed updates cannot duplicate a cart increment, order, reservation transition, or sale, and duplicate checkout/cancellation/status/fulfillment callbacks do not repeat customer or owner notifications.

## Database tables

- `builda_carts` and `builda_cart_lines`: provisional customer carts.
- `builda_cart_actions`: Telegram update idempotency for cart mutations.
- `builda_orders`: order lifecycle, customer identity, total, payment status, expiry, and sale event IDs.
- `builda_order_lines`: immutable checkout snapshots and canonical quantities.
- `builda_inventory_reservations`: active, consumed, or released stock claims.
- `builda_order_actions`: idempotent owner/customer lifecycle transitions.

All tables are created by the runtime migration. No existing ledger events or financial records are rewritten.

## Verification

The PostgreSQL integration test covers cross-unit stock equivalence, concurrent competing checkouts, all-or-nothing multi-line checkout, successful multi-line fulfillment, cart increment/decrement, checkout idempotency, owner sale rejection when it would consume reserved stock, immutable checkout prices after catalog edits, archived product/category rejection, cancellation/expiry release, duplicate fulfillment, and fully settled cash-plus-existing-credit settlement. GitHub Actions runs the suite against a PostgreSQL 16 service when repository Actions are enabled. Run with:

```sh
TEST_DATABASE_URL=postgres://... npm test
```

The integration test requires a reachable PostgreSQL database. Unit/domain tests remain runnable without PostgreSQL.
