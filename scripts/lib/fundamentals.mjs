// Statement-based per-share numbers and price-to-sales maths for the stock
// digest. Pure functions only (no network) so scripts/test-stock-valuation.mjs
// can check them offline. The statements come from fetchStatements (yahoo.mjs).

// Listing currency by Yahoo suffix: a card always shows its market's currency.
export function listingCurrency(symbol) {
  if (symbol.endsWith('.AX')) return 'AUD';
  if (symbol.endsWith('.HK')) return 'HKD';
  if (symbol.endsWith('.SS') || symbol.endsWith('.SZ')) return 'CNY';
  return 'USD';
}

// `perUsd` maps currency → units per 1 USD. Returns undefined, never an
// unconverted number, when a rate is missing.
export function convert(amount, from, to, perUsd) {
  if (!Number.isFinite(amount)) return undefined;
  if (from === to) return amount;
  const a = from === 'USD' ? 1 : perUsd[from];
  const b = to === 'USD' ? 1 : perUsd[to];
  if (!(a > 0) || !(b > 0)) return undefined;
  return amount / a * b;
}

// EPS and FCF per LISTED unit, in the listing currency. `sharesPerUnit` is the
// ordinary shares behind one listed unit (TSM 5, SKHY 0.1, HSAI 8; default 1).
// EPS uses normalized income: Alphabet's reported profit held $129B of one-off
// investment gains in the year to 2026-09.
export function perShare(st, { symbol, sharesPerUnit = 1, perUsd }) {
  if (!st || !(st.shares > 0)) return {};
  const income = Number.isFinite(st.normalizedIncome) ? st.normalizedIncome : st.netIncome;
  const conv = x => convert(Number.isFinite(x) ? x / st.shares * sharesPerUnit : undefined,
    st.currency, listingCurrency(symbol), perUsd);
  return { eps: conv(income), fcfPerShare: conv(st.freeCashFlow), asOf: st.asOf };
}

// True when the newest close is older than `maxHours`: the market was shut since
// the last send, so today's cards would repeat the previous ones.
export function isStaleClose(epochSeconds, maxHours, now = Date.now()) {
  const times = epochSeconds.filter(Number.isFinite);
  return times.length > 0 && now / 1000 - Math.max(...times) > maxHours * 3600;
}

export function median(values) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (v.length === 0) return undefined;
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

export function priceToSales({ symbol, price, shares, st, perUsd }) {
  const revenue = convert(st?.revenue, st?.currency, listingCurrency(symbol), perUsd);
  if (!(price > 0) || !(shares > 0) || !(revenue > 0)) return undefined;
  return price * shares / revenue;
}

// Position against peers in the same group. Median, not mean: with 3-4 names
// one extreme multiple drags the mean and mislabels everyone else.
export function comparePeers(ps, peerValues, { band = 0.15, minPeers = 3 } = {}) {
  const peers = peerValues.filter(Number.isFinite);
  if (!Number.isFinite(ps) || peers.length === 0) return null;
  const mid = median(peers);
  const gap = ps / mid - 1;
  const rank = 1 + peers.filter(p => p > ps).length;   // 1 = most expensive
  let label = null;
  if (peers.length >= minPeers) label = gap > band ? '偏貴' : gap < -band ? '便宜' : '合理';
  return { median: mid, gap, rank, of: peers.length + 1, label };
}

// A loss-making name leaves P/S only when one year of operating profit AND free
// cash flow are positive and P/E is low enough for the formula to mean
// something. (Unitree: both positive, P/E near 500.)
export function readyForFairPrice(st, { price, eps, maxPe = 100 }) {
  const operating = st?.operatingIncome > 0;
  const cash = st?.freeCashFlow > 0;
  const pe = eps > 0 && price > 0 ? price / eps : undefined;
  return { operating, cash, pe, ready: operating && cash && Number.isFinite(pe) && pe <= maxPe };
}
