import { stockRiskDate } from '../builda-engine.mjs';

const DAY = 86400000;
const WINDOW_DAYS = 60;
const grams = (nanograms) => nanograms / 1e9;
const money = (cents) => '$' + (cents / 100).toFixed(2);
const round = (value, places = 2) => Number(value.toFixed(places));
const dateDays = (later, earlier) => Math.floor((Date.parse(later + 'T00:00:00Z') - Date.parse(earlier + 'T00:00:00Z')) / DAY);
const windowStart = (today, days) => new Date(Date.parse(today + 'T00:00:00Z') - days * DAY).toISOString().slice(0, 10);

function unitEconomics(product) {
  const stockGrams = grams(product.weight);
  return {
    stockGrams,
    costPerGramCents: stockGrams > 0 ? product.cost / stockGrams : null,
    historicPricePerGramCents: product.sold > 0 ? product.revenue / grams(product.sold) : null,
  };
}

function stockDisposition(product, sales, today, batches = []) {
  const anchor = stockRiskDate(product);
  if (!anchor || dateDays(today, anchor) < 30) return null;
  const { stockGrams, costPerGramCents, historicPricePerGramCents } = unitEconomics(product);
  const since = windowStart(today, WINDOW_DAYS);
  const recent = sales.filter((sale) => sale.product === product.name && sale.date >= since && sale.date <= today);
  const recentSoldGrams = grams(recent.reduce((sum, sale) => sum + sale.quantity, 0));
  const dailyVelocity = recentSoldGrams / WINDOW_DAYS;
  const daysToClear = dailyVelocity > 0 ? stockGrams / dailyVelocity : null;
  const priceScenarios = historicPricePerGramCents === null || costPerGramCents === null ? [] :
    [0, 10, 20].map((discountPercent) => {
      const pricePerGramCents = historicPricePerGramCents * (1 - discountPercent / 100);
      const contributionPerGramCents = pricePerGramCents - costPerGramCents;
      return {
        discountPercent,
        pricePerGramCents: round(pricePerGramCents),
        contributionPerGramCents: round(contributionPerGramCents),
        grossMargin: pricePerGramCents > 0 ? round(contributionPerGramCents / pricePerGramCents, 4) : null,
        grossContributionAtCurrentStockCents: Math.round(contributionPerGramCents * stockGrams),
        belowWeightedCost: contributionPerGramCents < 0,
        lossAtCurrentStockCents: Math.max(0, Math.round(-contributionPerGramCents * stockGrams)),
      };
    });
  let action, rationale;
  if (dailyVelocity <= 0) {
    action = 'REVIEW DISCONTINUATION OR HOLD; PAUSE REORDERING';
    rationale = 'No sale is recorded in the last 60 days. A markdown would change price without evidence that lower pricing will create demand. Review product condition, presentation, and whether demand was recorded completely.';
  } else if (daysToClear > 60) {
    action = 'COMPARE HOLDING WITH A CONTROLLED MARKDOWN';
    rationale = `At the recorded 60-day sales pace, current stock would take approximately ${Math.ceil(daysToClear)} days to clear. This is a straight-line historical-rate calculation, not a demand forecast.`;
  } else {
    action = 'HOLD; MONITOR SELL-THROUGH';
    rationale = `At the recorded 60-day sales pace, current stock would take approximately ${Math.ceil(daysToClear)} days to clear. The recorded rate alone does not justify sacrificing price.`;
  }
  const priceUnit = product.inventoryUnit ?? 'g';
  const priceGuidance = priceScenarios.length
    ? `Historic realized price: ${money(historicPricePerGramCents)}/${priceUnit}. Current weighted cost: ${money(costPerGramCents)}/${priceUnit}. The 0%, 10%, and 20% price scenarios are comparisons only; no demand lift, carrying cost, or markdown optimum can be inferred from current records.`
    : 'Insufficient realized price or current cost history to calculate defensible price scenarios.';
  return {
    type: 'stock_disposition', product: product.name, stockGrams: round(stockGrams, 3),
    stockCostCents: product.cost, daysSinceActivity: dateDays(today, anchor),
    recentSoldGrams: round(recentSoldGrams, 3), recentSold: round(recentSoldGrams, 3),
    recentDailySalesGrams: dailyVelocity > 0 ? round(dailyVelocity, 3) : null,
    recentDailySales: dailyVelocity > 0 ? round(dailyVelocity, 3) : null,
    estimatedDaysToClear: daysToClear === null ? null : Math.ceil(daysToClear),
    action, rationale, priceGuidance, priceScenarios,
    dispositionComparisons: [
      {
        disposition: 'hold',
        status: priceScenarios.length ? 'quantified' : 'insufficient_data',
        estimatedDaysToClear: daysToClear === null ? null : Math.ceil(daysToClear),
        grossContributionAtCurrentStockCents: priceScenarios[0]?.grossContributionAtCurrentStockCents ?? null,
        rationale: 'Retains the current realized price. Clearance timing is a straight-line calculation from recorded 60-day sales, not a forecast.',
      },
      {
        disposition: 'controlled_markdown',
        status: priceScenarios.length ? 'sensitivity_only' : 'insufficient_data',
        scenarios: priceScenarios.filter((scenario) => scenario.discountPercent > 0),
        rationale: '10% and 20% are price sensitivities only. No demand response is assumed. Any scenario below weighted cost exposes the estimated loss explicitly and requires owner approval.',
      },
      {
        disposition: 'bundle',
        status: 'requires_owner_inputs',
        rationale: 'Not quantified: Builda has no configured bundle composition, companion-product allocation or bundle selling price for this stock.',
        missingInputs: ['bundle contents', 'bundle selling price', 'companion-product cost allocation'],
      },
      {
        disposition: 'liquidate',
        status: 'requires_owner_inputs',
        rationale: 'Not quantified: no liquidation offer, clearance price or disposal recovery value is recorded.',
        missingInputs: ['liquidation or clearance price', 'any disposal/recovery cost'],
      },
      {
        disposition: 'discontinue',
        status: dailyVelocity <= 0 ? 'review_recommended' : 'owner_review',
        remainingStockCostCents: product.cost,
        rationale: dailyVelocity <= 0
          ? 'No sale is recorded in the last 60 days. Pause reordering and review whether to sell down or retire the product.'
          : 'Review whether the product still belongs in the catalog; remaining stock and its carrying cost stay visible until disposition is recorded.',
      },
    ],
    alternatives: ['Continue at current price', 'Controlled markdown', 'Bundle with another product', 'Liquidate', 'Discontinue', 'Hold and reassess'],
    breakEvenFloorPriceCents: costPerGramCents === null ? null : Math.ceil(costPerGramCents), priceUnit,
    priceDecision: historicPricePerGramCents === null || costPerGramCents === null
      ? 'No defensible markdown price: realized price or current cost is missing.'
      : historicPricePerGramCents <= costPerGramCents
        ? 'No discount is recommended: realized price is already at or below weighted cost.'
        : 'Weighted-cost floor is available, but an optimal markdown cannot be inferred without observed price-response evidence. Owner approval is required.',
    inventoryUnit: product.inventoryUnit ?? 'g',
    missingInputs: ['price elasticity or observed response to prior discounts', 'carrying/storage cost', 'product condition and remaining shelf life where relevant'],
    confidence: dailyVelocity > 0 ? 'moderate: recorded sales and inventory only' : 'low: no recent sales signal',
    automaticAction: false,
  };
}

function customerEconomics(state) {
  const customers = state.customers ?? [];
  if (!customers.length) return [];
  const sales = state.sales ?? [];
  const totalIdentifiedRevenue = customers.reduce((sum, customer) => sum + customer.revenue, 0);
  const rows = customers.filter((customer) => customer.sales > 0).map((customer) => {
    const customerSales = sales.filter((sale) => sale.customer === customer.name).sort((a, b) => a.date.localeCompare(b.date));
    const intervals = customerSales.slice(1).map((sale, index) => dateDays(sale.date, customerSales[index].date));
    const grossProfitCents = customer.revenue - customer.cogs;
    return {
      name: customer.name, sales: customer.sales, revenueCents: customer.revenue,
      cogsCents: customer.cogs, grossProfitCents,
      grossMargin: customer.revenue > 0 ? round(grossProfitCents / customer.revenue, 4) : null,
      outstandingCents: customer.outstanding,
      revenueShare: totalIdentifiedRevenue > 0 ? round(customer.revenue / totalIdentifiedRevenue, 4) : null,
      averageDaysBetweenPurchases: intervals.length ? round(intervals.reduce((sum, n) => sum + n, 0) / intervals.length, 1) : null,
      contributionStatus: 'unknown: delivery, servicing, and other attributable costs are not allocated to individual customers',
    };
  }).sort((a, b) => b.grossProfitCents - a.grossProfitCents);
  return [{
    type: 'customer_economics', action: 'REVIEW CUSTOMER-LEVEL GROSS PROFIT AND CREDIT EXPOSURE',
    customers: rows,
    rationale: 'Customer revenue is shown alongside attributable product cost, gross profit, repeat interval, and outstanding balance. Gross profit is not contribution or net profit; customer-specific servicing costs are not currently recorded.',
    confidence: 'high for ledger revenue, product cost, sale count, and outstanding balance; incomplete for contribution profitability',
  }];
}

function financialResilience(state) {
  const summary = state.summary ?? {}, settings = state.settings, recommendations = [];
  const payables = (state.payables ?? []).filter((item) => item.domain === 'business' && item.balance > 0);
  const payableCents = payables.reduce((sum, item) => sum + item.balance, 0);
  if (settings && summary.businessCash < settings.businessReserve) {
    recommendations.push({
      type: 'liquidity_risk', action: 'RESTORE THE BUSINESS CASH RESERVE BEFORE DISCRETIONARY SPENDING',
      rationale: `Recorded business cash is ${money(summary.businessCash)} against your stated reserve of ${money(settings.businessReserve)}. The shortfall is ${money(settings.businessReserve - summary.businessCash)}.`,
      shortfallCents: settings.businessReserve - summary.businessCash,
      confidence: 'high: recorded cash and owner-defined reserve',
    });
  }
  if (payableCents > 0) recommendations.push({
    type: 'cash_priority', action: 'ACCOUNT FOR RECORDED BUSINESS PAYABLES',
    rationale: `${payables.length} business payable(s) remain open, totaling ${money(payableCents)}. Include these obligations before discretionary purchasing or owner draws.`,
    amountCents: payableCents, confidence: 'high: exact recorded balances',
  });
  if (summary.businessDebt > 0) recommendations.push({
    type: 'debt_review', action: 'COMPARE DEBT SERVICE WITH WORKING-CAPITAL NEEDS',
    rationale: `Recorded business debt is ${money(summary.businessDebt)}. Compare repayment against reserve requirements, payable due dates, and the cash needed to replace inventory; debt reduction should not create a liquidity failure.`,
    amountCents: summary.businessDebt,
    confidence: 'high: recorded debt balance; repayment priority depends on missing interest rates and due dates',
    missingInputs: ['interest rates', 'payment schedule and due dates'],
  });
  if (summary.businessReceivables > 0) recommendations.push({
    type: 'receivables_review', action: 'REVIEW COLLECTION OF RECORDED BUSINESS RECEIVABLES',
    rationale: `Recorded business receivables total ${money(summary.businessReceivables)}. This is an outstanding claim, not available cash; collection timing cannot be established without due dates and aging.`,
    amountCents: summary.businessReceivables,
    confidence: 'high: recorded balance; collection timing unknown',
    missingInputs: ['receivable due dates', 'receivable aging and collection status'],
  });
  if (summary.customerCreditLiability > 0) recommendations.push({
    type: 'customer_credit_liability', action: 'PRESERVE CASH FOR ISSUED CUSTOMER-CREDIT LIABILITY',
    rationale: `Issued customer credit remains a recorded liability of ${money(summary.customerCreditLiability)}. Do not treat it as deployable cash.`,
    amountCents: summary.customerCreditLiability,
    confidence: 'high: replayed customer-credit liability',
  });
  if (summary.loyaltyRewardPayable > 0) recommendations.push({
    type: 'loyalty_liability', action: 'ACCOUNT FOR PENDING LOYALTY REWARD PAYABLE',
    rationale: `Earned but unissued loyalty rewards carry a recorded payable of ${money(summary.loyaltyRewardPayable)}. Keep it visible in liquidity and reward-value decisions.`,
    amountCents: summary.loyaltyRewardPayable,
    confidence: 'high: replayed loyalty reward payable',
  });
  if (state.rewardValue == null && (state.loyaltyEntitlements ?? []).length > 0) recommendations.push({
    type: 'unpriced_loyalty_entitlement', action: 'DO NOT TREAT UNPRICED LOYALTY ENTITLEMENTS AS A ZERO-VALUE REWARD',
    rationale: `There are ${state.loyaltyEntitlements.length} earned unissued loyalty entitlements, but no owner-approved fixed reward value exists. The monetary obligation is not established and must remain unknown, not assumed to be zero.`,
    amountCents: null,
    confidence: 'high: entitlement count is recorded; monetary value is unknown',
    missingInputs: ['owner-approved fixed reward value'],
  });
  return recommendations;
}

function lotAging(product, batches, today) {
  const remainingLots = batches
    .filter((batch) => batch.productId === product.id && BigInt(batch.remainingQuantity ?? batch.quantity) > 0n)
    .map((batch) => ({
      date: batch.date,
      ageDays: dateDays(today, batch.date),
      supplier: batch.supplier ?? null,
      remainingQuantity: Number(BigInt(batch.remainingQuantity ?? batch.quantity)) / 1e9,
      remainingCostCents: Number(batch.remainingCost ?? batch.cost ?? 0),
      source: batch.source ?? 'openingStock',
    }))
    .sort((a, b) => b.ageDays - a.ageDays);
  if (!remainingLots.length) return null;
  const remainingCostCents = remainingLots.reduce((sum, lot) => sum + lot.remainingCostCents, 0);
  const oldest = remainingLots[0];
  return {
    type: 'inventory_lot_aging',
    product: product.name,
    inventoryUnit: product.inventoryUnit ?? 'g',
    action: oldest.ageDays >= 30 ? 'REVIEW AGING INVENTORY LOTS' : 'MONITOR INVENTORY LOT AGE',
    rationale: `Remaining inventory is tracked by receipt lot and displayed oldest first. Lot acquisition cost is FIFO provenance only; official inventory carrying value and COGS remain the ledger's weighted-average calculations.`,
    batchAging: remainingLots,
    batchCount: remainingLots.length,
    oldestLotAgeDays: oldest.ageDays,
    remainingQuantity: round(remainingLots.reduce((sum, lot) => sum + lot.remainingQuantity, 0), 3),
    remainingCostCents,
    confidence: 'high: recorded receipt dates, remaining lot quantities and acquisition costs',
  };
}

export function businessRecommendations(state, today = new Date().toISOString().slice(0, 10)) {
  const recommendations = [];
  for (const product of state.products ?? []) {
    const lots = lotAging(product, state.batches ?? [], today);
    if (lots) recommendations.push(lots);
    if (product.weight > 0) {
      const item = stockDisposition(product, state.sales ?? [], today, state.batches ?? []);
      if (item) recommendations.push(item);
    }
  }
  recommendations.push(...customerEconomics(state), ...financialResilience(state));
  return recommendations;
}

export function replenishmentAssessment(state, today = new Date().toISOString().slice(0, 10)) {
  const since = windowStart(today, WINDOW_DAYS);
  const activeCategories = new Set((state.categories ?? []).filter((category) => !category.archived).map((category) => category.id));
  return (state.products ?? []).filter((product) =>
    product.active !== false &&
    (!product.categoryId || activeCategories.has(product.categoryId)) &&
    (product.weight > 0 || product.sold > 0 || product.bought > 0),
  ).map((product) => {
    const sales = state.sales ?? [];
    const lifetimeSold = sales.filter((sale) => sale.product === product.name).reduce((sum, sale) => sum + sale.quantity, 0);
    const recent = sales.filter((sale) => sale.product === product.name && sale.date >= since && sale.date <= today);
    const recentSold = recent.reduce((sum, sale) => sum + sale.quantity, 0);
    const stockGrams = grams(product.weight), recentDailyGrams = grams(recentSold) / WINDOW_DAYS;
    const estimatedDaysOfStock = recentDailyGrams > 0 ? Math.ceil(stockGrams / recentDailyGrams) : null;
    const latestBatch = (state.batches ?? []).filter((batch) => batch.productId === product.id && batch.supplier).sort((a,b)=>b.seq-a.seq)[0];
    const supplier = latestBatch ? (state.suppliers ?? []).find((item) => item.name === latestBatch.supplier) : null;
    const minimumOrder = supplier?.minimumOrderQuantity != null ? `${supplier.minimumOrderQuantity} ${supplier.minimumOrderUnit}` : null;
    const stockAccumulating = recentSold > 0 && product.weight > recentSold;
    const recommendation = recentDailyGrams <= 0 ? 'DO NOT REORDER: no recent demand is recorded' :
      stockAccumulating ? 'DO NOT REORDER: current on-hand stock exceeds the last 60 days of recorded sales' :
      supplier?.leadTimeDays != null && estimatedDaysOfStock > supplier.leadTimeDays
        ? 'HOLD REORDER: recorded stock coverage exceeds the known supplier lead time'
        : 'REVIEW REORDER: recorded stock coverage is at or below known demand needs; verify incoming stock, MOQ, lead time, and cash';
    return {
      product: product.name, unit: product.inventoryUnit ?? 'g', currentStock: round(stockGrams, 3), currentStockGrams: (product.inventoryUnit ?? 'g') === 'unit' ? null : round(stockGrams, 3),
      recordedLifetimeSales: round(grams(lifetimeSold), 3), recordedLifetimeSalesGrams: (product.inventoryUnit ?? 'g') === 'unit' ? null : round(grams(lifetimeSold), 3),
      recentSold: round(grams(recentSold), 3), recentSoldGrams: (product.inventoryUnit ?? 'g') === 'unit' ? null : round(grams(recentSold), 3),
      recentDailySales: recentSold > 0 ? round(recentDailyGrams, 3) : null,
      recentDailySalesGrams: (product.inventoryUnit ?? 'g') === 'unit' ? null : (recentSold > 0 ? round(recentDailyGrams, 3) : null),
      estimatedDaysOfStock,
      recommendation, stockAccumulating,
      supplier: supplier?.name ?? latestBatch?.supplier ?? null, leadTimeDays: supplier?.leadTimeDays ?? null, minimumOrder,
      missingInputs: [...(supplier?.leadTimeDays == null ? ['supplier-specific lead time'] : []), ...(supplier?.minimumOrderQuantity == null ? ['supplier-specific minimum order quantity (MOQ)'] : []), 'confirmed incoming quantity', 'owner-approved cash allocation'],
      reason: `The 60-day sales pace is descriptive, not a demand forecast. ${stockAccumulating ? 'Current on-hand stock exceeds all recorded sales in the last 60 days, so replenishment is withheld unless the owner records a specific supply or demand reason. ' : ''}${supplier?.leadTimeDays != null ? 'Current stock coverage is compared with the recorded supplier lead time. ' : ''}Supplier lead time and MOQ are applied only when recorded for the latest known supplier. Missing terms remain unknown; no universal supplier term is assumed. A purchase quantity remains withheld until incoming stock and available cash are confirmed.`,
      confidence: recentSold > 0 ? (supplier?.leadTimeDays != null && supplier?.minimumOrderQuantity != null ? 'moderate: recorded demand and supplier terms' : 'low to moderate: supplier terms incomplete') : 'low: no recent sales signal',
      automaticAction: false,
    };
  });
}
