#!/usr/bin/env node
// ============================================================================
// Daily Stock Fair-Price Digest — stock-digest.mjs
// Pulls live quotes + statements from Yahoo, applies CK three-step formula
// to compute EPS-based and FCF-based fair prices, attaches recent per-ticker
// news, delivers via the FinanceDigest Telegram bot. Names without usable
// earnings (valuationMode 'ps') get a price-to-sales card instead.
// DRY_RUN=true prints the briefing and sends nothing.
// ============================================================================

import { readFile, writeFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';

import { fetchQuotesResilient, fetchQuoteDetail, fetchFxPerUsd, fetch10YTreasury } from './lib/yahoo.mjs';
import { convert, isStaleClose, listingCurrency, perShare, priceToSales, comparePeers, readyForFairPrice } from './lib/fundamentals.mjs';
import { fetchVerifiedStatements, describeSource } from './lib/statements.mjs';
import { LIGHT_LABEL, valueRange, signalLight, impliedGrowth } from './lib/fair-price.mjs';
import { fetchFeed, dedupeByTitle, filterByAge, sortByDateDesc } from './lib/rss.mjs';
import { callLLMReliable } from './lib/llm.mjs';
import { broadcastTelegram } from './lib/telegram.mjs';

const BOT_TOKEN       = process.env.FINANCE_TELEGRAM_BOT_TOKEN || '';
const CHAT_ID         = process.env.FINANCE_TELEGRAM_CHAT_ID || '';
const CHANNEL_CHAT_ID = process.env.FINANCE_TELEGRAM_CHANNEL_CHAT_ID || '';

const DRY_RUN = process.env.DRY_RUN === 'true';
const FORCE   = process.env.FORCE_SEND === 'true';
if (!DRY_RUN && !BOT_TOKEN) { console.error('ERROR: FINANCE_TELEGRAM_BOT_TOKEN is required'); process.exit(1); }
if (!DRY_RUN && !CHAT_ID && !CHANNEL_CHAT_ID) {
  console.error('ERROR: at least one of FINANCE_TELEGRAM_CHAT_ID / FINANCE_TELEGRAM_CHANNEL_CHAT_ID is required');
  process.exit(1);
}

const __dirname   = dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = resolve(__dirname, '../config/stock-tickers.json');
const OUTPUT_FILE = '/tmp/stock-briefing.md';
const NEWS_LOOKBACK_HOURS  = 24;
const NEWS_PER_TICKER_RAW  = 5;   // raw items fed to LLM
const NEWS_MAX_TICKER_CHARS = 250; // truncate each item before sending to LLM

// -- Data merge: prefer Yahoo live, fall back to config cache ---------------

function pickNumber(...candidates) {
  for (const c of candidates) {
    if (Number.isFinite(c) && c > 0) return c;
  }
  return undefined;
}

function mergeParams(ticker, quote, st, perUsd, treasury10y, globals) {
  const cache = ticker.cache || {};
  const assumptions = ticker.analysisAssumptions || {};
  // EPS and FCF are facts, so the latest statements win and the monthly cache
  // is the fallback. Negative values are kept: a loss must show as a loss, not
  // fall through to an older positive number. Growth, beta and PEG are views
  // and stay with the reviewed assumptions.
  const live = perShare(st, { symbol: ticker.symbol, sharesPerUnit: ticker.sharesPerUnit, perUsd });
  const fromCache = !Number.isFinite(live.eps);
  return {
    price:        pickNumber(quote?.regularMarketPrice, quote?.postMarketPrice),
    prevClose:    pickNumber(quote?.regularMarketPreviousClose),
    eps:          fromCache ? cache.eps : live.eps,
    fcfPerShare:  fromCache ? cache.fcfPerShare : live.fcfPerShare,
    fromCache,
    sourceNote:   fromCache || !st ? '⚠️ 今天抓不到財報，用快取' : describeSource(st, ticker.symbol),
    dataAsOf:     fromCache ? cache.statementsAsOf : live.asOf,
    beta:         pickNumber(assumptions.beta, cache.beta),
    growth:       pickNumber(assumptions.growth5y, cache.growth5y),
    riskFree:     pickNumber(assumptions.riskFree, treasury10y, globals.fallbackRiskFree),
    erp:          pickNumber(assumptions.equityRiskPremium, globals.equityRiskPremium),
    pegMult:      pickNumber(assumptions.pegMultiplier, ticker.pegOverride, globals.pegMultiplier),
    horizon:      pickNumber(assumptions.horizonYears, globals.horizonYears),
  };
}

// PEG change rationale fades after N days (default 3). After that the card
// reverts to a clean look; rationale re-appears when monthly review actually
// changes the value.
function renderPegFooter(ticker, globals) {
  const displayDays = globals.pegReview?.displayDays ?? 3;
  if (!ticker.pegLastChange || !ticker.pegRationale) return '';
  const changedAt = Date.parse(ticker.pegLastChange);
  if (!Number.isFinite(changedAt)) return '';
  const daysOld = (Date.now() - changedAt) / 86_400_000;
  if (daysOld > displayDays) return '';
  return `📐 PEG ${ticker.pegOverride} 調整 (${ticker.pegLastChange})：${ticker.pegRationale}`;
}

// -- Card rendering ---------------------------------------------------------

function pct(n) {
  if (!Number.isFinite(n)) return '—';
  const sign = n >= 0 ? '+' : '';
  return `${sign}${(n * 100).toFixed(1)}%`;
}

function money(n) {
  if (!Number.isFinite(n)) return '—';
  return n.toFixed(2);
}

// Close line shared by both card types. Asian convention: red 🔴 = up, green
// 🟢 = down (Telegram has no inline colours, so emojis carry the direction).
function renderPriceLine(params, quote, currency) {
  // Yahoo's regularMarketTime is Unix seconds; fall back to today if missing.
  const at = Number.isFinite(quote?.regularMarketTime) ? new Date(quote.regularMarketTime * 1000) : new Date();
  const change = (Number.isFinite(params.price) && params.prevClose > 0)
    ? (params.price - params.prevClose) / params.prevClose
    : NaN;
  let changeStr = '';
  if (Number.isFinite(change)) {
    const p = Math.abs(change * 100).toFixed(2);
    if (p === '0.00')    changeStr = `  ⚪ 0.00%`;
    else if (change > 0) changeStr = `  🔴 +${p}%`;
    else                 changeStr = `  🟢 -${p}%`;
  }
  return `收盤 (${at.toISOString().slice(5, 10)})  ${currency} ${money(params.price)}${changeStr}`;
}

// Values and light for one fair-price ticker. Used by the card and overview.
function valueTicker(ticker, params, globals) {
  const eps = valueRange(params.eps, params, globals);
  const fcf = valueRange(params.fcfPerShare, params, globals);
  return {
    eps, fcf,
    light: signalLight({ price: params.price, eps, fcf, cyclical: ticker.cyclical }),
    implied: impliedGrowth(params.price, params.eps, params, globals),
  };
}

function renderCard(ticker, params, quote, val, globals) {
  // Currency: prefer live quote field (Yahoo chart meta.currency), then the
  // currency of the market the ticker is listed on.
  const currency = (quote?.currency || listingCurrency(ticker.symbol)).toUpperCase();
  // Rough on purpose: whole numbers above 10, so the range is not read as exact.
  const rough = n => !Number.isFinite(n) ? '—' : n >= 10 ? Math.round(n).toLocaleString('en-US') : n.toFixed(1);
  const range = (name, today, v) => {
    if (!Number.isFinite(today)) return `${name}  無資料`;
    if (today <= 0) return `${name}  不適用（${name === 'EPS' ? '虧損' : '自由現金流為負'}）`;
    return `${name}  保守 ${rough(v.bear)}｜中間 ${rough(v.base)}｜樂觀 ${rough(v.bull)}`;
  };
  const out = [
    `🔹 ${ticker.symbol} — ${ticker.zhName}`,
    ticker.description,
    '',
    renderPriceLine(params, quote, currency),
    `${val.light} ${LIGHT_LABEL[val.light]}${ticker.cyclical ? '（循環股，獲利可能在高峰，不亮綠燈）' : ''}`,
    '',
    `合理價（${currency}）`,
    range('EPS', params.eps, val.eps),
    range('FCF', params.fcfPerShare, val.fcf),
  ];
  if (params.eps > 0) {
    const need = Number.isFinite(val.implied) ? `約 ${(val.implied * 100).toFixed(0)}%` : '超過 100%';
    out.push(`現價要成立，獲利每年需成長${need}（我們假設 ${(params.growth * 100).toFixed(0)}%）`);
  }
  out.push(`近四季每股 EPS ${money(params.eps)} · FCF ${money(params.fcfPerShare)}（財報截至 ${params.dataAsOf || '不明'}）`);
  out.push(`數據來源  ${params.sourceNote}`);
  return out.join('\n');
}

// One line per colour at the top, so the lights can be read without scrolling.
function renderOverview(rows) {
  return ['🟢', '🟡', '⚪'].map(light => {
    const names = rows.filter(r => r.val.light === light).map(r => r.ticker.symbol);
    return `${light} ${LIGHT_LABEL[light]}  ${names.length ? names.join('、') : '無'}`;
  }).join('\n');
}

// -- Price-to-sales card ----------------------------------------------------

// Everything a P/S card and its peer comparison need for one symbol.
function psRow(entry, quote, st, perUsd) {
  const shares = Number.isFinite(entry.sharesM) ? entry.sharesM * 1e6 : st?.shares;
  const price = quote?.regularMarketPrice;
  return {
    entry, price, st, shares,
    ps: priceToSales({ symbol: entry.symbol, price, shares, st, perUsd }),
  };
}

const x1 = n => Number.isFinite(n) ? `${n.toFixed(1)} 倍` : '—';

// Statement amounts in 億 of the listing currency.
function yi(amount, st, symbol, perUsd) {
  const v = convert(amount, st?.currency, listingCurrency(symbol), perUsd);
  if (!Number.isFinite(v)) return '—';
  const n = v / 1e8;
  return Math.abs(n) >= 100 ? Math.round(n).toLocaleString('en-US') : n.toFixed(1);
}

function renderPsCard(ticker, quote, detail, row, rows, reference, perUsd, globals) {
  const cfg = globals.ps;
  const { st, ps, price } = row;
  const currency = (quote?.currency || listingCurrency(ticker.symbol)).toUpperCase();
  const out = [
    `🔹 ${ticker.symbol} — ${ticker.zhName}`,
    ticker.description,
    '',
    renderPriceLine({ price, prevClose: quote?.regularMarketPreviousClose }, quote, currency),
  ];
  if (detail && price > 0) {
    const fromHigh = pct(price / detail.high52 - 1), fromLow = pct(price / detail.low52 - 1);
    out.push(`52 週內高點 ${money(detail.high52)}（${fromHigh}）· 低點 ${money(detail.low52)}（${fromLow}）`);
  }
  out.push('');
  if (!st || !Number.isFinite(ps)) {
    out.push('市銷率  今天算不出（缺報價、財報或匯率）');
    return out.join('\n');
  }

  out.push(`市銷率 PS  ${x1(ps)}（市值 ${yi(price * row.shares, { currency: listingCurrency(ticker.symbol) }, ticker.symbol, perUsd)} 億 ${currency}，${ticker.sharesBasis}股數）`);
  const peers = rows.filter(r => r.entry.psGroup === ticker.psGroup && r.entry.symbol !== ticker.symbol && Number.isFinite(r.ps));
  const cmp = comparePeers(ps, peers.map(r => r.ps), cfg);
  if (!cmp) {
    out.push(`同業比較  沒有可比的上市同業`);
  } else {
    const names = peers.map(r => `${r.entry.zhName} ${r.ps.toFixed(0)}`).join('、');
    out.push(cmp.label
      ? `同業比較  相對同業${cmp.label}（比中位數 ${x1(cmp.median)} ${pct(cmp.gap)}）`
      : `同業比較  ${ticker.psGroupName} ${cmp.of} 家中第 ${cmp.rank} 貴；同業不足 ${cfg.minPeers} 家，不給標籤`);
    out.push(`　　　　  ${names}`);
  }
  if (Number.isFinite(reference?.ps)) {
    out.push(`Google 參考線  股價不變，營收要變成 ${x1(ps / reference.ps)}，PS 才會降到 Google 的 ${reference.ps.toFixed(1)} 倍`);
  }

  out.push('');
  out.push(`近四季（財報截至 ${st.asOf}，億 ${currency}）`);
  const vsYear = st.lastYearRevenue > 0 ? `，是 ${st.lastYearEnd.slice(0, 4)} 全年的 ${x1(st.revenue / st.lastYearRevenue)}` : '';
  out.push(`營收 ${yi(st.revenue, st, ticker.symbol, perUsd)}${vsYear}`);
  const margin = !ticker.hideGrossMargin && Number.isFinite(st.grossProfit) ? ` · 毛利率 ${pctRaw(st.grossProfit / st.revenue)}` : '';
  out.push(`營業利益 ${yi(st.operatingIncome, st, ticker.symbol, perUsd)}${margin}`);
  out.push(`營運現金流 ${yi(st.operatingCashFlow, st, ticker.symbol, perUsd)} − 資本支出 ${yi(Math.abs(st.capex), st, ticker.symbol, perUsd)} ＝ 自由現金流 ${yi(st.freeCashFlow, st, ticker.symbol, perUsd)}`);
  if (ticker.marginNote) out.push(ticker.marginNote);
  out.push(`數據來源  ${describeSource(st, ticker.symbol)}`);

  const { eps } = perShare({ ...st, shares: row.shares }, { symbol: ticker.symbol, perUsd });
  const ready = readyForFairPrice(st, { price, eps, maxPe: cfg.maxPe });
  const mark = ok => ok ? '✅' : '❌';
  const pe = Number.isFinite(ready.pe) ? `（現在 ${ready.pe.toFixed(0)} 倍）` : '（虧損）';
  out.push('');
  out.push(`改用合理價的條件  ${mark(ready.operating)} 營業利益為正 · ${mark(ready.cash)} 自由現金流為正 · ${mark(ready.pe <= cfg.maxPe)} 本益比 ≤ ${cfg.maxPe}${pe}`);
  if (ready.ready) out.push('📢 條件全部達成：請設定成長率、Beta、PEG，改回合理價卡片');

  const ageDays = (Date.now() - Date.parse(ticker.sharesAsOf)) / 86_400_000;
  if (!(ageDays <= cfg.sharesStaleDays)) out.push(`⚠️ 股數是 ${ticker.sharesAsOf} 的資料，請更新`);
  return out.join('\n');
}

function pctRaw(n) {
  if (!Number.isFinite(n)) return '—';
  return `${(n * 100).toFixed(1)}%`;
}

function num1(n) {
  if (!Number.isFinite(n)) return '—';
  return n.toFixed(2);
}

function renderNewsBlock(summary) {
  if (!summary) return '📰 近 24h 重要新聞：無';
  return `📰 近 24h 重要新聞：\n${summary}`;
}

// Batched LLM news summarization. One call covers all tickers; returns a map
// of symbol → zh-TW summary string (or null when there's nothing material).
async function summarizeNewsBatch(tickers, newsBySymbol) {
  const blocks = [];
  for (const t of tickers) {
    const items = newsBySymbol[t.symbol] || [];
    if (items.length === 0) continue;
    const lines = items.slice(0, NEWS_PER_TICKER_RAW).map((it, i) =>
      `${i + 1}. ${it.title}${it.desc ? ' — ' + it.desc.slice(0, NEWS_MAX_TICKER_CHARS) : ''}`,
    );
    blocks.push(`## ${t.symbol} — ${t.zhName}\n${lines.join('\n')}`);
  }
  if (blocks.length === 0) return {};

  const prompt = `你是台灣財經編輯。閱讀以下各檔個股「近 24 小時」的中英文新聞素材，用繁體中文（台灣用語）為每檔寫一段 2-3 句的精簡總結，重點放在對股價/基本面/產業地位的實際影響。冷靜克制、晚點 LatePost 風格，不要套話、不要驚嘆號、不要附連結。

只能根據下方素材寫：不得加入素材中沒有的數字、事件、日期或產品名稱，不得用你自己的記憶補充。

同名但不是這家公司的新聞要忽略。若該股票的新聞都是無關緊要的雜訊（例如純技術線型、analyst 例行升降評），則該股票的值給 null。

# 新聞素材

${blocks.join('\n\n')}

# 輸出格式（嚴格遵守）

回傳純 JSON 物件，鍵為股票代號（大寫），值為繁體中文總結字串或 null。不要任何 markdown 程式區塊、不要額外文字，只回傳 JSON 本身。範例：

{"NVDA": "公司...影響...", "AMD": null}`;

  try {
    const raw = await callLLMReliable(prompt, { maxTokens: 6000, minContentLength: 50, responseFormat: 'json' });
    // Some models still wrap JSON in code fences; strip them.
    const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
    const parsed = JSON.parse(cleaned);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    console.warn(`News LLM summarization failed: ${err.message}`);
    return {};
  }
}

function renderHealthBlock(params) {
  const missing = [];
  if (!Number.isFinite(params.beta))        missing.push('Beta');
  if (!Number.isFinite(params.growth))      missing.push('5Y growth');
  if (!Number.isFinite(params.price))       missing.push('股價');
  if (missing.length === 0) return '';
  return `⚠️ 缺資料: ${missing.join('、')}`;
}

// -- Telegram delivery -------------------------------------------------------
// Chunking, retries and chat+channel fan-out live in lib/telegram.mjs, shared
// with the other digests.

async function sendTelegram(text) {
  await broadcastTelegram({
    botToken: BOT_TOKEN,
    destinations: [
      { label: 'chat',    chatId: CHAT_ID },
      { label: 'channel', chatId: CHANNEL_CHAT_ID },
    ],
    text,
    extra: { disable_web_page_preview: true },
  });
}

// -- Main -------------------------------------------------------------------

async function main() {
  const config = JSON.parse(await readFile(CONFIG_PATH, 'utf-8'));
  const globals = config.globals;
  const tickers = config.tickers;
  const psPeers = config.psPeers || [];
  const symbols = [...tickers, ...psPeers].map(t => t.symbol);

  console.log(`Fetching live quotes for ${symbols.length} tickers...`);
  const quotes = await fetchQuotesResilient(symbols);
  const quotesBySymbol = Object.fromEntries(quotes.map(q => [q.symbol, q]));
  const okCount = quotes.filter(q => Number.isFinite(q.regularMarketPrice)).length;
  console.log(`  got prices for ${okCount}/${symbols.length} tickers`);
  if (okCount === 0) throw new Error('Could not fetch any live quotes (Yahoo + Stooq both failed)');
  // A US close is a few hours old on a normal morning, over a day after a holiday.
  const usTimes = tickers.filter(t => listingCurrency(t.symbol) === 'USD').map(t => quotesBySymbol[t.symbol]?.regularMarketTime);
  if (!DRY_RUN && !FORCE && isStaleClose(usTimes, 24)) {
    console.log('No new US close since the last send (market holiday); nothing sent.');
    return;
  }

  console.log('Fetching statements (falls back to config cache)...');
  const stResults = await Promise.allSettled([...tickers, ...psPeers].map(fetchVerifiedStatements));
  const stBySymbol = Object.fromEntries(stResults.map((r, i) => {
    if (r.status !== 'fulfilled') console.warn(`  ${symbols[i]} statements failed: ${r.reason?.message}`);
    return [symbols[i], r.status === 'fulfilled' ? r.value : null];
  }));
  console.log(`  got statements for ${Object.values(stBySymbol).filter(Boolean).length}/${symbols.length} tickers`);
  for (const [s, st] of Object.entries(stBySymbol)) if (st) console.log(`    ${s} ${st.asOf} ${st.source.status} ${(st.source.fields || []).join(',')}`);
  const perUsd = await fetchFxPerUsd([
    ...symbols.map(listingCurrency),
    ...Object.values(stBySymbol).map(st => st?.currency),
  ]);
  console.log(`  FX per USD: ${JSON.stringify(perUsd)}`);

  const psTickers = tickers.filter(t => t.valuationMode === 'ps');
  const psRows = [...psTickers, ...psPeers].map(e => psRow(e, quotesBySymbol[e.symbol], stBySymbol[e.symbol], perUsd));
  const refSymbol = globals.ps?.referenceSymbol;
  const reference = refSymbol && psRow({ symbol: refSymbol }, quotesBySymbol[refSymbol], stBySymbol[refSymbol], perUsd);
  const details = await Promise.allSettled(psTickers.map(t => fetchQuoteDetail(t.symbol)));
  const detailBySymbol = Object.fromEntries(psTickers.map((t, i) => [t.symbol, details[i].value]));

  console.log('Fetching 10Y treasury yield...');
  const treasury10y = await fetch10YTreasury();
  if (Number.isFinite(treasury10y)) {
    console.log(`  10Y treasury: ${(treasury10y * 100).toFixed(2)}%`);
  } else {
    console.warn(`  10Y treasury unavailable; using fallback ${(globals.fallbackRiskFree * 100).toFixed(2)}%`);
  }

  console.log('Fetching per-ticker news via Google News RSS (when:2d)...');
  // Yahoo's per-ticker RSS (finance.yahoo.com/rss/headline?s=X) has been
  // unreliable since the 2024 Yahoo Finance redesign — returns empty/stale
  // feeds, no failures logged, just zero coverage downstream. Switched to
  // Google News with `when:2d` window + the ticker's searchKeywords (which
  // are already tuned per-ticker for both the symbol and common company-
  // name aliases). filterByAge still applies a hard 24h cutoff in code.
  // Hong Kong and Shanghai names also search the Chinese edition: English
  // coverage misses most of their filings and local news.
  const newsResults = await Promise.allSettled(tickers.map(async t => {
    const search = (keywords, locale) => fetchFeed({
      name: t.symbol, ua: 'finance-digest/1.0',
      url: `https://news.google.com/rss/search?q=${encodeURIComponent(`when:2d ${keywords}`)}&${locale}`,
    });
    const feeds = [search(t.searchKeywords || t.symbol, 'hl=en-US&gl=US&ceid=US:en')];
    if (t.searchKeywordsZh) feeds.push(search(t.searchKeywordsZh, 'hl=zh-CN&gl=CN&ceid=CN:zh-Hans'));
    return (await Promise.all(feeds)).flat();
  }));
  const newsBySymbol = Object.fromEntries(newsResults.map((r, i) => {
    const items = r.status === 'fulfilled' ? r.value : [];
    const fresh = sortByDateDesc(dedupeByTitle(filterByAge(items, NEWS_LOOKBACK_HOURS)));
    if (items.length > 0 && fresh.length === 0) {
      console.log(`  ${tickers[i].symbol}: ${items.length} raw items but 0 passed 24h filter`);
    } else if (fresh.length > 0) {
      console.log(`  ${tickers[i].symbol}: ${fresh.length} items within 24h`);
    }
    return [tickers[i].symbol, fresh.slice(0, NEWS_PER_TICKER_RAW)];
  }));
  const totalFresh = Object.values(newsBySymbol).reduce((s, a) => s + a.length, 0);
  console.log(`Total fresh news items across all tickers: ${totalFresh}`);

  console.log('Summarizing news via DeepSeek...');
  const newsSummaries = await summarizeNewsBatch(tickers, newsBySymbol);

  // -- Compose briefing -----------------------------------------------------
  const today = new Date().toLocaleDateString('zh-TW', {
    year: 'numeric', month: 'long', day: 'numeric', weekday: 'long',
  });

  const fairRows = new Map(tickers.filter(t => t.valuationMode !== 'ps').map(ticker => {
    const params = mergeParams(ticker, quotesBySymbol[ticker.symbol], stBySymbol[ticker.symbol], perUsd, treasury10y, globals);
    return [ticker, { ticker, params, val: valueTicker(ticker, params, globals) }];
  }));

  const header = `📈 每日股票合理價速報\n${today}\n━━━━━━━━━━━━━━━━━━━━\n${renderOverview([...fairRows.values()])}\n▫️ 未獲利，看市銷率  ${tickers.filter(t => t.valuationMode === 'ps').map(t => t.zhName).join('、')}\n━━━━━━━━━━━━━━━━━━━━`;

  const cards = tickers.map(ticker => {
    const quote   = quotesBySymbol[ticker.symbol];
    const news    = renderNewsBlock(newsSummaries[ticker.symbol]);
    if (ticker.valuationMode === 'ps') {
      const row = psRows.find(r => r.entry === ticker);
      return [renderPsCard(ticker, quote, detailBySymbol[ticker.symbol], row, psRows, reference, perUsd, globals), news].join('\n\n');
    }
    const { params, val } = fairRows.get(ticker);
    const card    = renderCard(ticker, params, quote, val, globals);
    const peg     = renderPegFooter(ticker, globals);
    const health  = renderHealthBlock(params);
    return [card, peg, news, health].filter(Boolean).join('\n\n');
  });

  const footer = globals.scenarioFootnote
    ? `📐 ${globals.scenarioFootnote}`
    : '';
  const briefing = [
    header,
    ...cards.map(c => `${c}\n━━━━━━━━━━━━━━━━━━━━`),
    footer,
  ].filter(Boolean).join('\n\n');

  await writeFile(OUTPUT_FILE, briefing, 'utf-8');
  console.log(`Briefing written to ${OUTPUT_FILE} (${briefing.length} chars)`);

  if (DRY_RUN) { console.log('\n' + briefing); return; }
  await sendTelegram(briefing);
  console.log('Delivered to Telegram successfully');
}

main().catch(err => {
  console.error('ERROR:', err.message);
  console.error(err.stack);
  process.exit(1);
});
