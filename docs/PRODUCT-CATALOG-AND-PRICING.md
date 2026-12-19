# Product Catalog, Inventory Units and Pricing

Status: the existing catalog and exact inventory ledger are extended in the authoritative fork. See [Telegram operations checklist](TELEGRAM-OPERATIONS-CHECKLIST.md) for guided actions and current acceptance status.

## Product model

Builda uses one cohesive product identity across classification, stock, pricing and transactions. These are related layers, not separate product records:

- **Category** classifies what kind of product it is.
- **Category fields** describe the product (for example Brand and Strain).
- **Inventory** records available quantity and weighted-average carrying cost.
- **Pricing** defines configured selling-unit prices and quantity discounts.
- **Transactions** record actual purchases and sale amounts.

The product catalog is the organizing foundation. Inventory and pricing attach to the product; they do not create separate product trees or accounting systems.

## 1. Flat customizable categories

Categories are intentionally flat. There are no nested categories or unlimited category trees.

A category can define its own custom product fields. For example:

```text
Flower
  Brand: Brand A
  Strain: Blue Dream

Concentrates
  Brand: Brand B
  Product: Live Rosin

Disposables
  Brand: Brand C
  Device: Model X
  Flavor: Example
```

This preserves the approved flat-category decision while allowing category-specific classification. Brand and Strain are attributes of a product under Flower; they are not child categories.

Rules:
- Every newly created product must belong to exactly one active category.
- A category can define up to 12 unique fields.
- Fields are required by default. Add a trailing `?` to make a field optional (for example `Brand, Strain, Flavor?`). Field names cannot contain the command separators `|`, `,` or `=`.
- Category names are unique after Unicode, case and whitespace normalization.
- Category IDs are stable; renaming does not detach products.
- Categories can be renamed, have their fields changed, archived and restored.
- Archiving a category preserves its products and product classifications. Archived categories cannot receive new product assignments until restored. Existing active products retain their category and remain available for normal inventory and sales operations.
- Categories are archived, not destructively deleted.

## 2. Products and legacy compatibility

A product has:
- Stable catalog ID.
- Immutable ledger-facing product name.
- One required category ID.
- Category-specific attribute values.
- Active or archived status.
- Inventory balance and weighted-average carrying cost.
- Product-specific selling prices and quantity discount rules.

Existing purchase and sale events identify products by name. To avoid rewriting history or changing the accounting engine's interpretation, product names remain immutable in this release. New opening-stock, purchase and sale events also carry the stable product ID and a snapshot of category name, category ID and product attributes as they existed at that transaction. Replay verifies that snapshot against the catalog at that ledger position. Later classification edits therefore do not rewrite earlier transaction history. Legacy events remain replayable and are identified by the product's ledger identity, but naturally have no retroactive classification snapshot.

Products can be reclassified with `/productedit`. Product detail links to its category, pricing and paginated transaction history. History includes opening stock, purchases and sales, the original retail unit entered, price/discount snapshots and the category/brand/strain values captured at the time. Product archive/restore does not delete stock, cost, purchase history, sales or reports. Existing stock can be sold down after product archiving; additional stock requires restoring the product. Archiving a category alone does not freeze existing active products.

Legacy products created before categories existed remain visible as **Legacy / uncategorized**. Their ledger events are not rewritten. The owner can classify them explicitly with `/productedit`. New product creation always requires an active category and all configured required fields. The PostgreSQL write boundary independently rejects new product events without a stable product ID and category ID, including product creation attempted through a correction event. It also requires stable product IDs and matching classification snapshots on all new opening-stock, purchase and sale writes; replay verifies each snapshot against the catalog state at that event's ledger position. Historical records without snapshots remain replayable.

## 3. Retail inventory units

The existing accounting engine remains authoritative. Category, product metadata, pricing and supplier terms are immutable events in the existing encrypted ledger. Weight inventory uses integer nanograms; countable inventory uses whole counts encoded at the same integer scale as nanounits, with an explicit product inventory dimension preventing cross-use. Money uses integer USD cents. Weight retail quantities are converted to grams before inventory events enter the engine. Count quantities must be whole numbers and are never converted to grams. Unrepresentable fractional nanograms are rejected rather than rounded.

| Unit | Retail weight |
|---|---:|
| Gram (g) | 1 g |
| Eighth | 3.5 g |
| Quarter | 7 g |
| Half | 14 g |
| Ounce (oz) | 28 g |
| Quarter pound (QP) | 112 g |
| Half pound (HP) | 224 g |
| Pound (P) | 448 g |

These are retail package conventions. A retail ounce is exactly 28g. The engine's existing physical ounce conversion (28.349523125g) is not changed. Historical ledger events containing `unit: "oz"` retain their original interpretation; only new catalog commands normalize retail package units to grams.

Inventory is one canonical balance. Selling one ounce deducts 28g; selling two eighths deducts 7g. The existing weighted-average costing, stock validation, journal and reports continue to run through the current accounting engine.

## 4. Configurable pricing

Prices are configured per product and per selling unit. A unit becomes available for automatic quoting when it has a price; setting its price to `off` disables that unit.

Supported commands:
- `/price Product | unit | amount` — set or change one unit price.
- `/price Product | unit | off` — disable a selling unit.
- `/pricing Product` — show prices, discounts and revenue alternatives.
- `/quote Product | quantity | unit` — preview the effective price.
- `/sale ... | auto | auto ...` — use the configured price and calculate cash received after any customer credit.

A manual sale amount remains supported. Automatic quotes record a pricing snapshot on the sale event, including unit, quantity, unit price and applied discount. A future price change never changes a historical sale. Quotes are bounded by the accounting engine's maximum supported transaction amount so a displayed quote cannot exceed the amount the ledger can record.

## 5. Quantity discounts

Quantity discounts are optional and product-specific.

`/discount Product | unit | minimum quantity | percent`

Rules:
- Discounts apply only to the specified package unit.
- A threshold must be at least two packages.
- The strongest single applicable discount is used.
- Discounts do not stack.
- The quote shows the effective price before a sale is committed.
- The final charged amount is stored on the sale event.

No automatic market-based repricing or promotional schedule is introduced in this release.

## 6. Amount on hand and projected revenue

Inventory views show:
- Product category and configured attributes.
- Amount on hand in grams, plus equivalent package counts for every supported unit. These package counts are alternative ways to divide the same stock, not separate inventory balances.
- Existing weighted-average carrying cost.
- Revenue capacity for each configured selling unit with a price.

Projected revenue is displayed as separate package-size scenarios. For example, the same 112g stock might be sold as 112 grams, 32 eighths, four retail ounces or one QP. These are alternatives and must never be added together.

A single blended revenue estimate is not reported without an explicit sales mix. Replenishment recommendations exclude archived products and products assigned to archived categories, but include previously sold active products at zero stock so a stockout does not disappear from the replenishment view. Projected revenue is gross sales potential, not profit, cash received or recorded revenue. Projection totals are calculated as aggregate sell-through scenarios and are not restricted by the maximum size of a single sale; each individual quote remains subject to the ledger transaction ceiling. Unsold residual stock and costs are not silently converted into revenue.

## 7. Telegram commands

```text
/categoryadd Flower | Brand, Strain
/categories
/categoryrename Flower | Flower & Botanicals
/categoryfields Flower | Brand, Strain, Cultivar
/categoryarchive Flower
/categoryrestore Flower

/product Blue Dream | Flower | Brand=Brand A | Strain=Blue Dream
/products
/productedit Blue Dream | Flower | Brand=Brand B | Strain=Blue Dream
/productarchive Blue Dream
/productrestore Blue Dream

/price Blue Dream | g | 10.00
/price Blue Dream | eighth | 30.00
/price Blue Dream | oz | 180.00
/discount Blue Dream | oz | 2 | 10
/quote Blue Dream | 2 | oz
/pricing Blue Dream

/opening Blue Dream | 1 | qp | 100.00
/purchase Blue Dream | 2 | oz | 200.00 | 200.00 | Business Cash | Supplier
/sale Blue Dream | 2 | oz | auto | auto | pickup | Business Cash
```

The existing inline-keyboard Telegram interface remains the only user interface. Category and product lists have next/previous navigation; selecting a category opens its details and products, and selecting a product opens its stock, cost, sales, prices and projected revenue. Pricing and quote screens link back to the selected product. No Mini App, website dashboard, second database or separate inventory service is introduced.

## 8. Accounting and replay invariants

- Category operations do not change stock, cost, revenue, cash or liabilities.
- Product metadata edits do not rewrite historical transactions.
- Price changes affect future sales only.
- New stock movements use the existing inventory engine and exact gram normalization.
- Sales cannot exceed recorded available inventory.
- Existing weighted-average costing and journal behavior remain unchanged.
- Legacy product events remain replayable and uncategorized until explicitly classified.
- Catalog state is represented by immutable ledger events and therefore participates in existing encrypted backup/restore.
- PostgreSQL remains the sole production persistence layer.

## 9. Required verification

- Category create, rename, field update, archive and restore.
- Required and optional category fields.
- Stable category and product identities.
- Legacy products and unchanged historical replay.
- All eight retail unit conversions, including retail ounce versus physical ounce.
- Price validation, quantity discount thresholds and non-stacking behavior.
- Quote calculation and automatic sale price snapshots.
- Projected revenue alternatives do not double-count stock.
- Category/product metadata changes do not alter accounting totals.
- Archived product stock-add restrictions, category archive behavior and sale-down behavior.
- Telegram owner-only runtime behavior, idempotency and existing regression suite.
- PostgreSQL integration and encrypted backup/restore.

## Out of scope

Nested category trees, multiple warehouses, SKU/variant matrices, barcode scanning, supplier marketplaces, automated purchasing, external market-based repricing, promotional scheduling, a web dashboard, a Telegram Mini App, and replacement of the existing accounting engine.

## Countable inventory, lot traceability and ordering

Use `/productunit Product | unit` before recording stock when a product is counted by item rather than weighed. Use `/productunit Product | g` for weight inventory. The dimension is immutable after the first stock movement or sale. Count quantities must be whole numbers; weight products continue to use g, eighth, quarter, half, oz, qp, hp or p. Count-based products can be priced per `unit` and ordered through the same Telegram cart and reservation workflow. Customer checkout is included in [Customer Order Workflow](CUSTOMER-ORDER-WORKFLOW.md).

Each opening-stock and purchase record creates an auditable lot with received date, supplier, original acquisition cost and remaining quantity/cost. Sales and stock losses deplete lots FIFO for age and provenance. Remaining lot ages and remaining acquisition costs are surfaced independently of product-level sales inactivity. FIFO lot costs are provenance information only; Builda's official inventory carrying value and COGS remain weighted-average ledger calculations.

## Optional customer-facing organization

Open **Manage → Products → Catalog settings → Catalog layout**. Existing
categories and products remain the same records. A category can show entries
directly, under an optional tier, under a brand or collection, or in a mix of
those arrangements. A collection can sit under either a category or a tier.
A product has one display parent. Moving it changes its presentation, not its
inventory category, historical snapshots, order records, price, or stock.

- **Add tier** and **Add brand or collection** create independent groups.
- **Edit one field** changes a title, description, emoji, descriptor, status,
  or divider without reentering the other fields. Clearing a custom display
  name or description restores the base record's wording where one exists.
- **Reorder items** moves the selected item up or down within its group.
  Review the named neighbour before confirming; no position numbers needed.
  Use **Move item** to switch groups instead.
- Under **Visibility & recovery**, **Hide or show item** changes customer visibility, including descendants of
  hidden groups. This is separate from publishing the product itself.
- **Remove empty group** deletes an empty tier or collection from the
  display and can restore it with the same ID. Move children out before
  deleting; there is no cascade. Base products and categories use archive
  and restore, which keep the underlying business records.
- **Preview customer catalog** uses the same text and page breaks as the
  customer's **View full catalog**. Empty sections and optional fields are
  omitted. The preview uses saved data and current stock; it does not publish
  a draft or place an order. **Cancel draft** discards an unfinished edit.

Configuration is persisted as owner-scoped, encrypted ledger events and is
included in existing backups. No new database tables or destructive migrations
are needed. Unconfigured catalogs continue to use the existing Shop navigation.
