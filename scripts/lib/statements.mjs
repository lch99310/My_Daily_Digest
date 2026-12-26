// Statements for the stock digest, with their provenance.
//
// US filers: SEC filings are the authority. They carry the true period end and
// appear the day a report is filed, while Yahoo ran up to 25 days behind for
// Marvell, Micron and Broadcom in 2026-12. Yahoo stays as the second source:
// it is compared with the filing every day, and supplies what filings do not
// tag (income without one-off items). Foreign filers send the SEC annual
// figures only, so they run on Yahoo alone and the card says so.

import { fetchStatements } from './yahoo.mjs';
import { fetchCompanyFacts } from './sec-edgar.mjs';

const DAY = 86_400_000;
const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

// First list entry with data at the period end wins, except `revenue`: filers
// tag both contract and total revenue, and the total is the larger.
const TAGS = {
  revenue: ['Revenues', 'RevenueFromContractWithCustomerExcludingAssessedTax', 'RevenueFromContractWithCustomerIncludingAssessedTax', 'SalesRevenueNet'],
  netIncome: ['NetIncomeLoss', 'ProfitLoss'],
  operatingIncome: ['OperatingIncomeLoss'],
  operatingCashFlow: ['NetCashProvidedByUsedInOperatingActivities'],
  depreciation: ['DepreciationDepletionAndAmortization'],
  capex: ['PaymentsToAcquirePropertyPlantAndEquipment', 'PaymentsToAcquireProductiveAssets'],
};
const SHARES_TAG = 'WeightedAverageNumberOfDilutedSharesOutstanding';

// Duration facts of one tag; a later filing replaces an earlier one.
function durations(facts, tag, unit) {
  const map = new Map();
  for (const f of facts?.facts?.['us-gaap']?.[tag]?.units?.[unit] || []) {
    if (!f.start || !Number.isFinite(f.val)) continue;
    const key = `${f.start}|${f.end}`;
    if (!map.has(key) || f.filed >= map.get(key).filed) map.set(key, f);
  }
  return [...map.values()];
}

// Twelve months to `end`: the fiscal year itself, or last fiscal year + this
// year to date − the same stretch a year earlier.
export function trailingTwelveMonths(list, end) {
  const len = f => days(f.start, f.end);
  const isYear = f => len(f) > 350 && len(f) < 380;
  const atEnd = list.filter(f => f.end === end);
  const year = atEnd.find(isYear);
  if (year) return year.val;
  const ytd = atEnd.sort((a, b) => len(b) - len(a))[0];
  if (!ytd) return undefined;
  const lastYear = list.find(f => isYear(f) && Math.abs(days(f.end, ytd.start)) < 10);
  const prior = list.find(f => Math.abs(len(f) - len(ytd)) < 10 && Math.abs(days(f.end, end) - 365) < 10);
  return lastYear && prior ? lastYear.val + ytd.val - prior.val : undefined;
}

export function parseSecStatements(facts) {
  const ends = durations(facts, TAGS.operatingCashFlow[0], 'USD').map(f => f.end).sort();
  const end = ends[ends.length - 1];
  if (!end) return null;
  const out = { currency: 'USD', asOf: end };
  for (const [key, tags] of Object.entries(TAGS)) {
    const values = tags.map(t => trailingTwelveMonths(durations(facts, t, 'USD'), end)).filter(Number.isFinite);
    out[key] = key === 'revenue' ? (values.length ? Math.max(...values) : undefined) : values[0];
  }
  const quarter = f => f.end === end && days(f.start, f.end) > 80 && days(f.start, f.end) < 100;
  out.quarterNetIncome = durations(facts, 'NetIncomeLoss', 'USD').find(quarter)?.val;
  out.shares = durations(facts, SHARES_TAG, 'shares').filter(f => f.end === end)
    .sort((a, b) => days(a.start, a.end) - days(b.start, b.end))[0]?.val;
  const cover = (facts?.facts?.dei?.EntityCommonStockSharesOutstanding?.units?.shares || [])
    .filter(f => f.end >= end).sort((a, b) => a.end.localeCompare(b.end));
  out.coverShares = cover[cover.length - 1]?.val;
  return out;
}

const differs = (a, b, tol) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) > tol * Math.abs(b);

// Combine the two sources. `source.status`:
//   checked   both sources, same period, figures agree
//   mismatch  both sources, same period, figures disagree
//   sec       the filing is newer than Yahoo
//   yahoo     Yahoo only
export function mergeStatements(yahoo, sec, { tolerance = 0.03 } = {}) {
  if (!yahoo && !(sec && Number.isFinite(sec.netIncome))) return null;
  if (!sec) return { ...yahoo, source: { status: 'yahoo' } };
  const gap = yahoo ? days(yahoo.asOf, sec.asOf) : Infinity;
  const samePeriod = Math.abs(gap) <= 8;   // Yahoo rounds to month end
  const complete = Number.isFinite(sec.netIncome) && Number.isFinite(sec.operatingCashFlow);

  if (!complete) {
    // New listing: the SEC has no year-ago period yet. Check the quarter.
    if (!samePeriod || !Number.isFinite(sec.quarterNetIncome) || !Number.isFinite(yahoo.quarterNetIncome)) {
      return { ...yahoo, source: { status: 'yahoo' } };
    }
    const bad = differs(yahoo.quarterNetIncome, sec.quarterNetIncome, tolerance);
    return { ...yahoo, asOf: sec.asOf, source: { status: bad ? 'mismatch' : 'checked', fields: bad ? ['單季淨利'] : [] } };
  }
  if (gap < -8) return { ...yahoo, source: { status: 'yahoo' } };

  const fcf = Number.isFinite(sec.capex) ? sec.operatingCashFlow - sec.capex : undefined;
  const merged = {
    ...(yahoo || {}), asOf: sec.asOf, currency: 'USD',
    netIncome: sec.netIncome,
    operatingCashFlow: sec.operatingCashFlow,
    depreciation: sec.depreciation, secCapex: sec.capex, coverShares: sec.coverShares,
  };
  if (samePeriod) {
    merged.revenue = sec.revenue ?? yahoo.revenue;
    merged.operatingIncome = sec.operatingIncome ?? yahoo.operatingIncome;
    if (Number.isFinite(fcf)) { merged.capex = -sec.capex; merged.freeCashFlow = fcf; }
    const fields = [];
    if (differs(yahoo.netIncome, sec.netIncome, tolerance)) fields.push('淨利');
    if (differs(yahoo.operatingCashFlow, sec.operatingCashFlow, tolerance)) fields.push('營運現金流');
    return { ...merged, source: { status: fields.length ? 'mismatch' : 'checked', fields } };
  }
  // The filing is newer: nothing from Yahoo's older period may leak in.
  return {
    ...merged,
    revenue: sec.revenue, operatingIncome: sec.operatingIncome,
    capex: Number.isFinite(sec.capex) ? -sec.capex : undefined, freeCashFlow: fcf,
    normalizedIncome: undefined, grossProfit: undefined,
    lastYearRevenue: undefined, lastYearEnd: undefined, quarterNetIncome: undefined,
    shares: sec.shares ?? yahoo?.shares,
    source: { status: 'sec' },
  };
}

export async function fetchVerifiedStatements(ticker) {
  const [yahoo, facts] = await Promise.allSettled([
    fetchStatements(ticker.symbol),
    ticker.cik ? fetchCompanyFacts(ticker.cik) : null,
  ]);
  if (yahoo.status !== 'fulfilled') console.warn(`  ${ticker.symbol} Yahoo statements failed: ${yahoo.reason?.message}`);
  if (facts.status !== 'fulfilled') console.warn(`  ${ticker.symbol} SEC failed: ${facts.reason?.message}`);
  const sec = facts.value ? parseSecStatements(facts.value) : null;
  const merged = mergeStatements(yahoo.value, sec);
  if (!merged) throw new Error('no statements from either source');
  merged.source.secDown = Boolean(ticker.cik) && facts.status !== 'fulfilled';
  return merged;
}

// One line for the card: where the numbers come from and whether they were
// checked. Hong Kong and Australian names report half-yearly.
export function describeSource(st, symbol, now = Date.now()) {
  const text = {
    checked: '✅ 已對過 SEC 申報',
    mismatch: `⚠️ Yahoo 與 SEC 申報不一致：${(st.source.fields || []).join('、')}，以 SEC 為準`,
    sec: '✅ 取自 SEC 最新申報（Yahoo 尚未更新，淨利含一次性損益）',
    yahoo: st.source.secDown ? '⚠️ 今天連不到 SEC，僅 Yahoo' : '僅 Yahoo，沒有自動對過官方申報',
  }[st.source.status];
  const limit = /\.(HK|AX)$/.test(symbol) ? 280 : 165;
  const age = Math.floor((now - Date.parse(st.asOf)) / DAY);
  return age > limit ? `${text} · ⚠️ 財報已 ${age} 天，可能不是最新` : text;
}
