// ASX company announcements (public HTML list, no key). Used by the AU value
// digest to notice new results (half-year, full-year, quarterly) published
// after a valuation was last reviewed, and to feed the past 24h's
// announcement titles into the news summary. Best-effort: any failure returns
// an empty list and the digest carries on without the alert.

const UA = 'Mozilla/5.0 (compatible; finance-digest/1.0)';

function unescapeHtml(s) {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');
}

// Announcements for one ASX code in one calendar year, newest first:
// [{ date: 'YYYY-MM-DD', title }].
export async function fetchAnnouncements(code, year) {
  const url = `https://www.asx.com.au/asx/v2/statistics/announcements.do?by=asxCode&asxCode=${encodeURIComponent(code)}&timeframe=Y&year=${year}`;
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();
    const out = [];
    for (const row of html.match(/<tr>[\s\S]*?<\/tr>/g) || []) {
      const m = /(\d\d)\/(\d\d)\/(\d{4})[\s\S]*?idsId=\d+">\s*([\s\S]*?)<br/.exec(row);
      if (!m) continue;
      out.push({ date: `${m[3]}-${m[2]}-${m[1]}`, title: unescapeHtml(m[4].replace(/\s+/g, ' ').trim()) });
    }
    return out;
  } catch (err) {
    console.warn(`  ASX announcements ${code} ${year}: failed (${err.message})`);
    return [];
  }
}

// A results release, not a notice that results are coming.
const RESULTS_RE = /half[- ]year|interim (results|report|financial)|full[- ]year|annual report|appendix 4[de]|results for the .*quarter|quarter(ly)? .*results|\b[1-4]q\d{2}|\b[12]h\d{2} results/i;
const NOT_RESULTS_RE = /advance notice|announcement date|to report|webcast notification|briefing|presentation|production|teleconference|notice of/i;

export function isResultsRelease(title) {
  return RESULTS_RE.test(title) && !NOT_RESULTS_RE.test(title);
}
