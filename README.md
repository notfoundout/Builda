# Builda

Private Telegram-native business bookkeeping, inventory analysis and decision support.

## Business quality assessment

Builda's product direction is to assess the quality and durability of the business behind its financial results—not merely report transactions. The framework covers economic performance, customer economics, operational efficiency, financial resilience, and competitive position. It defines evidence, assumptions, uncertainty, downside analysis, owner approval, and outcome review requirements for recommendations.

See [Business Quality Assessment](docs/BUSINESS_QUALITY_ASSESSMENT.md) for the full product requirements. This is a target specification, not a claim that every assessment capability is implemented today.

Builda keeps a replayable, encrypted business ledger and turns recorded activity into financial reports and owner-only recommendations. It is a standalone Node.js application backed by PostgreSQL. It does not use the Bus Stop worker, Cloudflare D1, a website dashboard, or a Telegram Mini App.

## Current implementation

- Preserved deterministic accounting engine: double-entry journal, weighted-average inventory costing, integer-cent money, nanogram quantities, separate personal/business accounts, debt, receivables, payables, assets, corrections and replay.
- PostgreSQL event ledger with per-owner sequencing, transaction locking, Telegram update idempotency, encrypted event payloads and atomic validation.
- Private Telegram long-polling bot with strict owner ID checks, inline menu, customer profiles, sales, purchases, expenses, reports and history.
- Encrypted JSON backup and empty-ledger restore.
- Customer purchase history, immutable customer IDs, repeat-customer analysis, outstanding balances and concentration metrics.
- Replayable customer-credit issuance and redemption with sale-related/goodwill accounting, per-customer balances, one-credit-per-order tender rules, explicit unused-credit adjustments and liability reconciliation.
- Permanent ten-stamp loyalty entitlements, multi-line order aggregation, separate pending reward payables and issued credit liabilities, owner-approved reward-value activation, correction exceptions and evidence-based reward economics review.
- Thirty-day stock disposition evaluation compares holding, controlled markdown, bundling, liquidation and reassessment; includes 0%, 10% and 20% price sensitivity against current weighted cost. No stock alerts or automatic markdowns; no demand lift or markdown optimum is invented.
- Customer economics shows customer-level revenue, attributable product cost, gross profit, repeat interval and outstanding balances. Contribution remains explicitly unknown until customer-specific servicing costs can be attributed.
- Replenishment reports 60-day sales pace and estimated stock coverage. Supplier minimum order is a universal one unit, so no MOQ field is required. Unknown delivery time reduces timing confidence but does not block a recommendation; incoming stock and owner-approved cash allocation remain relevant before committing to a purchase.
- Business recommendations surface stated-reserve shortfalls, open payables and business debt alongside inventory and customer evidence.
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

## Inline product catalog

Builda includes an owner-only Telegram inline catalog. Categories and product navigation use callback buttons in the normal chat; no Mini App or web dashboard is involved. Categories are flat and customizable, products require a category, and categories remain after a product is archived. Retail prices can be configured separately for g, eighth, quarter, half, oz, qp, hp and p.

The catalog is deliberately separate from accounting. It stores product organization, archive status and reference retail price tiers; it does not calculate or post financial transactions. Sales, weighted-average inventory cost, COGS, cash, receivables, liabilities, journal entries and reporting remain under the existing deterministic engine. Catalog data is encrypted into owner backups alongside the ledger.

## Product boundaries

- Telegram private chat is the only user interface.
- One configured owner; no group access.
- No bank connections, payment execution, checkout, settlement, automated purchasing or fulfillment.
- No customer-facing product recommendations.
- Recommendations are advisory and never execute actions.
- Unknown values remain unknown; they are not treated as zero.
- Money is USD integer cents inside the engine. Weight is integer nanograms.
- PostgreSQL is the production persistence target. No SQLite or D1.

## Run locally

Requires Node.js 22+ and PostgreSQL.

```sh
cp .env.example .env
npm install
npm test
npm start
```

Set `TELEGRAM_BOT_TOKEN`, `BUILDA_OWNER_TELEGRAM_ID`, `BUILDA_LEDGER_KEY`, and `DATABASE_URL`. See [Operations](docs/OPERATIONS.md), [Architecture](docs/ARCHITECTURE.md), and [EthioDeploy deployment](docs/ETHIODEPLOY.md).

## Telegram command reference

Use `/menu` or `/help`. Financial entries use pipe-separated fields so names can contain spaces. Example:

```text
/account Business Cash | business | 2500.00
/product Flower
/newcustomer Jordan | 555-0100 | regular customer
/opening Flower | 100 | g | 350.00
/sale Flower | 3.5 | g | 35.00 | 35.00 | pickup | Business Cash | Jordan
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

<badge>Staging acceptance required</badge>

The customer-credit and loyalty runtime is merged to main. GitHub Actions passed all 48 tests on both the feature branch and the merged main commit. Do not treat green CI as proof of live Telegram or EthioDeploy acceptance. Production still requires the owner to connect EthioDeploy, configure its Background Worker and secrets, and complete isolated staging acceptance. See [release gates](docs/OPERATIONS.md#release-gates) and [EthioDeploy deployment](docs/ETHIODEPLOY.md).

## Deployment options

- [Cloudflare Workers + Neon PostgreSQL](docs/CLOUDFLARE.md) — webhook runtime using Hyperdrive while preserving the PostgreSQL ledger.
- [EthioDeploy Background Worker](docs/ETHIODEPLOY.md) — existing long-polling runtime.
