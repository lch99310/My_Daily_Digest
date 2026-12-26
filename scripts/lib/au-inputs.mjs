// Inputs of the AU value digest, with their provenance.
//
// Net profit, depreciation, capex, cash and share count are typed from the
// annual report and compared with Yahoo every day. Lease principal, AFFO and
// one-off adjustments have no free structured source, so they stay typed by
// hand and the card names them with how far each was checked. ResMed files
// with the SEC and is recalculated from its filings instead.

const DAY = 86_400_000;
const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
const NAMES = { income: '淨利', depreciation: '折舊', capex: '資本支出', cash: '現金', shares: '股數' };

// Average over the listed years of: income + depreciation − capex − lease
// principal + adjustments. In millions of the reporting currency.
export function ownerEarningsM(years) {
  const each = years.map(y => y.income + y.depreciation - y.capex - (y.lease || 0)
    + (y.adjust || []).reduce((s, a) => s + a.m, 0));
  return each.reduce((s, x) => s + x, 0) / each.length;
}

// Compare every typed year with Yahoo's annual statements.
//   annual: { 'YYYY-MM-DD': { income, depreciation, capex, cash, shares } } in units
export function checkYears(valuation, annual, { tolerance = 0.03 } = {}) {
  const years = [...valuation.years].sort((a, b) => a.end.localeCompare(b.end));
  const last = years[years.length - 1];
  const checked = new Set(), bad = [], missing = new Set();
  for (const y of years) {
    const ref = annual[y.end] || {};
    const typed = { income: y.income, depreciation: y.depreciation, capex: y.capex, cash: y.cash,
      shares: y === last ? valuation.sharesM : undefined };
    for (const [key, value] of Object.entries(typed)) {
      // skipCheck: Yahoo defines the line differently; `manual` says why.
      if (!Number.isFinite(value) || valuation.skipCheck?.includes(key)) continue;
      const other = Math.abs(ref[key]) / 1e6;
      if (!Number.isFinite(other)) { missing.add(NAMES[key]); continue; }
      if (Math.abs(value - other) > tolerance * other) bad.push(`${y.end.slice(0, 4)} ${NAMES[key]}`);
      else checked.add(NAMES[key]);
    }
  }
  const newest = Object.keys(annual).sort().pop();
  return {
    asOf: last.end,
    checked: [...checked].filter(n => !missing.has(n) && !bad.some(b => b.endsWith(n))),
    missing: [...missing],
    bad,
    newer: newest && days(last.end, newest) > 8 ? newest : null,
  };
}

// ResMed: SEC filing for the trailing year. Income without one-off items comes
// from Yahoo when it covers the same period, else the filed net profit.
export function secInputs(st, sharesM) {
  if (!['checked', 'mismatch', 'sec'].includes(st?.source?.status)) return null;
  const income = Number.isFinite(st.normalizedIncome) ? st.normalizedIncome : st.netIncome;
  const parts = [income, st.depreciation, st.secCapex];
  if (!parts.every(Number.isFinite)) return null;
  return {
    ownerEarningsM: (income + st.depreciation - st.secCapex) / 1e6,
    sharesM: st.coverShares > 0 ? st.coverShares / 1e6 : sharesM,
    asOf: st.asOf,
  };
}

// Card lines. `manual`: [{ name, note }] typed inputs and how they were checked.
export function describeInputs({ check, manual = [], secNote }) {
  const out = [];
  if (secNote) out.push(secNote);
  if (check === null) out.push('⚠️ 今天連不到 Yahoo 財報，沒有核對');
  if (check) {
    if (check.checked.length) out.push(`✅ 自動對過 Yahoo：${check.checked.join('、')}（財報截至 ${check.asOf}）`);
    if (check.bad.length) out.push(`⚠️ 和 Yahoo 不一致：${check.bad.join('、')}`);
    if (check.missing.length) out.push(`Yahoo 沒有、未對：${check.missing.join('、')}`);
    if (check.newer) out.push(`⚠️ 已有更新的年報（${check.newer}），數字待更新`);
  }
  if (manual.length) out.push(`✍️ 手填：${manual.map(m => `${m.name}（${m.note}）`).join('、')}`);
  return out;
}
