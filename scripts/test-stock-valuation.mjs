#!/usr/bin/env node
// Offline checks for the stock digest's statement and P/S maths.
// Run: node scripts/test-stock-valuation.mjs
import assert from 'node:assert/strict';
import { parseStatements } from './lib/yahoo.mjs';
import { listingCurrency, convert, perShare, median, priceToSales, comparePeers, readyForFairPrice } from './lib/fundamentals.mjs';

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

console.log('stock valuation: all checks passed');
