// ADO-651: the after-deploy PROD checks behind `npm run verify:prod`, as pure functions over what
// scripts/qa/verify-prod.mjs reads from GitHub (run lists, run logs, run jobs). Nothing here touches
// a database. Every check returns { status, evidence }, where status is
//   PASS  PROD shows the acceptance criterion holding,
//   FAIL  PROD shows it does not,
//   WAIT  not enough PROD runs or days yet to decide.
// A check passes only on positive evidence: "nothing went wrong" with nothing observed is a WAIT.

import { DAILY_SLOT_END_HOUR_UTC } from './daily-check-window.js';

export const PASS = 'PASS';
export const FAIL = 'FAIL';
export const WAIT = 'WAIT';

// The numbers in the cards' acceptance criteria
export const RSS_RUNS = 6;               // "across 6 PROD runs" (ADO-642 AC 4 and 6)
const ZERO_ROW_REFRESH_LIMIT_MS = 2000;  // ADO-642 AC 4
const PER_ROW_LIMIT_MS = 50;             // ADO-642 AC 4
const PER_ROW_MIN_ROWS = 10;             // below this the refresh's fixed cost swamps the per-row cost
const DISPATCH_TOLERANCE_MIN = 10;       // ADO-644 AC 4: "within 10 minutes of the scheduled time"
const DISPATCH_DAYS = 3;                 // ADO-644 AC 4: "3 days in a row"

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// ---------------------------------------------------------------------------------------------
// Reading what the runs logged
// ---------------------------------------------------------------------------------------------

/** `gh run view --log` prints "<job>\t<step>\t<timestamp> <text>" per line: keep only the text. */
export function logLines(rawLog) {
  return rawLog.split('\n').map((line) => line.replace(/\r$/, '').replace(/^[^\t]*\t[^\t]*\t\S+ ?/, ''));
}

/** What one PROD RSS run logged: tracker refreshes, ANN lookups and errors, story maintenance. */
export function parseRssRun(rawLog) {
  const lines = logLines(rawLog);
  const refreshes = [];
  let refreshFailures = 0;
  let annLookups = 0;
  let annErrors = 0;
  for (const line of lines) {
    const refresh = /refresh_tracker_derived rows_changed=(\d+) took_ms=(\d+) calls=(\d+)/.exec(line);
    if (refresh) refreshes.push({ rowsChanged: Number(refresh[1]), tookMs: Number(refresh[2]), calls: Number(refresh[3]) });
    if (line.includes('refresh-tracker: FAILED')) refreshFailures += 1;
    if (/ANN block error/i.test(line)) annErrors += 1;
    else if (line.includes('[candidate-gen] ANN block:')) annLookups += 1;
  }
  return { refreshes, refreshFailures, annLookups, annErrors, maintenance: parseStoryMaintenance(lines) };
}

// A value as Node's console.log prints it: a number, a keyword, or a string in ', " or ` quotes
// (Node picks the quote that the string itself does not contain).
const VALUE = String.raw`-?\d+(?:\.\d+)?|true|false|null|undefined|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|` + '`(?:[^`\\\\]|\\\\.)*`';
const FIELD = new RegExp(String.raw`(\w+): (${VALUE})`, 'g');
const QUOTED = new RegExp(String.raw`'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|` + '`(?:[^`\\\\]|\\\\.)*`', 'g');

function parseValue(raw) {
  if (/^['"`]/.test(raw)) return raw.slice(1, -1);
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (raw === 'null' || raw === 'undefined') return null;
  return Number(raw);
}

/**
 * The run's printed stats hold a `story_maintenance: { retire: {...}, aging: {...} }` block (ADO-646).
 * Node prints it across lines, or a short object on one line; the block ends where its braces close.
 * Returns { steps: { aging: {rows_changed, ...}, retire_embeddings: {...} }, error } or null when the
 * run printed no block.
 */
export function parseStoryMaintenance(lines) {
  const start = lines.findIndex((l) => /\bstory_maintenance: \{/.test(l));
  if (start === -1) return null;

  const block = [];
  let depth = 0;
  for (let i = start; i < lines.length; i += 1) {
    const text = i === start ? lines[i].slice(lines[i].indexOf('story_maintenance: {') + 'story_maintenance: '.length) : lines[i];
    block.push(text);
    const braces = text.replace(QUOTED, '');
    depth += (braces.match(/\{/g) || []).length - (braces.match(/\}/g) || []).length;
    if (depth <= 0) break;
  }

  const steps = {};
  let current = null;
  let error = null;
  for (const line of block) {
    for (const [, key, raw] of line.matchAll(FIELD)) {
      const value = parseValue(raw);
      if (key === 'step') current = steps[value] = {};
      else if (current) current[key] = value;
      if (key === 'error' && value !== null) error = error ?? String(value);
    }
  }
  return { steps, error };
}

/** Every `[daily-claim] <check> <date>: ...` outcome in a health-check run log (ADO-645). */
export function parseDailyClaims(rawLog) {
  const claims = [];
  for (const line of logLines(rawLog)) {
    const m = /\[daily-claim\] (\S+) (\d{4}-\d{2}-\d{2}): (claimed by run \S+( \(forced\))?|skipped|could not claim)/.exec(line);
    if (m) claims.push({ check: m[1], date: m[2], outcome: claimOutcome(m[3], Boolean(m[4])) });
  }
  return claims;
}

function claimOutcome(text, forced) {
  if (text === 'skipped') return 'skipped';
  if (text === 'could not claim') return 'unclaimed';
  return forced ? 'forced' : 'claimed';
}

/**
 * A run's attempts as separate records, oldest first. A re-run is its own event, often on another
 * day, with its own result, jobs and log, so every check judges attempts, never whole runs: each
 * record carries its attempt's start time as `createdAt`. `attempts` are what
 * `gh run view <id> --attempt N --json attempt,startedAt,status,conclusion[,jobs]` returned.
 */
export function attemptRecords(run, attempts) {
  return attempts.map((a) => ({ ...run, attempt: a.attempt, createdAt: a.startedAt, status: a.status, conclusion: a.conclusion, jobs: a.jobs }));
}

/** How evidence names a record: its run id, plus the attempt when it is a re-run. */
export function runLabel(r) {
  return r.attempt > 1 ? `${r.id} (attempt ${r.attempt})` : String(r.id);
}

/** A SCOTUS run's jobs (`gh run view --json jobs`): did its fetch step succeed? */
export function scotusFetched(jobs, fetchStep) {
  return jobs.some((j) => (j.steps || []).some((s) => s.name === fetchStep && s.conclusion === 'success'));
}

/**
 * A scheduled SCOTUS run's jobs: 'skipped' when the backup guard succeeded and the pipeline job was
 * skipped (the guard chose to skip), 'off' when both were skipped (the PROD schedule kill switch),
 * 'ran' when the pipeline job ran, null when the jobs do not show it.
 */
export function scotusGuardVerdict(jobs, { pipelineJob, guardJob }) {
  const pipeline = jobs.find((j) => j.name === pipelineJob);
  if (!pipeline) return null;
  if (pipeline.conclusion !== 'skipped') return 'ran';
  return jobs.find((j) => j.name === guardJob)?.conclusion === 'success' ? 'skipped' : 'off';
}

// ---------------------------------------------------------------------------------------------
// Checks. "Runs" are attempt records (attemptRecords above), newest first, already limited to the
// card's PROD window (after its deploy). RSS runs are the successful ones; the others say nothing
// about these ACs.
// ---------------------------------------------------------------------------------------------

/** ADO-642 AC 4: a refresh that changes nothing stays under 2 s on each of the last 6 runs that logged one. */
export function checkZeroRowRefresh(runs) {
  const failedRun = runs.find((r) => r.refreshFailures);
  if (failedRun) return { status: FAIL, evidence: `the refresh FAILED in run ${failedRun.id}` };
  const times = runs
    .map((r) => r.refreshes.find((x) => x.rowsChanged === 0)?.tookMs)
    .filter((ms) => ms !== undefined)
    .slice(0, RSS_RUNS);
  const slow = times.filter((ms) => ms >= ZERO_ROW_REFRESH_LIMIT_MS);
  const evidence = times.length ? `${times.join(', ')} ms` : 'no 0-row refresh logged yet';
  if (slow.length) return { status: FAIL, evidence: `${slow.length} at or over ${ZERO_ROW_REFRESH_LIMIT_MS} ms: ${evidence}` };
  if (times.length < RSS_RUNS) return { status: WAIT, evidence: `${times.length} of ${RSS_RUNS} runs: ${evidence}` };
  return { status: PASS, evidence };
}

/**
 * ADO-642 AC 4: each changed row costs well under 50 ms. Every refresh call also pays a fixed cost
 * (a 0-row refresh is one call, so it shows that cost), and a big refresh is split into `calls`
 * batches, so the per-row cost is (took - calls x typical 0-row took) / rows, judged only on
 * refreshes big enough that the fixed cost no longer dominates. Looks at every run since the deploy.
 */
export function checkPerRowRefresh(runs) {
  const all = runs.flatMap((r) => r.refreshes);
  const fixed = median(all.filter((x) => x.rowsChanged === 0).map((x) => x.tookMs)) ?? 0;
  const big = all.filter((x) => x.rowsChanged >= PER_ROW_MIN_ROWS);
  if (!big.length) {
    const small = all.filter((x) => x.rowsChanged > 0).map((x) => `${x.rowsChanged} rows in ${x.tookMs} ms`);
    return { status: WAIT, evidence: `no refresh of ${PER_ROW_MIN_ROWS}+ rows yet${small.length ? ` (${small.join(', ')})` : ''}` };
  }
  const costs = big.map((x) => ({ ...x, perRow: Math.max(0, x.tookMs - fixed * (x.calls || 1)) / x.rowsChanged }));
  const evidence = costs.map((c) => `${c.rowsChanged} rows in ${c.tookMs} ms = ${c.perRow.toFixed(1)} ms/row`).join('; ');
  return { status: costs.every((c) => c.perRow < PER_ROW_LIMIT_MS) ? PASS : FAIL, evidence: `${evidence} (fixed cost ${fixed} ms)` };
}

/** ADO-642 AC 6 / ADO-635 AC 2: no ANN statement timeouts across the last 6 PROD runs. */
export function checkAnnTimeouts(allRuns) {
  const runs = allRuns.slice(0, RSS_RUNS);
  const errors = runs.reduce((n, r) => n + r.annErrors, 0);
  const lookups = runs.reduce((n, r) => n + r.annLookups, 0);
  const evidence = `${errors} errors, ${lookups} lookups in ${runs.length} runs (per run: ${runs.map((r) => r.annErrors).join(', ') || 'none'})`;
  if (errors) return { status: FAIL, evidence };
  if (runs.length < RSS_RUNS || lookups === 0) return { status: WAIT, evidence };
  return { status: PASS, evidence };
}

/**
 * ADO-646: every PROD run since the deploy printed its story maintenance, without an error, and each
 * of its `steps` (story-maintenance.js) was really called in at least one of them. A run can call
 * neither (the RSS run left no time), so a printed block alone proves nothing.
 */
export function checkStoryMaintenance(runs, { steps }) {
  if (!runs.length) return { status: WAIT, evidence: 'no PROD run since the deploy yet' };
  const missing = runs.filter((r) => !r.maintenance);
  const failed = runs.filter((r) => r.maintenance?.error);
  const neverCalled = steps.filter((step) => !runs.some((r) => r.maintenance?.steps[step]?.calls > 0));
  const aging = runs.reduce((n, r) => n + (r.maintenance?.steps.aging?.rows_changed ?? 0), 0);
  const retired = runs.reduce((n, r) => n + (r.maintenance?.steps.retire_embeddings?.stories_cleared ?? 0), 0);
  const latest = runs[0].maintenance?.steps ?? {};
  const pending = Object.entries(latest).filter(([, s]) => s.pending).map(([name]) => name);
  const evidence = `${runs.length} runs: ${aging} stories aged, ${retired} stories' embeddings retired`
    + (pending.length ? `; still pending: ${pending.join(', ')}` : '');
  if (failed.length) return { status: FAIL, evidence: `error "${failed[0].maintenance.error}" in run ${runLabel(failed[0])}; ${evidence}` };
  if (missing.length) return { status: FAIL, evidence: `no story_maintenance block in run ${missing.map(runLabel).join(', ')}; ${evidence}` };
  if (neverCalled.length) return { status: WAIT, evidence: `no run called ${neverCalled.join(', ')} yet; ${evidence}` };
  return { status: PASS, evidence };
}

/**
 * ADO-644 AC 4: on 3 days in a row, a workflow_dispatch SCOTUS run started within 10 minutes after
 * the trigger's daily slot (`slot` = { hour, minute } UTC) and fetched. Days count from the deploy
 * (`since`), and only once their window has closed (`now`). Dispatch runs include unfinished ones.
 * A missed day stays a FAIL: after fixing the cause, move the card's `since` past it.
 */
export function checkScotusDispatch(dispatchRuns, { since, now, slot, formatTime = iso }) {
  const window = DISPATCH_TOLERANCE_MIN * MINUTE;
  const first = new Date(since);
  first.setUTCHours(slot.hour, slot.minute, 0, 0);
  if (first < new Date(since)) first.setUTCDate(first.getUTCDate() + 1);

  const met = [];
  for (let slotTime = first.getTime(); slotTime + window <= now && met.length < DISPATCH_DAYS; slotTime += DAY) {
    // every dispatch in the window counts (a manual one next to Netlify's must not hide it)
    const inWindow = dispatchRuns.filter((r) => {
      const t = Date.parse(r.createdAt);
      return t >= slotTime && t <= slotTime + window;
    });
    const good = inWindow.filter((r) => r.status === 'completed' && r.fetched)
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))[0];
    const before = met.length ? `; before that: ${met.join(', ')}` : '';
    if (!good) {
      if (inWindow.some((r) => r.status !== 'completed')) return { status: WAIT, evidence: `the dispatch after ${formatTime(slotTime)} is still running${before}` };
      const what = inWindow.length ? `the dispatch(es) did not fetch (run ${inWindow.map(runLabel).join(', ')})` : 'no dispatch';
      return { status: FAIL, evidence: `${what} within ${DISPATCH_TOLERANCE_MIN} min of ${formatTime(slotTime)}${before}` };
    }
    met.push(formatTime(Date.parse(good.createdAt)));
  }
  const evidence = `${met.length} of ${DISPATCH_DAYS} days${met.length ? `: ${met.join(', ')}` : ''}`;
  return { status: met.length >= DISPATCH_DAYS ? PASS : WAIT, evidence };
}

/**
 * ADO-644 AC 2: a late scheduled SCOTUS run does not repeat the day's fetch. Judged on the outcome,
 * not by re-deriving the guard's decision: in each SCOTUS day (from one trigger slot to the next) a
 * scheduled run that fetched is the only run that fetched, and at least one late run was seen
 * skipping. `runs` are the dispatch attempts plus the finished scheduled attempts, each with
 * `fetched` and, for scheduled ones, `verdict`; a re-run counts in the SCOTUS day it ran in.
 * A second manual dispatch is not a cron repeat and is not judged here.
 */
export function checkScotusOneFetchPerDay(runs, { slot, formatTime = iso }) {
  const days = new Map();
  for (const run of runs.filter((r) => r.fetched)) {
    const day = slotStart(Date.parse(run.createdAt), slot);
    days.set(day, [...(days.get(day) ?? []), run]);
  }
  for (const [day, fetches] of days) {
    if (fetches.length > 1 && fetches.some((r) => r.event === 'schedule')) {
      return { status: FAIL, evidence: `a late cron run repeated the fetch in the SCOTUS day from ${formatTime(day)}: runs ${fetches.map(runLabel).join(', ')}` };
    }
  }
  const skips = runs.filter((r) => r.verdict === 'skipped' && !r.fetched).map((r) => formatTime(Date.parse(r.createdAt)));
  const evidence = `${days.size} day(s) without a repeated fetch; late runs skipped: ${skips.join(', ') || 'none yet'}`;
  return { status: skips.length ? PASS : WAIT, evidence };
}

/** The most recent daily slot ({ hour, minute } UTC) at or before `t`. */
function slotStart(t, slot) {
  const d = new Date(t);
  d.setUTCHours(slot.hour, slot.minute, 0, 0);
  if (d.getTime() > t) d.setUTCDate(d.getUTCDate() - 1);
  return d.getTime();
}

/**
 * ADO-645 AC 1: each daily check (`checks`) is claimed exactly once per day; other runs log skipped.
 * A day is required once its whole claim window (12:00 UTC to 12:00 UTC the next day) lies between
 * the deploy (`since`) and `now`; a required day with no claim is a FAIL.
 */
export function checkDailyClaims(claims, { checks, since, now }) {
  const days = new Map();
  for (const c of claims) {
    const key = `${c.check} ${c.date}`;
    const day = days.get(key) ?? { claimed: 0, forced: 0, skipped: 0, unclaimed: 0 };
    day[c.outcome] += 1;
    days.set(key, day);
  }
  const describe = ([key, d]) => `${key}: ${d.claimed} claimed, ${d.skipped} skipped`
    + (d.forced ? `, ${d.forced} forced` : '') + (d.unclaimed ? `, ${d.unclaimed} could not claim` : '');

  const bad = [...days].filter(([, d]) => d.claimed > 1 || d.unclaimed > 0);
  if (bad.length) return { status: FAIL, evidence: bad.map(describe).join('; ') };

  const required = claimDaysBetween(Date.parse(since), now);
  for (const date of required) {
    for (const check of checks) {
      const day = days.get(`${check} ${date}`);
      if (!day || day.claimed + day.forced === 0) return { status: FAIL, evidence: `${check} was never claimed for ${date}` };
    }
  }
  const evidence = days.size ? [...days].map(describe).join('; ') : 'no daily claim logged since the deploy yet';
  return { status: required.length ? PASS : WAIT, evidence: required.length ? evidence : `no full day since the deploy yet; ${evidence}` };
}

/** Claim dates (YYYY-MM-DD) whose window [date 12:00, next day 12:00) lies within [from, to]. */
function claimDaysBetween(from, to) {
  const dates = [];
  const first = new Date(from);
  first.setUTCHours(DAILY_SLOT_END_HOUR_UTC, 0, 0, 0);
  if (first.getTime() < from) first.setUTCDate(first.getUTCDate() + 1);
  for (let start = first.getTime(); start + DAY <= to; start += DAY) dates.push(new Date(start).toISOString().slice(0, 10));
  return dates;
}

// ---------------------------------------------------------------------------------------------
// Judging one card
// ---------------------------------------------------------------------------------------------

/**
 * Runs `card.check` on the runs it may judge: created after its deploy (`card.since`) and after the
 * point from which its source read everything (`coveredFrom`). `source` = { coveredFrom, ignored,
 * <run lists> } or { error }. When the read cap cut the lists short, the window starts later than
 * the deploy and older evidence is missing, so a PASS is only a WAIT (an observed violation still FAILs).
 */
export function judgeCard(card, source, { now, formatTime = iso }) {
  if (source.error) return { status: FAIL, evidence: `could not read ${card.source} runs: ${source.error}` };
  const deploy = Date.parse(card.since);
  const start = Math.max(deploy, source.coveredFrom);
  const runs = Object.fromEntries(Object.entries(source)
    .map(([key, value]) => [key, Array.isArray(value) ? value.filter((r) => Date.parse(r.createdAt) >= start) : value]));

  let { status, evidence } = card.check({ runs, since: new Date(start).toISOString(), now });
  if (source.ignored) evidence += ` [${source.ignored} unsuccessful or unfinished run(s) left out]`;
  if (start > deploy) {
    evidence += ` [judged only from ${formatTime(start)}: older runs were not read; move the card's since forward or close the card]`;
    if (status === PASS) status = WAIT;
  }
  return { status, evidence };
}

// ---------------------------------------------------------------------------------------------

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function iso(ms) {
  return new Date(ms).toISOString();
}
