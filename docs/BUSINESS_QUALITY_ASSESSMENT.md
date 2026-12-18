# Business Quality Assessment

## Implementation status

This document defines requirements, not proof of implementation. Compare the current code against [Business Quality Implementation Status](BUSINESS-QUALITY-IMPLEMENTATION-STATUS.md) before claiming any capability is complete.

## Purpose

Builda evaluates the quality and durability of the business that produces its financial results. It is not merely a bookkeeping, inventory, or reporting tool.

The assessment layer turns the existing accounting, inventory, customer, supplier, debt, and forecasting records into evidence-based decision support. It must not replace the deterministic ledger or silently execute business decisions.

## Governing principles

1. **Value creation:** Evaluate whether the business provides products or services customers genuinely want and whether delivered value is supported by observable evidence.
2. **Value capture:** Evaluate whether the business retains sufficient contribution and cash flow to sustain operations, compensate risk, reinvest, and build owner wealth.
3. **Integrity:** Recommendations must not depend on deception, fabricated evidence, undisclosed material defects, or misleading product claims. Protecting legitimate trade secrets, supplier terms, and internal margins is compatible with honest customer-facing representations.
4. **Capital allocation:** Compare uses of scarce capital by expected risk-adjusted return, liquidity impact, time horizon, and reversibility. Growth is not automatically desirable.
5. **Customer economics:** Evaluate profitable, durable customer relationships rather than raw transaction count, revenue, or loyalty labels. Include servicing cost, payment behavior, concentration, repeat intervals, and contribution.
6. **Competitive position:** Assess differentiation, pricing power, substitutability, switching costs, distribution, supplier access, and other defensible advantages. A good product alone does not establish a good business.
7. **Resilience:** Evaluate liquidity, obligations, leverage, concentration, supplier dependence, inventory exposure, and downside scenarios. Protect business continuity before recommending discretionary expansion.
8. **Adaptability:** Update recommendations when observed results contradict assumptions. Record decisions and compare expected outcomes with actual outcomes.

## Assessment dimensions

### 1. Economic performance

Track revenue quality, gross profit, contribution margin, operating expenses, operating cash flow, owner earnings where supportable, return on invested capital where inputs are complete, and the cash conversion cycle.

Do not equate revenue, accounting profit, cash balance, or growth with wealth creation. Clearly distinguish realized results from forecasts and estimates.

### 2. Customer economics

Track customer purchase history, repeat intervals, lifetime spend, contribution where costs can be attributed, payment behavior, retention, lost demand, and revenue/profit concentration.

Do not assume frequent customers are necessarily profitable or that high spending implies high value. Do not create customer-facing product recommendations; customer records exist for owner-side business analysis.

### 3. Operational efficiency

Evaluate inventory turnover, age, sell-through, stockout/lost-sales evidence, purchasing cadence, supplier lead times where known, shrinkage, waste, and working capital tied up in stock. Record supplier-specific lead times and minimum order quantities (MOQ) when known. Unknown supplier terms must remain unknown.

A 30-day inventory age is an evaluation trigger, not an automatic alert, markdown, or disposal instruction. Compare holding, discounting, bundling, liquidation, and continued sale at current price. Estimate net proceeds, contribution, carrying cost, expected time to sale, and the cost of replacing the inventory. Recommend a discount only when evidence supports it and the proposed price does not create an unexplained or avoidable loss.

Replenishment recommendations must account for observed sales velocity, current usable stock, committed/incoming orders, cash obligations, and forecast confidence. Apply the latest known supplier-specific lead time and MOQ to reorder planning. Missing terms reduce confidence and must be surfaced; do not assume a universal minimum. Never invent demand or recommend unsupported quantities.

### 4. Financial resilience

Evaluate cash runway, near-term obligations, debt service, reserve adequacy, liquidity under stress, customer/supplier concentration, and sensitivity to changes in demand, costs, and lead times.

Distinguish expected return from risk of ruin. Do not recommend an otherwise attractive investment or purchase if it creates an unacceptable threat to the business's ability to meet obligations. Show base, downside, and (when useful) upside scenarios with assumptions.

### 5. Competitive position

Where reliable data exists, assess:
- Customer-perceived and demonstrable differentiation.
- Price positioning and pricing power.
- Substitutes and ease of switching.
- Competitor alternatives and relevant market prices.
- Brand/reputation evidence and repeat purchasing.
- Supplier access, distribution, operational know-how, and scale advantages.
- Vulnerabilities that could erase margins or customer demand.

Do not fabricate competitor data or infer a moat from brand presence alone. Mark unavailable evidence as unknown and state what data would improve the assessment.

## Pricing and discount analysis

Pricing recommendations should distinguish cost-based floors, competitive reference points, customer value, and observed willingness to pay. No single method is universally correct.

For each proposed price or discount, show where possible:
- Current and proposed selling price.
- Unit cost and cost basis.
- Gross margin and contribution after attributable variable costs.
- Break-even price and incremental cash impact.
- Expected volume/sell-through assumptions.
- Effect on existing customers, inventory replacement, and future pricing expectations.

A fair price does not mean the lowest possible price. The business may pursue strong margins, negotiate aggressively, and decline unprofitable transactions, provided representations are honest and agreed obligations are fulfilled. Discounts should be treated as investments with measurable economics, not automatic rewards for loyalty.

## Recommendation contract

Every material recommendation must include:

1. **Action:** A specific, understandable proposed decision.
2. **Reason:** The business objective and why action is preferable to alternatives.
3. **Evidence:** The exact records, periods, and metrics supporting it.
4. **Assumptions:** Explicit assumptions, including missing inputs.
5. **Expected impact:** Estimated effects on cash, contribution, inventory, risk, and time horizon as relevant.
6. **Alternatives:** Material alternatives considered, including doing nothing.
7. **Uncertainty:** Confidence level, data limitations, and sensitivity to key assumptions.
8. **Downside:** Plausible adverse outcomes and any stop conditions.
9. **Approval:** Owner approval required before consequential action.
10. **Outcome review:** Record the owner's decision and compare actual results with the recommendation's expected outcome.

Recommendations must be advisory and explainable. They must never silently execute purchases, price changes, markdowns, transfers, payments, debt actions, or fulfillment.

## Learning from decisions

Maintain an auditable decision history containing the recommendation, evidence snapshot, assumptions, forecast, owner decision, any override and reason, and subsequent observed outcome.

Evaluate forecast error and recommendation outcomes over time. Identify systematic bias (for example, demand overestimation or markdowns that unnecessarily sacrifice margin). Do not treat correlation as proof of causation or claim a recommendation succeeded merely because revenue later increased.

The system may improve its estimates from accumulated evidence, but financial records and accounting calculations remain deterministic and authoritative. Any model-derived estimate must be labeled as such and must not rewrite historical facts.

## Data integrity and safety constraints

- Unknown values remain unknown; never coerce missing data to zero.
- Use integer USD cents for money and preserve the engine's established quantity/cost precision.
- Preserve provenance: every material input should be traceable to a ledger event, inventory record, customer/supplier record, or explicitly labeled external source.
- Separate actuals, estimates, forecasts, and scenario assumptions.
- Do not present stale or incomplete competitor/market data as current.
- Respect owner authorization and per-owner data isolation.
- Keep corrections auditable and reversible; never silently rewrite historical events.
- Do not expose confidential supplier terms, customer records, or internal economics to customers.

## Acceptance criteria

The assessment layer is not complete until tests demonstrate that:

- It can distinguish revenue, gross profit, contribution, operating cash flow, and owner earnings without conflating them.
- It does not label a high-revenue, low-contribution customer as highly profitable.
- It accounts for servicing costs and payment behavior when customer profitability inputs exist, and explicitly marks missing inputs otherwise.
- It evaluates multiple inventory dispositions and does not automatically markdown stock at day 30.
- Replenishment calculations account for current stock, incoming orders, demand evidence, supplier-specific MOQ, cash obligations, and uncertainty; unknown delivery lead time reduces timing confidence but does not block recommendations.
- Pricing and discount recommendations expose their cost basis, contribution effects, and assumptions.
- Competitive assessments never invent missing competitor or market data.
- Downside scenarios can veto recommendations that threaten liquidity or business continuity.
- Every recommendation is explainable, owner-approved, auditable, and reviewable against actual outcomes.
- Missing, stale, contradictory, or incomplete data reduces confidence rather than being silently filled in.
- Regression, persistence, authorization, and integration tests cover the new behavior before production deployment.

This document defines product requirements. It does not claim that these capabilities are already implemented. Implementation status must be reported separately and backed by tests.

## Inventory lot and supplier terms

Inventory lots retain receipt date, supplier, original acquisition cost and remaining quantity/cost. FIFO depletion explains the age and provenance of remaining stock; official COGS and carrying value remain weighted-average ledger calculations. A 30-day review includes holding, controlled discount, bundling, liquidation and discontinuation as owner-reviewed alternatives. No markdown is automatic. A weighted-cost floor is not an optimal markdown price; optimal pricing requires observed price-response evidence or an explicit defensible demand assumption.

Supplier-specific lead time and MOQ are optional recorded inputs. Replenishment identifies the latest known supplier, displays recorded terms and surfaces missing terms. It withholds a purchase quantity when incoming stock, available cash or required supplier constraints are not established.

## Disposition decision boundary

The 30-day review surfaces holding, controlled markdown, bundling, liquidation and discontinuation as owner-reviewed alternatives. It may calculate a weighted-cost break-even floor, but does not claim that floor is an optimal markdown price. No demand lift, price elasticity or markdown optimum is inferred without observed price-response evidence. No automatic price changes occur.
