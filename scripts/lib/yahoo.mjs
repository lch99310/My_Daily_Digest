// Yahoo Finance public endpoints (no API key, ~best-effort).
// As of mid-2023 the v7 /quote endpoint requires a crumb cookie and 401s
// without it. The v8 /chart endpoint is still open and exposes the live
// quote inside its `meta` block, so we use chart for live prices. quoteSummary
// v10 is also crumb-gated for many tickers; we catch failures and the caller
// falls back to cached fundamentals in config/stock-tickers.json.

const UA = 'Mozilla/5.0 (compatible; finance-digest/1.0)';
const TIMEOUT = 12_000;

async function getJson(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, 'Accept': 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// Live quotes via v8 chart endpoint (works without crumb). One request per
// symbol — N requests but each is small and we run them in parallel.
export async function fetchQuotes(symbols) {
  const results = await Promise.allSettled(symbols.map(async (sym) => {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=5d&interval=1d`;
    const data = await getJson(url);
    const result = data.chart?.result?.[0];
    const meta = result?.meta;
    if (!meta) throw new Error('no meta');

    // Yahoo chart meta has TWO "previous close" fields with very different
    // semantics:
    //   meta.previousClose       — the prior REGULAR session's close (what we
    //                              want for "yesterday vs today")
    //   meta.chartPreviousClose  — the close BEFORE the chart range starts.
    //                              For range=5d that's ~6 calendar days ago,
    //                              giving wildly wrong "daily" change values.
    // We prefer previousClose, then fall back to the second-to-last candle's
    // close (deterministic from time series), then chartPreviousClose as a
    // last resort.
    const closes = (result?.indicators?.quote?.[0]?.close || []).filter(Number.isFinite);
    const prevFromCandle = closes.length >= 2 ? closes[closes.length - 2] : undefined;
    const prevClose = Number.isFinite(meta.previousClose) ? meta.previousClose
                    : Number.isFinite(prevFromCandle)     ? prevFromCandle
                    : meta.chartPreviousClose;

    return {
      symbol: meta.symbol || sym,
      regularMarketPrice: meta.regularMarketPrice,
      regularMarketPreviousClose: prevClose,
      regularMarketTime: meta.regularMarketTime,
      currency: meta.currency,
      source: 'yahoo-chart',
    };
  }));
  return results.map((r, i) => {
    if (r.status === 'fulfilled') return r.value;
    console.warn(`  yahoo quote ${symbols[i]} failed: ${r.reason?.message}`);
    return { symbol: symbols[i], error: r.reason?.message };
  });
}

// Map Yahoo-format ticker → Stooq-format. Stooq uses lowercase + exchange
// suffix that doesn't match Yahoo's: US has no suffix → .us, ASX .AX → .au,
// HKEX .HK → .hk, LSE .L → .uk, TSE .T → .jp.
function toStooqSymbol(yahooSymbol) {
  const s = yahooSymbol.toLowerCase();
  if (s.endsWith('.ax')) return s.replace(/\.ax$/, '.au');
  if (s.endsWith('.hk')) return s;  // Stooq already uses .hk
  if (s.endsWith('.l'))  return s.replace(/\.l$/,  '.uk');
  if (s.endsWith('.t'))  return s.replace(/\.t$/,  '.jp');
  return `${s}.us`;
}

// Stooq CSV fallback for live prices (no auth, no rate limit headaches).
// CSV format with f=sd2t2ohlc:  Symbol,Date,Time,Open,High,Low,Close
export async function fetchQuotesStooq(symbols) {
  const stooqSyms = symbols.map(toStooqSymbol).join(',');
  const url = `https://stooq.com/q/l/?s=${stooqSyms}&f=sd2t2ohlc&h&e=csv`;
  const res = await fetch(url, {
    headers: { 'User-Agent': UA },
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!res.ok) throw new Error(`Stooq HTTP ${res.status}`);
  const csv = await res.text();
  const lines = csv.trim().split('\n').slice(1);
  return lines.map(line => {
    const cols = line.split(',');
    const date = (cols[1] || '').trim();
    const epoch = date ? Math.floor(new Date(date + 'T16:00:00Z').getTime() / 1000) : undefined;
    // Strip exchange suffix so caller can match against original Yahoo symbol.
    const stooqSym = (cols[0] || '').toLowerCase();
    const yahooSym = stooqSym
      .replace(/\.us$/, '')
      .replace(/\.au$/, '.AX')
      .replace(/\.hk$/, '.HK')
      .replace(/\.uk$/, '.L')
      .replace(/\.jp$/, '.T')
      .toUpperCase();
    return {
      symbol: yahooSym,
      regularMarketPrice: Number(cols[6]),
      regularMarketPreviousClose: Number(cols[3]),  // Open as crude proxy
      regularMarketTime: epoch,
      source: 'stooq',
    };
  }).filter(q => Number.isFinite(q.regularMarketPrice));
}

// Best-effort quote fetch: Yahoo chart first, Stooq fills gaps.
export async function fetchQuotesResilient(symbols) {
  let primary = [];
  try {
    primary = await fetchQuotes(symbols);
  } catch (err) {
    console.warn(`Yahoo chart batch failed: ${err.message}`);
  }
  const ok = new Map(primary.filter(q => Number.isFinite(q.regularMarketPrice)).map(q => [q.symbol, q]));
  const missing = symbols.filter(s => !ok.has(s));
  if (missing.length === 0) return [...ok.values()];

  console.log(`Falling back to Stooq for ${missing.length} symbol(s): ${missing.join(', ')}`);
  try {
    const stooq = await fetchQuotesStooq(missing);
    for (const q of stooq) ok.set(q.symbol, q);
  } catch (err) {
    console.warn(`Stooq fallback failed: ${err.message}`);
  }
  return symbols.map(s => ok.get(s) || { symbol: s, error: 'all sources failed' });
}

export async function fetchSummary(symbol, modules) {
  const m = modules.join(',');
  const url = `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=${m}`;
  const data = await getJson(url);
  return data.quoteSummary?.result?.[0] || {};
}

// Pull as many fundamentals as Yahoo will give us. Each field is best-effort;
// missing values stay undefined so the caller can blend with cached config.
export async function fetchFundamentals(symbol) {
  const out = { symbol };

  try {
    const summary = await fetchSummary(symbol, [
      'defaultKeyStatistics',
      'financialData',
      'earningsTrend',
      'price',
    ]);

    const keyStats   = summary.defaultKeyStatistics || {};
    const finData    = summary.financialData || {};
    const earnTrend  = summary.earningsTrend?.trend || [];

    out.eps              = num(keyStats.trailingEps);
    out.beta             = num(keyStats.beta);
    out.sharesOutstanding = num(keyStats.sharesOutstanding);
    out.operatingCashflow = num(finData.operatingCashflow);
    out.freeCashflow      = num(finData.freeCashflow);

    // earningsTrend includes a "+5y" period with growth.raw as a decimal.
    const fiveYr = earnTrend.find(t => t.period === '+5y');
    out.growth5y = num(fiveYr?.growth);
  } catch (err) {
    console.warn(`  ${symbol} fundamentals fetch failed: ${err.message}`);
  }

  return out;
}

// Helper — Yahoo wraps numbers as `{ raw, fmt, longFmt }`; pull `.raw`.
function num(field) {
  if (field == null) return undefined;
  if (typeof field === 'number') return Number.isFinite(field) ? field : undefined;
  if (typeof field === 'object' && Number.isFinite(field.raw)) return field.raw;
  return undefined;
}

// ^TNX is the 10Y Treasury Yield in percent (e.g. 4.30). Divide by 100 → decimal.
export async function fetch10YTreasury() {
  try {
    const quotes = await fetchQuotesResilient(['^TNX']);
    const tnx = quotes[0]?.regularMarketPrice;
    if (!Number.isFinite(tnx)) return undefined;
    return tnx / 100;
  } catch (err) {
    console.warn(`  10Y treasury fetch failed: ${err.message}`);
    return undefined;
  }
}

// Historical close prices via chart API. range: '5y', interval: '1mo' for monthly.
// Returns [{ date: 'YYYY-MM-DD', value: number }, ...] sorted ascending.
export async function fetchHistory(symbol, { range = '5y', interval = '1mo' } = {}) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}`;
  const data = await getJson(url);
  const result = data.chart?.result?.[0];
  if (!result) return [];
  const ts     = result.timestamp || [];
  const closes = result.indicators?.quote?.[0]?.close || [];
  return ts.map((t, i) => {
    const v = closes[i];
    if (!Number.isFinite(v)) return null;
    return { date: new Date(t * 1000).toISOString().slice(0, 10), value: v };
  }).filter(Boolean);
}

// One year of daily candles plus dividend events, for the AU value digest:
// last close, previous close, 52-week range and trailing dividends. Same open
// v8 chart endpoint as fetchQuotes; `events=div` adds the dividend history.
// Returns dividends as [{ date: 'YYYY-MM-DD', amount }] in the quote currency.
export async function fetchQuoteDetail(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1y&interval=1d&events=div`;
  const data = await getJson(url);
  const result = data.chart?.result?.[0];
  const meta = result?.meta;
  if (!meta) throw new Error('no meta');
  const q = result.indicators?.quote?.[0] || {};
  const lows   = (q.low   || []).filter(Number.isFinite);
  const highs  = (q.high  || []).filter(Number.isFinite);
  // range=1y carries no meta.previousClose, and Yahoo appends the live
  // session as an extra candle with the same close as the last daily one, so
  // "second-to-last candle" can be the same day. Take the last close from an
  // EARLIER exchange-local date than the latest quote instead.
  const tz = meta.exchangeTimezoneName || 'UTC';
  const dayOf = sec => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(sec * 1000));
  const lastDay = Number.isFinite(meta.regularMarketTime) ? dayOf(meta.regularMarketTime) : undefined;
  let prevFromCandle;
  const ts = result.timestamp || [];
  for (let i = ts.length - 1; i >= 0; i--) {
    const c = q.close?.[i];
    if (Number.isFinite(c) && lastDay && dayOf(ts[i]) < lastDay) { prevFromCandle = c; break; }
  }
  const dividends = Object.values(result.events?.dividends || {})
    .filter(d => Number.isFinite(d?.amount) && Number.isFinite(d?.date))
    .map(d => ({ date: new Date(d.date * 1000).toISOString().slice(0, 10), amount: d.amount }))
    .sort((a, b) => a.date.localeCompare(b.date));
  return {
    symbol: meta.symbol || symbol,
    price: meta.regularMarketPrice,
    prevClose: Number.isFinite(meta.previousClose) ? meta.previousClose : prevFromCandle,
    time: meta.regularMarketTime,
    currency: meta.currency,
    low52: Number.isFinite(meta.fiftyTwoWeekLow) ? meta.fiftyTwoWeekLow : (lows.length ? Math.min(...lows) : undefined),
    high52: Number.isFinite(meta.fiftyTwoWeekHigh) ? meta.fiftyTwoWeekHigh : (highs.length ? Math.max(...highs) : undefined),
    dividends,
  };
}
