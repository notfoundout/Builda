# Business quality assessment — implementation status

This document compares the requirements in [Business Quality Assessment](BUSINESS_QUALITY_ASSESSMENT.md) with the current PR #14 code. It is an implementation audit, not a claim of full assessment completion.

## Status summary

| Area | Status | Current evidence | Remaining work |
|---|---|---|---|
| Revenue, COGS, gross profit, gross margin | Implemented for recorded ledger activity | Deterministic ledger replay and financial reports | Reconcile report presentation against all real operating records during staging |
| Contribution economics | Partial | Product-level gross profit can be calculated from weighted-average cost | Customer servicing, delivery, payment, packaging, shrinkage and other attributable variable costs are not comprehensively captured; do not label gross profit as contribution |
| Operating expenses and profitability trends | Partial | Financial summary shows recent revenue, COGS, gross margin, expenses, net profit and cash flow | Operating cash flow, owner earnings, cash conversion cycle and complete profitability trend analysis are not yet a unified assessment |
| Profitability per hour | Partial | Report displays recorded net profit per recorded hour only when all sale-time records in the period are present; any unmeasured sale time suppresses the hourly metric as unknown | Consistent labor/time capture is not yet implemented across all operations |
| Inventory turnover and capital efficiency | Partial | Current stock, recorded sales pace, weighted-average cost, FIFO lot provenance and remaining lot aging | More complete turnover/capital efficiency analysis and measured holding cost |
| Cash generation versus accounting profit | Partial | Financial summary now displays the latest recorded period's operating profit separately from business cash flow; owner-defined stress scenarios are read-only | No complete reconciled operating cash-flow bridge, cash conversion cycle, or owner-earnings calculation |
| Customer revenue, COGS, gross profit, repeat interval and balances | Implemented for identified customer ledger activity | Customer economics in src/recommendations.mjs | Verify historical identity edge cases during staging |
| Customer retention, inactivity and concentration | Partial | Purchase intervals and revenue share are available | Cohort retention, explicit inactivity windows, churn/lost-demand evidence and concentration reporting by gross profit are incomplete |
| Customer servicing costs | Not implemented | Current output explicitly marks contribution as unknown | Add attributable cost records before customer contribution ranking |
| Inventory utilization, aging and sales velocity | Partial | 60-day sales pace, stock coverage and FIFO lot aging | Stockout/lost-sales capture and holding costs are not established |
| Supplier lead time and MOQ | Partial | Latest known supplier terms flow into replenishment assessment | Supplier-specific incoming purchase orders, confirmed quantities and delivery performance are not fully modeled |
| Replenishment | Partial | Current stock versus 60-day recorded sales, suppresses reorder when on-hand exceeds that sell-through, and holds when known stock coverage exceeds supplier lead time; no arbitrary demand forecast | Confirmed incoming quantities and owner-approved cash allocation remain required inputs; no purchase quantity is emitted when they are unknown |
| Liquidity, debt, payables and stated reserve | Partial | Reserve shortfall, business debt, open payables, business receivables, issued customer-credit liability and pending loyalty reward payable can trigger recommendations; the existing deterministic engine's 1–36-month cash scenarios and owner-entered monthly/one-time shocks are available through Telegram | Receivables aging, full debt schedule, cash runway and more advanced scenario modeling are incomplete |
| Customer-credit and loyalty liabilities | Implemented in ledger/reporting | Replayable credit balances, liability reconciliation, ten-stamp entitlement, approved-value reward payable, and explicit unknown status for unpriced earned entitlements | Validate complete reconciliation in a staging restore drill |
| Competitive position | Not implemented | Builda does not contain reliable competitor or market data | Add explicitly sourced external data only when configured; until then competitive prices, market share and demand remain unknown |
| Recommendation evidence and uncertainty | Partial | Recommendations show rationale, recorded sales/cost inputs, missing inputs and confidence; no automatic execution | Standardized evidence snapshots, alternatives and downside scenarios are not consistently persisted |
| Owner approval and decision history | Partial | Owner can record a durable strategy decision with baseline, target, review date, optional linked financial measure, reason, and a single immutable outcome; `/decisions` displays the history | Recommendations are not yet assigned immutable recommendation IDs or linked to standardized evidence snapshots; recommendation-specific overrides and forecast error analysis remain incomplete |
| Outcome tracking and forecast error | Partial | `/outcome` records met, partly met, not met, or inconclusive against an immutable decision ID; duplicate outcome entry is rejected | Automated expected-versus-actual metric comparison, recommendation-to-decision linkage, and systematic forecast-error analysis remain incomplete |

## Stock disposition

The 30-day disposition review is implemented as an owner review trigger, not an automatic action. It exposes all five approved paths:

- **Hold:** retains current realized pricing and shows recorded sales-rate clearance timing where available.
- **Controlled markdown:** compares 10% and 20% price sensitivities against weighted-average cost; it does not infer demand lift or optimal price. Below-cost cases expose estimated gross loss and require owner approval.
- **Bundle:** deliberately unquantified until bundle contents, selling price, and companion-product cost allocation are supplied.
- **Liquidation:** deliberately unquantified until clearance price and disposal/recovery cost are supplied.
- **Discontinuation:** surfaces remaining stock and cost, historical activity, and an owner decision; it does not silently write off inventory.

The current scenario values are gross-profit comparisons before unrecorded customer servicing or other variable costs. They must not be described as fully loaded contribution. Remaining lot age and acquisition cost are provenance information; official carrying value and COGS remain weighted-average ledger calculations.

## Data boundaries

- No competitor prices, market share, industry benchmark, demand forecast, price elasticity, customer servicing cost, incoming stock quantity, or supplier term is fabricated.
- A missing value is not zero. Where required evidence is absent, the assessment displays the missing input or withholds a calculated quantity.
- Current 60-day sales pace is descriptive historical velocity, not a demand forecast.
- A weighted-cost floor is not an optimal markdown price.
- Customer gross profit is not customer contribution or net profit.
- Recommendations do not execute purchases, price changes, markdowns, fulfillment, payments, or debt actions.

## Release gate

The assessment layer remains **partially implemented**. The implemented functionality is useful for internal review, but it does not satisfy every acceptance criterion in the target requirements. In particular, complete cash-flow analysis, servicing-cost attribution, external competitive data, advanced liquidity stress testing, recommendation-specific evidence snapshots, and automated forecast-error analysis remain incomplete. Manual owner decision and outcome history is implemented. Do not mark the Business Quality Assessment complete until these capabilities are either implemented with auditable source data and tests or explicitly removed from the approved product requirements.
