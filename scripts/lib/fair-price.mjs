// CK Investment three-step fair-price formula.
//   Step 1: future value (5yr) = today × (1 + growth)^horizon
//   Step 2: future price        = future value × multiplier (PEG-derived)
//   Step 3: fair today          = future price ÷ (1 + requiredReturn)^horizon
// requiredReturn comes from CAPM: riskFree + beta × equityRiskPremium.

function _ckDiscount({ today, growth, multiplier, beta, riskFree, erp, horizon }) {
  const inputs = [today, growth, multiplier, beta, riskFree, erp, horizon];
  if (!inputs.every(Number.isFinite)) return null;
  if (today <= 0 || horizon <= 0) return null;

  const requiredReturn = riskFree + beta * erp;
  const futureValue    = today * Math.pow(1 + growth, horizon);
  const futurePrice    = futureValue * multiplier;
  const fairToday      = futurePrice / Math.pow(1 + requiredReturn, horizon);

  return { fairToday, requiredReturn, futureValue, futurePrice, multiplier };
}

// growth as decimal (0.35 = 35%). PEG-derived P/E = (growth * 100) * pegMult,
// at most exitPeCap. Growth is used twice (compounding AND the exit P/E), so
// without a cap a 34% grower was given 66x earnings five years out.
// `today` is EPS or FCF per share; null when it is not positive.
export function calcFairPrice({ today, growth, beta, riskFree, erp = 0.06, pegMult = 1.25, horizon = 5, exitPeCap = Infinity }) {
  const multiplier = Math.min((growth * 100) * pegMult, exitPeCap);
  return _ckDiscount({ today, growth, multiplier, beta, riskFree, erp, horizon });
}

// Scenario values for one per-share figure. Growth is the company's own and is
// not capped; only the exit P/E is.
export function valueRange(today, params, globals) {
  const out = {};
  for (const [key, s] of Object.entries(globals.scenarios)) {
    out[key] = calcFairPrice({
      ...params, today,
      growth: params.growth * s.growthMult,
      pegMult: params.pegMult * s.pegMult,
      erp: params.erp * s.erpMult,
      exitPeCap: globals.exitPeCap,
    })?.fairToday;
  }
  return out;
}

// Same words in both stock digests.
export const LIGHT_LABEL = { '🟢': '便宜', '🟡': '合理', '⚪': '偏貴' };

// EPS sets the colour; FCF can only withhold green. Cyclicals never go green:
// their P/E is lowest at the earnings peak.
export function signalLight({ price, eps, fcf, cyclical }) {
  if (!(price > 0) || !Number.isFinite(eps.base)) return '⚪';
  if (!cyclical && price <= eps.bear && price <= fcf.bear) return '🟢';
  return price <= eps.base ? '🟡' : '⚪';
}

// Yearly growth at which the base-case value equals today's price.
export function impliedGrowth(price, today, params, globals) {
  if (!(price > 0) || !(today > 0)) return undefined;
  const value = g => calcFairPrice({ ...params, today, growth: g, exitPeCap: globals.exitPeCap })?.fairToday;
  let lo = 0.001, hi = 1;
  if (!(value(hi) >= price)) return undefined;
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    if (value(mid) < price) lo = mid; else hi = mid;
  }
  return hi;
}
