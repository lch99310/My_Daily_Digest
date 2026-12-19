// Owner-earnings valuation for the AU value digest (au-value-digest.mjs).
//
// Buffett's definition: a business is worth the cash it will hand its owners
// over its remaining life, discounted to today. We use a two-stage model:
//   - years 1..N: owner earnings grow at g
//   - after N: a perpetuity growing at min(terminalCap, g) — the terminal rate
//     never exceeds the first-stage rate, so a slow grower is not assumed to
//     speed up later (2026-12-18 correction: a2 Milk, Vicinity).
// Owner earnings are AFTER interest (they start from net profit, or AFFO for
// property trusts), so net debt is NOT deducted again. Net cash that earns
// interest outside the operating business may be added back (a2 Milk), in
// which case its interest income must already be removed from the earnings.
//
// All inputs are in the company's reporting currency; conversion to AUD per
// ASX unit (incl. CDI ratio) happens in the caller.

export function dcfValue(oe, g, r, { years = 10, terminalCap = 0.03 } = {}) {
  const gT = Math.min(terminalCap, g);
  if (!(r > gT)) return NaN;
  let v = 0;
  let c = oe;
  for (let t = 1; t <= years; t++) {
    c *= 1 + g;
    v += c / (1 + r) ** t;
  }
  v += (c * (1 + gT)) / (r - gT) / (1 + r) ** years;
  return v;
}

// Value per share in reporting currency.
//   v: { ownerEarningsPerShare } or { ownerEarningsM, sharesM, netCashM? }
export function valuePerShare(v, g, r, opts) {
  if (Number.isFinite(v.ownerEarningsPerShare)) {
    return dcfValue(v.ownerEarningsPerShare, g, r, opts);
  }
  if (!Number.isFinite(v.ownerEarningsM) || !(v.sharesM > 0)) return NaN;
  const ev = dcfValue(v.ownerEarningsM, g, r, opts);
  return (ev + (v.netCashM || 0)) / v.sharesM;
}

// The annual return a buyer at `pricePerShare` (reporting currency) earns if
// the business grows at g: the r at which value equals price. Bisection —
// value falls monotonically as r rises.
export function impliedReturn(v, g, pricePerShare, opts = {}) {
  if (!(pricePerShare > 0)) return NaN;
  const gT = Math.min(opts.terminalCap ?? 0.03, g);
  let lo = gT + 1e-4;
  let hi = 0.6;
  if (valuePerShare(v, g, hi, opts) > pricePerShare) return hi;
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    if (valuePerShare(v, g, mid, opts) > pricePerShare) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}
