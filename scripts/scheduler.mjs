#!/usr/bin/env node
// ============================================================================
// Dispatcher — scheduler.mjs
//
// Why this exists: GitHub's `schedule:` trigger is best-effort, and runs
// queued at the top of the hour get delayed under load. From 2026-09 to
// 2026-12 the delay on this repo grew from ~2h to 10-14h, so the "7am
// Sydney" briefings started arriving at 7-10pm Sydney. A single daily cron
// cannot fix that: however early you set it, a long enough delay still lands
// it in the evening, and a short one sends it at midnight.
//
// Instead a light workflow ticks every 30 minutes and, on each tick, starts
// every digest that is due: its Sydney weekday matches, its Sydney local time
// has passed, and it has not already run today (Sydney date). The first tick
// after the target time sends it, so a 12-hour scheduler backlog costs at most
// one tick, not 12 hours. Times are Sydney local, so daylight saving no longer
// moves the briefings by an hour twice a year.
//
// Any run of the workflow already created today (Sydney) counts as done,
// whatever its outcome: a failed run may have failed after delivering, and a
// retry would send the briefing twice. A manual run counts too, so running a
// workflow by hand in the morning replaces that day's automatic run.
// ============================================================================

const TOKEN = process.env.GITHUB_TOKEN || '';
const REPO  = process.env.GITHUB_REPOSITORY || '';
const REF   = process.env.DISPATCH_REF || 'main';
const DRY   = process.env.DRY_RUN === 'true';
const TZ    = 'Australia/Sydney';

// days: Sydney weekdays, 0 = Sunday. at: Sydney local time "HH:MM".
// after: another workflow that must have completed today first.
export const JOBS = [
  { workflow: 'dc.yml',        days: [0, 1, 2, 3, 4, 5, 6], at: '07:00' },
  { workflow: 'geopo.yml',     days: [0, 1, 2, 3, 4, 5, 6], at: '08:00' },
  // The daily AI run only archives; Telegram gets the Sunday selection.
  { workflow: 'digest.yml',    days: [0, 1, 2, 3, 4, 5, 6], at: '09:00', inputs: { delivery_override: 'stdout' } },
  // Tue-Sat Sydney = the morning after each US trading day.
  { workflow: 'stock.yml',     days: [2, 3, 4, 5, 6],       at: '09:00' },
  // Tue-Sat Sydney = the morning after each ASX trading day.
  { workflow: 'au-value.yml',  days: [2, 3, 4, 5, 6],       at: '07:30' },
  { workflow: 'macro.yml',     days: [6],                   at: '07:00' },
  { workflow: 'startup.yml',   days: [0],                   at: '06:00' },
  { workflow: 'ai-weekly.yml', days: [0],                   at: '09:30', after: 'digest.yml' },
];

// -- Sydney clock -----------------------------------------------------------

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function sydneyParts(date) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-AU', {
      timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23',
    }).formatToParts(date).map(p => [p.type, p.value]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
    weekday: WEEKDAYS.indexOf(parts.weekday),
  };
}

// -- GitHub API -------------------------------------------------------------

async function gh(path, init = {}) {
  const res = await fetch(`https://api.github.com/repos/${REPO}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
  if (!res.ok) {
    const body = (await res.text().catch(() => '')).slice(0, 200);
    throw new Error(`${init.method || 'GET'} ${path}: HTTP ${res.status} ${body}`);
  }
  return res.status === 204 ? null : res.json();
}

async function runsToday(workflow, today) {
  const data = await gh(`/actions/workflows/${workflow}/runs?per_page=30`);
  return (data.workflow_runs || []).filter(r => sydneyParts(new Date(r.created_at)).date === today);
}

// Dispatch, then wait until the new run is listed, so the next tick (which
// the concurrency group runs strictly after this one) cannot start it again.
async function dispatch(job) {
  const since = Date.now() - 5_000;
  await gh(`/actions/workflows/${job.workflow}/dispatches`, {
    method: 'POST',
    body: JSON.stringify({ ref: REF, inputs: job.inputs || {} }),
  });
  for (let i = 0; i < 12; i++) {
    await new Promise(r => setTimeout(r, 5_000));
    const data = await gh(`/actions/workflows/${job.workflow}/runs?per_page=5&event=workflow_dispatch`);
    if ((data.workflow_runs || []).some(r => Date.parse(r.created_at) >= since)) return true;
  }
  return false;
}

// -- Decision ---------------------------------------------------------------

// Pure: what to do with one job, given the Sydney clock and today's runs.
export function decide(job, now, todaysRuns, todaysAfterRuns = []) {
  if (!job.days.includes(now.weekday)) return { action: 'skip', why: 'not scheduled today' };
  if (now.time < job.at) return { action: 'skip', why: `before ${job.at}` };
  if (todaysRuns.length) {
    return { action: 'skip', why: `already ran today (${todaysRuns[0].event}, ${todaysRuns[0].status}/${todaysRuns[0].conclusion || '-'})` };
  }
  if (job.after && !todaysAfterRuns.some(r => r.status === 'completed')) {
    return { action: 'wait', why: `waiting for ${job.after} to finish today` };
  }
  return { action: 'dispatch', why: `due at ${job.at}` };
}

async function main() {
  if (!TOKEN || !REPO) { console.error('ERROR: GITHUB_TOKEN and GITHUB_REPOSITORY are required'); process.exit(1); }
  const now = sydneyParts(new Date());
  console.log(`Sydney ${now.date} ${now.time} (${WEEKDAYS[now.weekday]})${DRY ? ' — dry run' : ''}`);

  let failed = 0;
  for (const job of JOBS) {
    try {
      // Skip the API calls for jobs that are not due on this tick.
      const pre = decide(job, now, []);
      if (pre.action === 'skip') { console.log(`  ${job.workflow}: skip — ${pre.why}`); continue; }

      const todays = await runsToday(job.workflow, now.date);
      const afterRuns = job.after ? await runsToday(job.after, now.date) : [];
      const d = decide(job, now, todays, afterRuns);
      if (d.action !== 'dispatch' || DRY) {
        console.log(`  ${job.workflow}: ${DRY && d.action === 'dispatch' ? 'would dispatch' : d.action} — ${d.why}`);
        continue;
      }
      const seen = await dispatch(job);
      console.log(`  ${job.workflow}: dispatched — ${d.why}${seen ? '' : ' (run not listed yet after 60s)'}`);
    } catch (err) {
      failed++;
      console.error(`  ${job.workflow}: ERROR ${err.message}`);
    }
  }
  if (failed) process.exit(1);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(err => { console.error('ERROR:', err.message); process.exit(1); });
}
