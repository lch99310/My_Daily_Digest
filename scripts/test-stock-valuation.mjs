#!/usr/bin/env node
// Offline checks for the stock digest's statement and P/S maths.
// Run: node scripts/test-stock-valuation.mjs
import assert from 'node:assert/strict';
import { parseStatements } from './lib/yahoo.mjs';
import { isStaleClose, listingCurrency, convert, perShare, median, priceToSales, comparePeers, readyForFairPrice } from './lib/fundamentals.mjs';
import { parseSecStatements, mergeStatements, describeSource } from './lib/statements.mjs';
import { ownerEarningsM, checkYears, secInputs, describeInputs } from './lib/au-inputs.mjs';
import { calcFairPrice, valueRange, signalLight, impliedGrowth } from './lib/fair-price.mjs';

const perUsd = { USD: 1, HKD: 8, CNY: 7, TWD: 32 };
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

// Currency: cards use the market's own currency; a missing rate is undefined.
assert.equal(listingCurrency('2513.HK'), 'HKD');
assert.equal(listingCurrency('688836.SS'), 'CNY');
assert.equal(listingCurrency('NXT.AX'), 'AUD');
assert.equal(listingCurrency('ANT'), 'USD');
near(convert(7, 'CNY', 'HKD', perUsd), 8);
assert.equal(convert(7, 'KRW', 'HKD', perUsd), undefined);

// ADR ratio, conversion, normalized income preferred, losses kept negative.
const tsm = { currency: 'TWD', asOf: '2026-09-30', shares: 10, normalizedIncome: 640, netIncome: 9999, freeCashFlow: -320 };
const ps1 = perShare(tsm, { symbol: 'TSM', sharesPerUnit: 5, perUsd });
near(ps1.eps, 10);
near(ps1.fcfPerShare, -5);
assert.deepEqual(perShare(null, { symbol: 'TSM', perUsd }), {});

// MiniMax case: USD revenue against an HKD price must be converted.
near(priceToSales({ symbol: '0100.HK', price: 80, shares: 10, st: { currency: 'USD', revenue: 10 }, perUsd }), 10);
assert.equal(priceToSales({ symbol: '0100.HK', price: 80, shares: 10, st: { currency: 'KRW', revenue: 10 }, perUsd }), undefined);

// Peers: median, symmetric ±15% band, no label below three peers.
assert.equal(median([1, 100, 3]), 3);
assert.equal(median([1, 3]), 2);
assert.equal(comparePeers(60, [130, 70]).label, null);
assert.equal(comparePeers(60, [130, 70]).rank, 3);
assert.equal(comparePeers(110, [100, 100, 100]).label, '合理');
assert.equal(comparePeers(116, [100, 100, 100]).label, '偏貴');
assert.equal(comparePeers(84, [100, 100, 100]).label, '便宜');
assert.equal(comparePeers(84, []), null);

// Leaving P/S needs profit, cash AND a usable P/E.
const good = { operatingIncome: 1, freeCashFlow: 1 };
assert.equal(readyForFairPrice(good, { price: 50, eps: 1 }).ready, true);
assert.equal(readyForFairPrice(good, { price: 690, eps: 1.4 }).ready, false);
assert.equal(readyForFairPrice({ operatingIncome: -1, freeCashFlow: 1 }, { price: 50, eps: 1 }).ready, false);
assert.equal(readyForFairPrice({}, { price: 50, eps: -1 }).ready, false);

// Statement parsing: latest point wins, an older trailing figure is dropped,
// operating cash flow is derived when the filer has no line for it.
const series = (type, ...pts) => ({ meta: { type: [type] }, [type]: pts.map(([asOfDate, raw]) => ({ asOfDate, currencyCode: 'CNY', reportedValue: { raw } })) });
const st = parseStatements({ timeseries: { result: [
  series('trailingOperatingRevenue', ['2026-06-30', 90], ['2026-09-30', 100]),
  series('trailingOperatingIncome', ['2026-06-30', 5]),
  series('trailingFreeCashFlow', ['2026-09-30', 3]),
  series('trailingCapitalExpenditure', ['2026-09-30', -2]),
  series('quarterlyOrdinarySharesNumber', ['2026-06-30', 11]),
  { meta: { type: ['trailingNetIncomeCommonStockholders'] } },
] } });
assert.equal(st.revenue, 100);
assert.equal(st.operatingIncome, undefined);
assert.equal(st.operatingCashFlow, 5);
assert.equal(st.shares, 11);
assert.equal(parseStatements({ timeseries: { result: [] } }), null);

// Fair price: caps, light rules, implied growth.
const G = { exitPeCap: 25, scenarios: { base: { growthMult: 1, pegMult: 1, erpMult: 1 }, bear: { growthMult: 0.7, pegMult: 0.8, erpMult: 1.15 } } };
const P = { growth: 0.34, beta: 1, riskFree: 0.04, erp: 0.06, pegMult: 2, horizon: 5 };
near(valueRange(1, P, G).base, 25 * (1.34 / 1.1) ** 5);
assert.equal(valueRange(-1, P, G).base, undefined);
near(calcFairPrice({ ...P, today: 1, growth: 0.1, exitPeCap: 25 }).fairToday, 20);
const v = { bear: 50, base: 100 };
assert.equal(signalLight({ price: 40, eps: v, fcf: v }), '🟢');
assert.equal(signalLight({ price: 40, eps: v, fcf: { bear: 30 } }), '🟡');
assert.equal(signalLight({ price: 40, eps: v, fcf: {} }), '🟡');
assert.equal(signalLight({ price: 40, eps: v, fcf: v, cyclical: true }), '🟡');
assert.equal(signalLight({ price: 101, eps: v, fcf: v }), '⚪');
assert.equal(signalLight({ price: 40, eps: {}, fcf: v }), '⚪');
const need = impliedGrowth(20, 1, P, G);
assert.ok(Math.abs(need - 0.1) < 1e-6);
assert.equal(impliedGrowth(20, -1, P, G), undefined);

// Holiday check: 15h-old ASX close is fresh, 39h is not; no quotes ≠ holiday.
const now = Date.parse('2026-12-26T00:00:00Z');
const ago = h => now / 1000 - h * 3600;
assert.equal(isStaleClose([ago(15), ago(39), undefined], 30, now), false);
assert.equal(isStaleClose([ago(39)], 30, now), true);
assert.equal(isStaleClose([undefined], 30, now), false);

// SEC: trailing year = last fiscal year + year to date − year-ago stretch.
const fact = (start, end, val, filed = '2026-11-01') => ({ start, end, val, filed });
const flow = (fy, ytd, prior) => ({ units: { USD: [fact('2025-01-01', '2025-12-31', fy), fact('2026-01-01', '2026-09-27', ytd), fact('2025-01-01', '2025-09-28', prior)] } });
const secFacts = { facts: { 'us-gaap': {
  NetIncomeLoss: flow(100, 90, 70), NetCashProvidedByUsedInOperatingActivities: flow(200, 180, 150),
  PaymentsToAcquirePropertyPlantAndEquipment: flow(40, 30, 20),
  Revenues: flow(1000, 900, 700), RevenueFromContractWithCustomerExcludingAssessedTax: flow(900, 800, 650),
  WeightedAverageNumberOfDilutedSharesOutstanding: { units: { shares: [fact('2026-06-29', '2026-09-27', 11), fact('2026-01-01', '2026-09-27', 10)] } },
} } };
const sec = parseSecStatements(secFacts);
assert.deepEqual([sec.asOf, sec.netIncome, sec.operatingCashFlow, sec.capex, sec.revenue, sec.shares], ['2026-09-27', 120, 230, 50, 1200, 11]);
const yh = { currency: 'USD', asOf: '2026-09-30', netIncome: 120, operatingCashFlow: 230, normalizedIncome: 110, revenue: 1190, shares: 12, freeCashFlow: 1 };
const ok = mergeStatements(yh, sec);
assert.deepEqual([ok.source.status, ok.asOf, ok.normalizedIncome, ok.freeCashFlow, ok.shares], ['checked', '2026-09-27', 110, 180, 12]);
assert.deepEqual(mergeStatements({ ...yh, netIncome: 130 }, sec).source, { status: 'mismatch', fields: ['淨利'] });
const newer = mergeStatements({ ...yh, asOf: '2026-06-30' }, sec);
assert.deepEqual([newer.source.status, newer.normalizedIncome, newer.netIncome, newer.shares], ['sec', undefined, 120, 11]);
assert.equal(mergeStatements(yh, null).source.status, 'yahoo');
assert.equal(mergeStatements({ ...yh, asOf: '2026-12-31' }, sec).source.status, 'yahoo');
assert.equal(mergeStatements(null, null), null);
const young = { currency: 'USD', asOf: '2026-09-27', quarterNetIncome: 44 };
assert.equal(mergeStatements({ ...yh, quarterNetIncome: 44 }, young).source.status, 'checked');
assert.equal(mergeStatements({ ...yh, quarterNetIncome: 50 }, young).source.status, 'mismatch');
const at = Date.parse('2027-04-01');
assert.match(describeSource(ok, 'NVDA', at), /可能不是最新/);
assert.doesNotMatch(describeSource({ ...ok, source: { status: 'yahoo' } }, 'NXT.AX', at), /可能不是最新/);

// AU inputs: owner earnings from parts, daily check against Yahoo.
const yr = { end: '2026-06-30', income: 100, depreciation: 50, capex: 40, lease: 10, adjust: [{ m: 5 }] };
near(ownerEarningsM([yr]), 105);
near(ownerEarningsM([yr, { end: '2025-06-30', income: 50, depreciation: 50, capex: 45 }]), 80);
const ref = { '2026-06-30': { income: 101e6, depreciation: 50e6, capex: -60e6 } };
const chk = checkYears({ years: [yr], sharesM: 10 }, ref);
assert.deepEqual([chk.checked, chk.bad, chk.missing, chk.newer], [['淨利', '折舊'], ['2026 資本支出'], ['股數'], null]);
assert.deepEqual(checkYears({ years: [yr], skipCheck: ['capex'] }, ref).bad, []);
assert.equal(checkYears({ years: [yr] }, { ...ref, '2027-06-30': { income: 1 } }).newer, '2027-06-30');
assert.match(describeInputs({ check: null })[0], /連不到/);
const rmd = { source: { status: 'checked' }, asOf: 'x', normalizedIncome: 100e6, netIncome: 120e6, depreciation: 20e6, secCapex: 10e6, coverShares: 5e6 };
assert.deepEqual(secInputs(rmd, 9), { ownerEarningsM: 110, sharesM: 5, asOf: 'x' });
assert.equal(secInputs({ ...rmd, source: { status: 'yahoo' } }, 9), null);
assert.equal(secInputs({ ...rmd, depreciation: undefined }, 9), null);

console.log('stock valuation: all checks passed');
