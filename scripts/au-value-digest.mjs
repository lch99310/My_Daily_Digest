#!/usr/bin/env node
// ============================================================================
// AU Value-Stock Digest — au-value-digest.mjs
//
// A daily card per Australian value stock, sent the morning after each ASX
// trading day to the same finance Telegram chat/channel as the AI-stock digest
// (title 🦘, card bullet 🔸, so the two never look alike).
//
// What differs from stock-digest.mjs: value comes from OWNER EARNINGS (Buffett:
// net profit + D&A − capex − lease principal; staff share pay is already an
// expense inside net profit, so it is not deducted again), discounted
// at one required return, not from the PEG / CAPM fair-price formula. The
// inputs are reviewed by hand in config/au-value-tickers.json; this script
// only reprices them daily against the close and FX:
//   - value range: bear / base / bull growth (bear = buy zone, the margin of
//     safety)
//   - implied annual return at today's price under base growth
//   - light: 🟢 price in the buy zone · 🟡 implied return ≥ required ·
//     ⚪ neither
// Everything is shown in AUD per ASX unit (ResMed: per CDI, 10 per share).
//
// Also: trailing cash dividend yield (special dividends excluded, franking
// gross-up), past-24h news summary (Google News + ASX announcements, DeepSeek,
// grounded in the material only), fundamentals (full block for a few days
// after an update), and an alert when ASX shows new results announced after
// the valuation was last reviewed.
//
// DRY_RUN=true prints the HTML to stdout and sends nothing (no Telegram
// secrets needed; news summary skipped without DEEPSEEK_API_KEY).
// ============================================================================

import { readFile, writeFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';

import { fetchQuoteDetail, fetchAnnual } from './lib/yahoo.mjs';
import { fetchVerifiedStatements, describeSource } from './lib/statements.mjs';
import { ownerEarningsM, checkYears, secInputs, describeInputs } from './lib/au-inputs.mjs';
import { valuePerShare, impliedReturn } from './lib/owner-value.mjs';
import { isStaleClose } from './lib/fundamentals.mjs';
import { LIGHT_LABEL } from './lib/fair-price.mjs';
import { fetchAnnouncements, isResultsRelease } from './lib/asx.mjs';
import { fetchFeed, dedupeByTitle, filterByAge, sortByDateDesc } from './lib/rss.mjs';
import { callLLMReliable } from './lib/llm.mjs';
import { broadcastTelegram } from './lib/telegram.mjs';

const DRY_RUN         = process.env.DRY_RUN === 'true';
const FORCE           = process.env.FORCE_SEND === 'true';
const BOT_TOKEN       = process.env.FINANCE_TELEGRAM_BOT_TOKEN || '';
const CHAT_ID         = process.env.FINANCE_TELEGRAM_CHAT_ID || '';
const CHANNEL_CHAT_ID = process.env.FINANCE_TELEGRAM_CHANNEL_CHAT_ID || '';

if (!DRY_RUN) {
  if (!BOT_TOKEN) { console.error('ERROR: FINANCE_TELEGRAM_BOT_TOKEN is required'); process.exit(1); }
  if (!CHAT_ID && !CHANNEL_CHAT_ID) {
    console.error('ERROR: at least one of FINANCE_TELEGRAM_CHAT_ID / FINANCE_TELEGRAM_CHANNEL_CHAT_ID is required');
    process.exit(1);
  }
}

const __dirname   = dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = process.env.AU_VALUE_CONFIG || resolve(__dirname, '../config/au-value-tickers.json');
const OUTPUT_FILE = '/tmp/au-value-briefing.html';
const TZ          = 'Australia/Sydney';
const NEWS_LOOKBACK_HOURS = 24;
const NEWS_PER_TICKER_RAW = 5;
const NEWS_MAX_ITEM_CHARS = 250;
const MSG_MAX = 3800;   // below Telegram's 4096 and lib/telegram's 4000 split
const RULE = '━━━━━━━━━━━━━━━━';

// -- Formatting helpers -----------------------------------------------------

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function sydneyDate(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

function aud(n) {
  return Number.isFinite(n) ? n.toFixed(2) : '—';
}
// Values: cents matter under A$10, one decimal is enough above.
function audShort(n) {
  if (!Number.isFinite(n)) return '—';
  return n < 10 ? n.toFixed(2) : n.toFixed(1);
}
const pct1 = n => Number.isFinite(n) ? `${(n * 100).toFixed(1)}%` : '—';
const signedPct0 = n => Number.isFinite(n) ? `${n >= 0 ? '+' : '−'}${Math.abs(n * 100).toFixed(0)}%` : '—';

function changeStr(price, prev) {
  if (!Number.isFinite(price) || !(prev > 0)) return '';
  const c = (price - prev) / prev;
  const s = Math.abs(c * 100).toFixed(2);
  // Asian convention, as in the AI-stock card: red = up, green = down.
  if (s !== '0.00' && c > 0) return `🔴 +${s}%`;
  if (s !== '0.00' && c < 0) return `🟢 −${s}%`;
  return '⚪ 0.00%';
}

function pad(s, n) {
  s = String(s);
  return s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length);
}
function padStart(s, n) {
  s = String(s);
  return s.length >= n ? s : ' '.repeat(n - s.length) + s;
}

// -- Valuation --------------------------------------------------------------

// Reporting-currency units per 1 AUD, from Yahoo (AUDUSD=X = USD per AUD).
async function fetchFxRates(currencies) {
  const rates = { AUD: 1 };
  for (const cur of currencies) {
    if (cur === 'AUD' || rates[cur]) continue;
    try {
      const d = await fetchQuoteDetail(`AUD${cur}=X`);
      if (Number.isFinite(d.price) && d.price > 0) rates[cur] = d.price;
    } catch (err) {
      console.warn(`  FX AUD${cur} failed: ${err.message}`);
    }
  }
  return rates;
}

// Fill in owner earnings and the source lines for one ticker. ResMed comes from
// its SEC filings; if they cannot be read, the reviewed figure is used and the
// card says so.
async function loadInputs(ticker) {
  const v = ticker.valuation;
  if (!v) return { valuation: null, sources: [] };
  if (v.cik) {
    try {
      const st = await fetchVerifiedStatements({ symbol: ticker.asxCode, cik: v.cik });
      const auto = secInputs(st, v.sharesM);
      if (auto) {
        return {
          valuation: { ...v, ownerEarningsM: auto.ownerEarningsM, sharesM: auto.sharesM },
          sources: describeInputs({ secNote: `${describeSource(st, ticker.asxCode)}（財報截至 ${auto.asOf}）` }),
        };
      }
    } catch (err) {
      console.warn(`  ${ticker.symbol} SEC inputs failed: ${err.message}`);
    }
    return { valuation: v, sources: [`⚠️ 今天讀不到 SEC 申報，用 ${v.reviewedAt} 核對過的數字`] };
  }
  if (!v.years) return { valuation: v, sources: describeInputs({ manual: v.manual }) };
  let check = null;
  try {
    check = checkYears(v, await fetchAnnual(ticker.symbol, v.incomeField));
  } catch (err) {
    console.warn(`  ${ticker.symbol} annual check failed: ${err.message}`);
  }
  return { valuation: { ...v, ownerEarningsM: ownerEarningsM(v.years) }, sources: describeInputs({ check, manual: v.manual }) };
}

function valueTicker(v, quote, fx, globals) {
  if (!v || !v.growth) return null;
  const rate = fx[v.currency];
  if (!(rate > 0)) return { error: `缺 AUD${v.currency} 匯率` };
  const cdi = v.cdiRatio || 1;
  const opts = { years: globals.horizonYears, terminalCap: globals.terminalGrowthCap };
  const r = globals.requiredReturn;
  // value per reporting-market share → AUD per ASX unit
  const toAud = x => x / rate / cdi;
  const values = {};
  for (const k of ['bear', 'base', 'bull']) values[k] = toAud(valuePerShare(v, v.growth[k], r, opts));
  const priceRep = quote.price * rate * cdi;
  const implied = impliedReturn(v, v.growth.base, priceRep, opts);
  const toBuy = values.bear / quote.price - 1;   // negative = price must fall
  let light = '⚪';
  if (quote.price <= values.bear) light = '🟢';
  else if (implied >= r) light = '🟡';
  return { values, implied, toBuy, light };
}

// Trailing 12-month cash dividends, special dividends left out.
function dividendYield(ticker, quote) {
  if (!(quote.price > 0)) return null;
  const cutoff = new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);
  const skip = new Set(ticker.excludeDividendDates || []);
  const sum = (quote.dividends || [])
    .filter(d => d.date >= cutoff && !skip.has(d.date))
    .reduce((s, d) => s + d.amount, 0);
  return sum / quote.price;
}

// -- Results watcher + announcements ----------------------------------------

async function fetchAnnouncementsFor(ticker) {
  if (!ticker.asxCode) return [];
  const year = Number(sydneyDate().slice(0, 4));
  const lists = await Promise.all([fetchAnnouncements(ticker.asxCode, year),
    // early January: last year's December still matters
    sydneyDate().slice(5, 7) === '01' ? fetchAnnouncements(ticker.asxCode, year - 1) : []]);
  return lists.flat();
}

function newResults(ticker, announcements) {
  const since = ticker.valuation?.reviewedAt;
  if (!since) return [];
  return announcements.filter(a => a.date > since && isResultsRelease(a.title));
}

// -- News ---------------------------------------------------------------------

async function fetchNews(tickers) {
  const results = await Promise.allSettled(tickers.map(t => {
    const q = encodeURIComponent(`when:2d ${t.searchKeywords || t.shortName}`);
    const url = `https://news.google.com/rss/search?q=${q}&hl=en-AU&gl=AU&ceid=AU:en`;
    return fetchFeed({ name: t.symbol, url, ua: 'finance-digest/1.0' });
  }));
  return Object.fromEntries(results.map((r, i) => {
    const items = r.status === 'fulfilled' ? r.value : [];
    const fresh = sortByDateDesc(dedupeByTitle(filterByAge(items, NEWS_LOOKBACK_HOURS)));
    return [tickers[i].symbol, fresh.slice(0, NEWS_PER_TICKER_RAW)];
  }));
}

async function summarizeNews(tickers, newsBySymbol, annBySymbol) {
  if (!process.env.DEEPSEEK_API_KEY) {
    console.warn('DEEPSEEK_API_KEY not set — skipping news summary');
    return {};
  }
  const blocks = [];
  for (const t of tickers) {
    const lines = (newsBySymbol[t.symbol] || []).map((it, i) =>
      `${i + 1}. ${it.title}${it.desc ? ' — ' + it.desc.slice(0, NEWS_MAX_ITEM_CHARS) : ''}`);
    for (const a of annBySymbol[t.symbol] || []) lines.push(`ASX 公告（${a.date}）：${a.title}`);
    if (lines.length === 0) continue;
    blocks.push(`## ${t.symbol} — ${t.shortName}（${t.description}）\n${lines.join('\n')}`);
  }
  if (blocks.length === 0) return {};

  const prompt = `你是台灣財經編輯。閱讀以下各家澳洲上市公司「近 24 小時」的英文新聞標題、摘要和 ASX 公告標題，用繁體中文（台灣用語）為每家寫 2-3 句精簡總結，重點放在對營收、利潤、定價能力、資本支出或股東回報的實際影響。冷靜克制，不要套話、不要驚嘆號、不要附連結。

只能根據下方素材寫：不得加入素材中沒有的數字、事件、日期或產品名稱，不得用你自己的記憶補充。同名但不是這家公司的新聞（例如別的 Coles、別的 Vicinity）要忽略。

若某家的素材都是無關緊要的雜訊（純股價波動、技術線型、例行評等），值給 null。

# 素材

${blocks.join('\n\n')}

# 輸出格式（嚴格遵守）

回傳純 JSON 物件，鍵為股票代號（如 "WES.AX"），值為繁體中文總結字串或 null。不要 markdown 程式區塊、不要額外文字。`;

  try {
    const raw = await callLLMReliable(prompt, { maxTokens: 3000, minContentLength: 20, responseFormat: 'json' });
    const parsed = JSON.parse(raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim());
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    console.warn(`News summary failed: ${err.message}`);
    return {};
  }
}

// -- Rendering ----------------------------------------------------------------

function renderOverview(rows, globals) {
  const sorted = [...rows].sort((a, b) => {
    const x = a.val?.toBuy, y = b.val?.toBuy;
    if (!Number.isFinite(x)) return 1;
    if (!Number.isFinite(y)) return -1;
    return y - x;   // closest to the buy zone first
  });
  const lines = [`   ${pad('', 10)}${padStart('收盤', 5)}  距買進區`];
  for (const r of sorted) {
    const light = r.val?.light || '▫️';
    const dist = r.val?.light === '🟢' ? '區內'
      : Number.isFinite(r.val?.toBuy) ? signedPct0(r.val.toBuy) : '未估值';
    lines.push(`${light} ${pad(r.ticker.shortName, 10)}${padStart(aud(r.quote?.price), 6)}   ${dist}`);
  }
  const green = rows.filter(r => r.val?.light === '🟢').length;
  const yellow = rows.filter(r => r.val?.light === '🟡').length;
  return [
    '<b>今日總覽</b>',
    `<pre>${esc(lines.join('\n'))}</pre>`,
    `🟢 便宜 ${green} 家｜🟡 合理（年報酬達 ${pct1(globals.requiredReturn)}）${yellow} 家`,
  ].join('\n');
}

function renderCard(r, globals, today) {
  const { ticker, quote, val, yld, results, summary } = r;
  const out = [];
  const name = ticker.zhName ? `${ticker.shortName} ${ticker.zhName}` : ticker.shortName;
  out.push(`🔸 <b>${esc(name)}</b>（${esc(ticker.symbol)}）`);
  out.push(`<i>${esc(ticker.description)}</i>`);
  out.push('');

  if (!quote || !Number.isFinite(quote.price)) {
    out.push('收盤：今天抓不到報價');
  } else {
    out.push(`<b>收盤</b>　A$${aud(quote.price)}　${changeStr(quote.price, quote.prevClose)}`);
    out.push(`<b>52 週</b>　A$${aud(quote.low52)} – ${aud(quote.high52)}`);
    if (Number.isFinite(yld)) {
      const f = ticker.frankingPct || 0;
      const t = globals.corporateTaxRate;
      const gross = yld * (1 + (f * t) / (1 - t));
      out.push(f > 0
        ? `<b>現金殖利率</b>　${pct1(yld)}（含抵稅額 ${pct1(gross)}）`
        : `<b>現金殖利率</b>　${pct1(yld)}（無抵稅額）`);
    }
  }
  out.push('');

  if (!ticker.valuation) {
    out.push('<b>估值</b>　尚未估值');
  } else if (!val || val.error) {
    out.push(`<b>估值</b>　今天算不出（${esc(val?.error || '缺報價')}）`);
  } else {
    out.push(`<b>年報酬</b>（中間情境）　${pct1(val.implied)}　${val.light} ${LIGHT_LABEL[val.light]}`);
    out.push(val.light === '🟢'
      ? `<b>買進區</b>　A$${audShort(val.values.bear)} 以下（已在區內）`
      : `<b>買進區</b>　A$${audShort(val.values.bear)} 以下（還要跌 ${Math.abs(val.toBuy * 100).toFixed(0)}%）`);
    out.push(`<b>價值</b>　保守 ${audShort(val.values.bear)}｜中間 ${audShort(val.values.base)}｜樂觀 ${audShort(val.values.bull)}`);
  }

  if (r.sources?.length) {
    out.push('');
    out.push('🔎 <b>數據來源</b>');
    for (const s of r.sources) out.push(esc(s));
  }

  const f = ticker.fundamentals;
  if (f) {
    out.push('');
    const ageDays = (Date.parse(today) - Date.parse(f.updated)) / 86_400_000;
    const full = Number.isFinite(ageDays) && ageDays <= (globals.fundamentalsFullDays ?? 3) && f.details?.length;
    out.push(`📋 <b>基本面</b>（${esc(f.source)}${full ? `，${esc(f.updated)} 更新` : ''}）`);
    if (full) for (const d of f.details) out.push(`・${esc(d)}`);
    else if (f.summary) out.push(esc(f.summary));
    if (f.nextResults) out.push(`下次財報：${esc(f.nextResults)}`);
  }

  if (results?.length) {
    const latest = results[0];
    out.push(`📢 <b>${esc(latest.date)} 有新財報</b>：${esc(latest.title)} — 價值區間待更新`);
  }

  out.push('');
  out.push('📰 <b>近 24 小時新聞</b>');
  out.push(summary ? esc(summary) : '無重要新聞');
  return out.join('\n');
}

// Pack blocks into messages at block boundaries, so a split never lands
// inside an HTML tag (lib/telegram would then resend the chunk as plain text).
function packMessages(blocks) {
  const msgs = [];
  let cur = '';
  for (const b of blocks) {
    const next = cur ? `${cur}\n${RULE}\n${b}` : b;
    if (next.length > MSG_MAX && cur) { msgs.push(cur); cur = b; }
    else cur = next;
  }
  if (cur) msgs.push(cur);
  return msgs;
}

// -- Main -----------------------------------------------------------------------

async function main() {
  const config = JSON.parse(await readFile(CONFIG_PATH, 'utf-8'));
  const { globals, tickers } = config;
  const today = sydneyDate();

  console.log(`Fetching quotes for ${tickers.length} tickers...`);
  const quoteResults = await Promise.allSettled(tickers.map(t => fetchQuoteDetail(t.symbol)));
  const quotes = quoteResults.map((r, i) => {
    if (r.status === 'fulfilled') return r.value;
    console.warn(`  ${tickers[i].symbol}: quote failed (${r.reason?.message})`);
    return null;
  });
  if (!quotes.some(q => Number.isFinite(q?.price))) throw new Error('Could not fetch any quotes');
  // The last ASX close is about 15 hours old on a normal morning, 39+ after a holiday.
  if (!DRY_RUN && !FORCE && isStaleClose(quotes.map(q => q?.time), 30)) {
    console.log('No new ASX close since the last send (market holiday); nothing sent.');
    return;
  }

  const currencies = [...new Set(tickers.map(t => t.valuation?.currency).filter(Boolean))];
  const fx = await fetchFxRates(currencies);
  console.log(`  FX (per AUD): ${JSON.stringify(fx)}`);

  console.log('Fetching ASX announcements...');
  const annLists = await Promise.all(tickers.map(fetchAnnouncementsFor));
  const cutoff24 = sydneyDate(new Date(Date.now() - 86_400_000));
  const annBySymbol = Object.fromEntries(tickers.map((t, i) =>
    [t.symbol, annLists[i].filter(a => a.date >= cutoff24)]));

  console.log('Fetching news...');
  const newsBySymbol = await fetchNews(tickers);
  const summaries = await summarizeNews(tickers, newsBySymbol, annBySymbol);

  console.log('Checking valuation inputs...');
  const inputs = await Promise.all(tickers.map(loadInputs));
  tickers.forEach((t, i) => console.log(`  ${t.symbol} ${inputs[i].sources.join(' | ')}`));

  const rows = tickers.map((ticker, i) => {
    const quote = quotes[i];
    const val = quote && Number.isFinite(quote.price) ? valueTicker(inputs[i].valuation, quote, fx, globals) : null;
    return {
      ticker, quote, val,
      sources: inputs[i].sources,
      yld: quote ? dividendYield(ticker, quote) : null,
      results: newResults(ticker, annLists[i]),
      summary: summaries[ticker.symbol] || null,
    };
  });

  // Close date of the quotes (Sydney), e.g. "12-18（五）"
  const t = quotes.find(q => Number.isFinite(q?.time))?.time;
  const closeDate = t ? new Date(t * 1000) : new Date();
  const wd = new Intl.DateTimeFormat('zh-TW', { timeZone: TZ, weekday: 'narrow' }).format(closeDate);
  const closeLabel = `${sydneyDate(closeDate).slice(5)}（${wd}）`;

  const header = [
    '🦘 <b>澳股價值速報</b>',
    `${closeLabel}盤後｜報酬要求 ${pct1(globals.requiredReturn)}｜澳幣`,
    '',
    renderOverview(rows, globals),
  ].join('\n');
  const footer = [
    '📐 <i>價值＝股東盈餘（淨利＋折舊－資本支出－租約本金）未來十年按三種成長率折現，',
    `折現率 ${pct1(globals.requiredReturn)}，十年後成長率取 3% 和前十年較低者。`,
    '例外：a2 不扣一次性買廠；Vicinity 用 AFFO；BHP、Rio 用四年平均。',
    '買進區＝保守情境；年報酬＝照現價買、中間情境下每年大約的報酬。</i>',
  ].join('\n');

  const blocks = [header, ...rows.map(r => renderCard(r, globals, today)), footer];
  const messages = packMessages(blocks);
  const briefing = messages.join('\n\n');
  await writeFile(OUTPUT_FILE, briefing, 'utf-8');
  console.log(`Briefing written to ${OUTPUT_FILE} (${briefing.length} chars, ${messages.length} message(s))`);

  if (DRY_RUN) {
    console.log('\n' + briefing);
    return;
  }
  for (const text of messages) {
    await broadcastTelegram({
      botToken: BOT_TOKEN,
      destinations: [
        { label: 'chat',    chatId: CHAT_ID },
        { label: 'channel', chatId: CHANNEL_CHAT_ID },
      ],
      text,
      extra: { parse_mode: 'HTML', disable_web_page_preview: true },
    });
  }
  console.log('Delivered to Telegram successfully');
}

main().catch(err => {
  console.error('ERROR:', err.message);
  console.error(err.stack);
  process.exit(1);
});
