# Builda

Private Telegram-native business bookkeeping, inventory analysis and decision support.

## Business quality assessment

Builda's product direction is to assess the quality and durability of the business behind its financial results—not merely report transactions. The framework covers economic performance, customer economics, operational efficiency, financial resilience, and competitive position. It defines evidence, assumptions, uncertainty, downside analysis, owner approval, and outcome review requirements for recommendations.

See [Business Quality Assessment](docs/BUSINESS_QUALITY_ASSESSMENT.md) for the full product requirements. The actual implementation status is tracked separately in [Business Quality Implementation Status](docs/BUSINESS-QUALITY-IMPLEMENTATION-STATUS.md). The assessment layer is partially implemented: current customer economics, stock disposition, supplier-term-aware replenishment, and evidence-based reward review are available; full operating cash flow, servicing-cost attribution, external competitive intelligence, advanced liquidity stress analysis, complete cash-flow reconciliation, and recommendation outcome tracking remain incomplete or dependent on additional records. This is not a claim that every assessment capability is implemented today.

Builda keeps a replayable, encrypted business ledger and turns recorded activity into financial reports and owner-only recommendations. It is a standalone Node.js application backed by PostgreSQL. It does not use the Bus Stop worker, Cloudflare D1, a website dashboard, or a Telegram Mini App.

## Current implementation

- Preserved deterministic accounting engine: double-entry journal, weighted-average inventory costing, integer-cent money, nanogram quantities, separate personal/business accounts, debt, receivables, payables, assets, corrections and replay.
- Category-first product catalog with flat customizable categories, per-category product fields, stable identities, linked/paginated category and product detail screens, transaction history with immutable category/attribute snapshots, product archive/restore, legacy-product compatibility and immutable ledger history.
- Retail selling units (g, eighth, quarter, half, 28g retail oz, qp, hp and p) for weight products, plus a separate whole-number `unit` dimension for countable products; per-product unit pricing, quantity discounts, replay-verified automatic sale snapshots, package-equivalent stock views and non-additive projected sell-through revenue.
- PostgreSQL event ledger with per-owner sequencing, transaction locking, Telegram update idempotency, encrypted event payloads and atomic validation.
- Private Telegram bot with strict owner ID checks, button-driven navigation, customer profiles, sales, purchases, expenses, reports, history, customer carts and atomic order reservations; supports legacy long polling and the Cloudflare webhook runtime. Durable PostgreSQL notifications are shared by both runtimes, retried with bounded backoff, and expose owner-only failure recovery.
- Separate encrypted Telegram ledger-only export/restore and encrypted complete PostgreSQL custom-format backup/restore, with manifest authentication, consistent snapshots, schema compatibility checks, and post-restore integrity comparison.
- Customer purchase history, immutable customer IDs, repeat-customer analysis, outstanding balances and concentration metrics.
- Replayable customer-credit issuance and redemption with sale-related/goodwill accounting, per-customer balances, one-credit-per-order tender rules, explicit unused-credit adjustments and liability reconciliation.
- Permanent ten-stamp loyalty entitlements, multi-line order aggregation, separate pending reward payables and issued credit liabilities, owner-approved reward-value activation, correction exceptions and evidence-based reward economics review.
- Thirty-day stock disposition explicitly compares hold and controlled-markdown scenarios and exposes bundle, liquidation and discontinuation paths. Bundle/liquidation remain unquantified until their price and composition inputs exist; below-weighted-cost markdown scenarios expose the estimated loss. No automatic markdown, demand lift or optimal markdown is invented.
- Customer economics shows customer-level revenue, attributable product cost, gross profit, repeat interval and outstanding balances. Contribution remains explicitly unknown until customer-specific servicing costs can be attributed.
- Replenishment reports 60-day sales pace and estimated stock coverage. Supplier-specific lead time and MOQ are recorded when known; missing terms are explicitly surfaced. Incoming stock and owner-approved cash allocation remain relevant before committing to a purchase.
- Financial summaries show recorded revenue, COGS, operating expenses, gross/net profit, business cash flow, and recorded profit per recorded hour only when sale-time coverage is complete; owner-entered 1–36-month cash stress scenarios are read-only and never post transactions.
- Business recommendations surface reserve shortfalls, payables, receivables, business debt, issued customer-credit liability, pending loyalty reward payables, and earned-but-unpriced loyalty entitlements whose monetary exposure remains explicitly unknown.
- CI runs domain tests and PostgreSQL integration tests on Node 22 with PostgreSQL 16.


## Approved customer-credit and loyalty requirements

See [Customer Credit and Loyalty](docs/CUSTOMER-CREDIT-AND-LOYALTY.md) for the rules, runtime behavior and release limitations. The ledger engine and Telegram commands now implement credit and loyalty; the fixed reward value still requires evidence-based owner approval, and production acceptance remains outstanding.

Key decisions:
- No customer refunds or physical returns; sale-related and goodwill customer credits are distinct, auditable liabilities.
- No partial customer payments; supplier partial payments remain supported.
- Every completed, fully settled, named-customer order of $100.00 or more earns exactly one stamp.
- Ten stamps earn one permanent reward entitlement; unused stamps carry over.
- The reward is a fixed dollar amount of customer credit, identical for every customer, with no cash conversion, transfer, expiry, stacking, or combination with other customer credit.
- The customer chooses the purchase on which the reward credit is used; the order must be at least the reward's face value and the remainder must be fully settled.
- The fixed reward amount must be approved before activation using observed business economics, expenses, debt, reserves, existing liabilities, and impact on the $2,400 / $3,000 / $3,500 financial milestones.
- Profitability may determine the program-wide reward amount before launch, never an individual customer's entitlement.

## Product catalog

The category-first catalog, configurable product fields, weight and countable inventory units, per-product pricing, quantity discounts, lot traceability and revenue projections are documented in [Product Catalog, Inventory Units and Pricing](docs/PRODUCT-CATALOG-AND-PRICING.md). The consolidated implementation is under review in PR #14; merge and release authorization remain pending.

## Product boundaries

- Telegram private chat is the only user interface.
- One configured owner; no group access.
- No bank connections, payment execution, external payment processing, automated purchasing or automated supplier ordering. Customer checkout and owner-controlled fulfillment are recorded through the existing sale ledger; settlement must be fully recorded before fulfillment.
- No customer-facing product recommendations.
- Recommendations are advisory and never execute actions.
- Unknown values remain unknown; they are not treated as zero.
- Money is USD integer cents inside the engine. Weight uses integer nanograms; countable stock uses the same integer scale as nanounits, guarded by an explicit inventory dimension and never converted to grams.
- PostgreSQL is the production persistence target. No SQLite or D1.

## Run locally

Requires Node.js 22+ and PostgreSQL.

```sh
cp .env.example .env
npm install
npm test
npm start
```

Set `TELEGRAM_BOT_TOKEN`, `BUILDA_OWNER_TELEGRAM_ID`, `BUILDA_LEDGER_KEY`, and `DATABASE_URL`. See [Operations](docs/OPERATIONS.md), [Architecture](docs/ARCHITECTURE.md), [Complete PostgreSQL Backup and Restore](docs/BACKUP-AND-RESTORE.md), [Durable Notifications](docs/NOTIFICATIONS.md), [Optional Operational Acceptance](docs/STAGING-ACCEPTANCE.md), and [Cloudflare Workers + Neon deployment](docs/CLOUDFLARE.md).

## Telegram command reference

Use `/menu` or `/help`. Financial entries use pipe-separated fields so names can contain spaces. Product categories and product attributes are configured through the catalog commands. Example:

```text
/account Business Cash | business | 2500.00
/categoryadd Flower | Brand, Strain
/product Blue Dream | Flower | Brand=Brand A | Strain=Blue Dream
/newcustomer Jordan | 555-0100 | regular customer
/opening Blue Dream | 100 | g | 350.00
/price Blue Dream | eighth | 30.00
/sale Blue Dream | 1 | eighth | auto | auto | pickup | Business Cash | Jordan
/creditissue Jordan | goodwill | 10.00 | service recovery
/creditbalance Jordan
/loyalty
/rewardreview
/report
/recommend
/backup
```

All records are appended to the ledger. Credit and loyalty liability events require explicit adjustment commands; they cannot be silently voided. Sale corrections preserve immutable customer and order IDs. Originals are not overwritten.

## Repository provenance

The domain engine was extracted from `n0tf0und0ut/daily-bulletin` PR #50 at source commit `cf5d901bbd28588219615895d19321b01b37ee70`. The original PR remains separate and untouched. Cloudflare/D1-specific checkpoint/report files retained at the root are migration references only; the production runtime uses `src/store/postgres.mjs`.

## Release status

<badge>PostgreSQL CI required</badge>

The customer-credit and loyalty runtime is merged to main. The consolidated catalog, inventory, ordering and stock-intelligence work remains under PR #14. Passing PostgreSQL CI does not verify behavior on live Telegram. A separate staging environment is not required. Live smoke checks follow explicit deployment authorization; see the [optional acceptance checklist](docs/STAGING-ACCEPTANCE.md). The current preferred deployment specification is [Cloudflare Workers + Neon PostgreSQL](docs/CLOUDFLARE.md); [EthioDeploy](docs/ETHIODEPLOY.md) is the legacy polling path.

## Deployment options

- [Cloudflare Workers + Neon PostgreSQL](docs/CLOUDFLARE.md) — webhook runtime using Hyperdrive while preserving the PostgreSQL ledger.
- [EthioDeploy Background Worker](docs/ETHIODEPLOY.md) — existing long-polling runtime.

## Current delivery scope

The current implementation under review is [PR #14](https://github.com/n0tf0und0ut/Builda/pull/14). Customer ordering uses private Telegram inline keyboards, PostgreSQL-backed carts and atomic stock reservations. Weight and countable inventory are separate dimensions. Production deployment is specified for Cloudflare Workers + Neon PostgreSQL in [docs/CLOUDFLARE.md](docs/CLOUDFLARE.md); repository code does not imply a live deployment.
