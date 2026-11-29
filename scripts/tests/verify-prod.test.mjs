// ADO-651: the log parsers and PASS / FAIL / WAIT rules behind `npm run verify:prod`.
import assert from 'node:assert/strict';
import {
  PASS, FAIL, WAIT, judgeCard, attemptRecords, runLabel, logLines, parseRssRun, parseStoryMaintenance, parseDailyClaims,
  scotusFetched, scotusGuardVerdict, checkZeroRowRefresh, checkPerRowRefresh, checkAnnTimeouts, checkStoryMaintenance,
  checkScotusDispatch, checkScotusOneFetchPerDay, checkDailyClaims,
} from '../lib/prod-checks.js';
import { MAINTENANCE_STEPS } from '../rss/story-maintenance.js';

// `gh run view --log` shape: job, step, timestamp, text (Windows gh can add \r)
const gh = (...texts) => texts.map((t) => `rss-tracker-prod\tUNKNOWN STEP\t2026-11-29T00:48:44.4541064Z ${t}\r`).join('\n');

// --- log parsing
assert.deepEqual(logLines(gh('hello', '  indented: 1')), ['hello', '  indented: 1']);

// the block as a TEST run printed it (November 28, 2026), inside the run's stats object
const maintenanceBlock = [
  '  story_maintenance: {',
  '    retire: {',
  "      step: 'retire_embeddings',",
  '      calls: 1,',
  '      stories_cleared: 323,',
  '      busy: false,',
  '      took_ms: 1076,',
  '      pending: false',
  '    },',
  '    aging: {',
  "      step: 'aging',",
  '      calls: 5,',
  '      rows_changed: 3727,',
  '      took_ms: 13111,',
  '      pending: true',
  '    }',
  '  }',
  "  other_stat: { error: 'not maintenance' }",
  '}',
];
{
  const run = parseRssRun(gh(
    '[candidate-gen] ANN block: 60 stories in 3415ms',
    '[candidate-gen] ANN block error: canceling statement due to statement timeout',
    '[candidate-gen] ANN block: 60 stories in 2100ms',
    'refresh_tracker_derived rows_changed=0 took_ms=766 calls=1',
    ...maintenanceBlock,
  ));
  assert.equal(run.annLookups, 2);
  assert.equal(run.annErrors, 1);
  assert.equal(run.refreshFailures, 0);
  assert.deepEqual(run.refreshes, [{ rowsChanged: 0, tookMs: 766, calls: 1 }]);
  assert.deepEqual(run.maintenance, {
    error: null,
    steps: {
      retire_embeddings: { calls: 1, stories_cleared: 323, busy: false, took_ms: 1076, pending: false },
      aging: { calls: 5, rows_changed: 3727, took_ms: 13111, pending: true },
    },
  }, 'the block ends at its closing brace: the next stat is not part of it');
  assert.equal(parseRssRun(gh('nothing here')).maintenance, null, 'no block: null (an old-code run)');
  assert.equal(parseRssRun(gh('refresh-tracker: FAILED (previous flags remain): timeout')).refreshFailures, 1);
}
{
  // a failed step is { step, error, applied } (story-maintenance.js), or a top-level { error }
  const failed = parseStoryMaintenance(['  story_maintenance: {', '    aging: {', "      step: 'aging',",
    "      error: 'canceling statement due to statement timeout',", '      applied: 120', '    }', '  }']);
  assert.equal(failed.error, 'canceling statement due to statement timeout');
  assert.equal(failed.steps.aging.applied, 120);
  assert.equal(parseStoryMaintenance(['  story_maintenance: {', "    error: 'boom'", '  }']).error, 'boom');
  // Node prints a short object on one line, and quotes a string containing ' with " (one with both with `)
  const oneLine = parseStoryMaintenance([
    `  story_maintenance: { aging: { step: 'aging', error: "can't obtain lock: 5", applied: 0 }, retire: { step: 'retire_embeddings', calls: 0 } },`,
    '  other: 1',
  ]);
  assert.deepEqual(oneLine, { error: "can't obtain lock: 5", steps: { aging: { error: "can't obtain lock: 5", applied: 0 }, retire_embeddings: { calls: 0 } } });
  assert.equal(parseStoryMaintenance(['  story_maintenance: { error: `it\'s "x" {` }', '  next: 1']).error, 'it\'s "x" {', 'backtick string; a brace inside a string does not open the block');
  assert.equal(parseStoryMaintenance(['  story_maintenance: { aging: { step: \'aging\', error: undefined } }']).error, null, 'error: undefined is no error');
}

// SCOTUS run jobs (`gh run view --json jobs`): the shapes seen on PROD, November 28, 2026
{
  const guardJob = 'Backup guard (skip a cron run after the Netlify run)';
  const skippedLate = [{ name: guardJob, conclusion: 'success', steps: [] }, { name: 'SCOTUS pipeline', conclusion: 'skipped', steps: [] }];
  const netlify = [{ name: 'SCOTUS pipeline', conclusion: 'success', steps: [{ name: 'Fetch cases', conclusion: 'success' }] }, { name: guardJob, conclusion: 'skipped', steps: [] }];
  const names = { pipelineJob: 'SCOTUS pipeline', guardJob };
  assert.equal(scotusGuardVerdict(skippedLate, names), 'skipped');
  assert.equal(scotusGuardVerdict(netlify, names), 'ran');
  assert.equal(scotusGuardVerdict(netlify, { ...names, pipelineJob: 'Renamed job' }), null);
  // Codex: the kill switch skips both jobs; that is not the guard choosing to skip
  const killSwitch = [{ name: guardJob, conclusion: 'skipped', steps: [] }, { name: 'SCOTUS pipeline', conclusion: 'skipped', steps: [] }];
  assert.equal(scotusGuardVerdict(killSwitch, names), 'off');
  assert.equal(scotusFetched(netlify, 'Fetch cases'), true);
  assert.equal(scotusFetched(skippedLate, 'Fetch cases'), false);
}

assert.deepEqual(parseDailyClaims(gh(
  '[daily-claim] ingest_health 2026-11-28: claimed by run 46187187577-1',
  '[daily-claim] stories_review 2026-11-28: skipped, run 1-1 already did this check (claimed 2026-11-28T20:35:30Z). To check again, run the workflow by hand with force.',
  '[daily-claim] ingest_health 2026-11-29: claimed by run 9-1 (forced)',
  '::warning::[daily-claim] stories_review 2026-11-29: could not claim the day (PGRST202 x). Running without a claim',
)), [
  { check: 'ingest_health', date: '2026-11-28', outcome: 'claimed' },
  { check: 'stories_review', date: '2026-11-28', outcome: 'skipped' },
  { check: 'ingest_health', date: '2026-11-29', outcome: 'forced' },
  { check: 'stories_review', date: '2026-11-29', outcome: 'unclaimed' },
]);

// --- refresh checks
const runWith = (...refreshes) => ({ refreshes: refreshes.map(([rowsChanged, tookMs]) => ({ rowsChanged, tookMs })), refreshFailures: 0, annLookups: 0, annErrors: 0 });
{
  const six = [537, 574, 490, 862, 766, 627].map((ms) => runWith([0, ms]));
  assert.equal(checkZeroRowRefresh(six).status, PASS);
  assert.equal(checkZeroRowRefresh(six.slice(0, 5)).status, WAIT, '5 of 6 runs');
  assert.equal(checkZeroRowRefresh([runWith([12, 900]), ...six]).status, PASS, 'a run that changed rows does not count against the 6');
  assert.equal(checkZeroRowRefresh([...six.slice(0, 5), runWith([0, 2000])]).status, FAIL, '2,000 ms is not under 2 s');
  assert.equal(checkZeroRowRefresh([runWith([0, 2500])]).status, FAIL, 'one slow run fails before 6 are in');
  assert.equal(checkZeroRowRefresh([{ ...runWith(), refreshFailures: 1, id: 7 }, ...six]).evidence, 'the refresh FAILED in run 7');
}
{
  assert.equal(checkPerRowRefresh([runWith([0, 600])]).status, WAIT, 'no row changed yet');
  assert.match(checkPerRowRefresh([runWith([0, 600], [3, 700])]).evidence, /no refresh of 10\+ rows yet \(3 rows in 700 ms\)/);
  // fixed cost = the typical 0-row refresh (600 ms): 50 rows in 1,100 ms = 10 ms per row
  const ok = checkPerRowRefresh([runWith([0, 580]), runWith([0, 600]), runWith([0, 640]), runWith([50, 1100])]);
  assert.equal(ok.status, PASS);
  assert.match(ok.evidence, /50 rows in 1100 ms = 10\.0 ms\/row/);
  // the pre-fix PROD cost: ~50 ms per row
  assert.equal(checkPerRowRefresh([runWith([0, 600]), runWith([40, 2600])]).status, FAIL);
  // Codex: batches each pay the fixed cost. 100 rows in 2 calls of (600 ms + 48 ms/row) = 6,000 ms: 48 ms/row
  const batched = checkPerRowRefresh([runWith([0, 600]), { refreshes: [{ rowsChanged: 100, tookMs: 6000, calls: 2 }] }]);
  assert.deepEqual([batched.status, /= 48\.0 ms\/row/.test(batched.evidence)], [PASS, true]);
}

// --- ANN timeouts: the newest 6 runs
{
  const clean = Array.from({ length: 6 }, () => ({ refreshes: [], annLookups: 1, annErrors: 0 }));
  assert.equal(checkAnnTimeouts(clean).status, PASS);
  assert.equal(checkAnnTimeouts([...clean, { annLookups: 1, annErrors: 3 }]).status, PASS, 'a 7th, older run is outside the window');
  assert.equal(checkAnnTimeouts(clean.slice(0, 4)).status, WAIT);
  assert.equal(checkAnnTimeouts(clean.map((r) => ({ ...r, annLookups: 0 }))).status, WAIT, 'no lookup ran: nothing proven');
  assert.equal(checkAnnTimeouts([{ annLookups: 3, annErrors: 1 }]).status, FAIL);
}

// --- story maintenance
{
  const check = (runs) => checkStoryMaintenance(runs, { steps: MAINTENANCE_STEPS });
  const ok = { id: 1, maintenance: { error: null, steps: { aging: { calls: 2, rows_changed: 3000, pending: true }, retire_embeddings: { calls: 1, stories_cleared: 200 } } } };
  assert.equal(check([]).status, WAIT);
  const pass = check([ok]);
  assert.equal(pass.status, PASS);
  assert.match(pass.evidence, /3000 stories aged, 200 stories' embeddings retired; still pending: aging/);
  assert.equal(check([ok, { id: 2, maintenance: null }]).status, FAIL, 'a successful run on the new code with no block');
  assert.match(check([{ id: 3, attempt: 2, maintenance: { error: 'timeout', steps: {} } }]).evidence, /error "timeout" in run 3 \(attempt 2\)/);
  // Codex round 4: the RSS run left no time, so neither step was called; the real producer's output
  // parses to a block with calls 0, which proves nothing yet
  const noTime = parseRssRun(gh('📊 Stats: {', '  story_maintenance: {',
    "    retire: { step: 'retire_embeddings', calls: 0, pending: true },", "    aging: { step: 'aging', calls: 0, pending: true }", '  }', '}'));
  const starved = check([{ id: 4, ...noTime }]);
  assert.deepEqual([starved.status, /no run called retire_embeddings, aging yet/.test(starved.evidence)], [WAIT, true]);
  assert.equal(check([{ id: 4, ...noTime }, ok]).status, PASS, 'an earlier run called both');
}

// --- SCOTUS dispatch: 3 days in a row, a finished run that fetched, within 10 minutes after 19:47 UTC
{
  const since = '2026-11-28T19:30:00Z';
  const slot = { hour: 19, minute: 47 };
  const at = (iso, extra = {}) => ({ id: iso, createdAt: iso, status: 'completed', fetched: true, ...extra });
  const runs = [at('2026-11-28T19:47:09Z'), at('2026-11-29T19:48:30Z'), at('2026-11-30T19:47:02Z')];
  const check = (list, now, opts = {}) => checkScotusDispatch(list, { since, slot, now: Date.parse(now), ...opts });
  assert.equal(check(runs, '2026-11-30T20:00:00Z').status, PASS);
  const day1 = check(runs, '2026-11-29T03:00:00Z');
  assert.deepEqual([day1.status, day1.evidence], [WAIT, '1 of 3 days: 2026-11-28T19:47:09.000Z']);
  assert.equal(check(runs, '2026-11-29T19:50:00Z').evidence, '1 of 3 days: 2026-11-28T19:47:09.000Z', "today's window still open");
  const late = check([runs[0], at('2026-11-29T20:05:00Z')], '2026-11-29T21:00:00Z');
  assert.equal(late.status, FAIL, '18 minutes late');
  assert.match(late.evidence, /no dispatch within 10 min of 2026-11-29T19:47:00.000Z; before that: 2026-11-28T19:47:09/);
  assert.equal(check([at('2026-11-28T19:47:09Z', { status: 'in_progress' })], '2026-11-28T19:58:00Z').status, WAIT, 'still running at window close: not a miss');
  assert.equal(check([at('2026-11-28T19:47:09Z', { fetched: false })], '2026-11-28T20:30:00Z').status, FAIL, 'a dispatch that did not fetch');
  // Codex: a run before the slot does not count; a manual skip_fetch run next to Netlify's does not hide it
  assert.equal(check([at('2026-11-28T19:46:10Z')], '2026-11-28T20:30:00Z').status, FAIL, 'before the scheduled time');
  assert.equal(check([at('2026-11-28T19:49:00Z', { fetched: false }), at('2026-11-28T19:47:09Z')], '2026-11-28T20:30:00Z').evidence, '1 of 3 days: 2026-11-28T19:47:09.000Z');
  // Codex round 4: the 28th's dispatch did not fetch; a re-run on the 30th did. The re-run is judged at
  // its own start, outside the 28th's window, so the 28th stays a miss
  const rescued = attemptRecords({ id: 5, event: 'workflow_dispatch' }, [
    { attempt: 1, startedAt: '2026-11-28T19:47:05Z', status: 'completed', conclusion: 'success' },
    { attempt: 2, startedAt: '2026-11-30T19:47:05Z', status: 'completed', conclusion: 'success' },
  ]).map((a, i) => ({ ...a, fetched: i === 1 }));
  const missed = check([...rescued, at('2026-11-29T19:47:05Z')], '2026-11-30T21:00:00Z');
  assert.deepEqual([missed.status, /did not fetch \(run 5\) within 10 min of 2026-11-28T19:47/.test(missed.evidence)], [FAIL, true]);
  // deployed after the day's slot: the first day is tomorrow
  assert.equal(checkScotusDispatch([], { since: '2026-11-28T20:00:00Z', slot, now: Date.parse('2026-11-29T12:00:00Z') }).evidence, '0 of 3 days');
}

// --- SCOTUS: at most one fetch per SCOTUS day (19:47 UTC to 19:47 UTC), and a late run seen skipping
{
  const slot = { hour: 19, minute: 47 };
  const check = (runs) => checkScotusOneFetchPerDay(runs, { slot });
  const netlify = { id: 1, event: 'workflow_dispatch', createdAt: '2026-11-28T19:47:09Z', fetched: true, verdict: null };
  const lateSkip = { id: 2, event: 'schedule', createdAt: '2026-11-29T02:40:23Z', fetched: false, verdict: 'skipped' };
  const lateRan = { id: 3, event: 'schedule', createdAt: '2026-11-29T02:40:23Z', fetched: true, verdict: 'ran' };
  assert.deepEqual(check([netlify, lateSkip]), { status: PASS, evidence: '1 day(s) without a repeated fetch; late runs skipped: 2026-11-29T02:40:23.000Z' });
  assert.match(check([netlify, lateRan]).evidence, /a late cron run repeated the fetch in the SCOTUS day from 2026-11-28T19:47:00.000Z: runs 1, 3/);
  assert.equal(check([netlify, lateRan]).status, FAIL);
  assert.equal(check([{ ...netlify, fetched: false }, lateRan]).status, WAIT, 'Netlify failed and the backup fetched: right, but no skip seen yet');
  assert.equal(check([netlify, { ...lateRan, createdAt: '2026-11-29T19:47:30Z' }]).status, WAIT, 'the next day: one fetch each, no skip seen yet');
  assert.equal(check([netlify, { ...lateSkip, verdict: 'off' }]).status, WAIT, 'a kill-switch skip proves nothing');
  // Codex round 3: attempt 1 fetched again, a re-run then skipped; each attempt is its own record, so the repeat stays visible
  const repeatThenRerun = attemptRecords(lateRan, [
    { attempt: 1, startedAt: '2026-11-29T02:40:23Z', status: 'completed', conclusion: 'success' },
    { attempt: 2, startedAt: '2026-11-29T03:10:00Z', status: 'completed', conclusion: 'success' },
  ]).map((a, i) => (i ? { ...a, fetched: false, verdict: 'skipped' } : a));
  const repeated = check([netlify, ...repeatThenRerun]);
  assert.deepEqual([repeated.status, /runs 1, 3$/.test(repeated.evidence)], [FAIL, true]);
  // Codex round 4: the day-28 cron skipped; re-run on the 29th (no dispatch that day), it fetched. It
  // counts in the 29th, where it is the only fetch: not a repeat
  const rerunNextDay = attemptRecords(lateSkip, [
    { attempt: 1, startedAt: '2026-11-29T02:40:23Z', status: 'completed', conclusion: 'success' },
    { attempt: 2, startedAt: '2026-11-29T21:00:00Z', status: 'completed', conclusion: 'success' },
  ]).map((a, i) => (i ? { ...a, fetched: true, verdict: 'ran' } : a));
  assert.equal(check([netlify, ...rerunNextDay]).status, PASS);
  assert.equal(check([netlify, { ...netlify, id: 4, createdAt: '2026-11-28T21:00:00Z' }, lateSkip]).status, PASS, 'a second manual dispatch is not a cron repeat');
  assert.equal(check([]).status, WAIT);
}

// --- judgeCard: the window a card is judged on
{
  const formatTime = (ms) => new Date(ms).toISOString();
  // Codex P2: the read cap cut the health runs short; days before the oldest run read are not "missed"
  const claims = (date) => [{ check: 'ingest_health', date, outcome: 'claimed' }];
  const health = {
    coveredFrom: Date.parse('2026-12-05T12:30:00Z'), ignored: 0,
    health: ['2026-12-05', '2026-12-06', '2026-12-07'].map((date, i) => ({ id: i, createdAt: `${date}T13:23:00Z`, claims: claims(date) })),
  };
  const daily = { card: 'AC 1', source: 'health', since: '2026-11-28T19:30:00Z',
    check: ({ runs, since, now }) => checkDailyClaims(runs.health.flatMap((r) => r.claims), { checks: ['ingest_health'], since, now }) };
  const cut = judgeCard(daily, health, { now: Date.parse('2026-12-08T13:00:00Z'), formatTime });
  assert.equal(cut.status, WAIT, 'a pass over part of the window is only a WAIT');
  assert.match(cut.evidence, /judged only from 2026-12-05T12:30:00.000Z: older runs were not read/);
  // ...but a violation it did see still FAILs
  health.health.push({ id: 9, createdAt: '2026-12-07T20:00:00Z', claims: claims('2026-12-07') });
  assert.equal(judgeCard(daily, health, { now: Date.parse('2026-12-08T13:00:00Z'), formatTime }).status, FAIL);

  assert.match(judgeCard(daily, { error: 'HTTP 401' }, { now: 0 }).evidence, /could not read health runs: HTTP 401/);
  assert.match(judgeCard(daily, { ...health, coveredFrom: Date.parse(daily.since), ignored: 2 }, { now: 0 }).evidence, /2 unsuccessful or unfinished run\(s\) left out/);
}

// --- daily claims: once per check per day, and no required day missed
{
  const c = (check, date, outcome) => ({ check, date, outcome });
  const opts = { checks: ['ingest_health', 'stories_review'], since: '2026-11-28T19:30:00Z' };
  const now = (iso) => ({ ...opts, now: Date.parse(iso) });
  const day29 = [c('ingest_health', '2026-11-29', 'claimed'), c('stories_review', '2026-11-29', 'claimed'), c('ingest_health', '2026-11-29', 'skipped')];
  assert.equal(checkDailyClaims([], now('2026-11-29T20:00:00Z')).status, WAIT, 'no full day since the deploy');
  assert.equal(checkDailyClaims(day29, now('2026-11-29T20:00:00Z')).status, WAIT, "the 29th's window is still open");
  assert.equal(checkDailyClaims(day29, now('2026-11-30T12:00:00Z')).status, PASS, 'the 28th started before the deploy and is not required');
  assert.match(checkDailyClaims(day29.slice(1), now('2026-11-30T13:00:00Z')).evidence, /ingest_health was never claimed for 2026-11-29/);
  assert.equal(checkDailyClaims([...day29.slice(1), c('ingest_health', '2026-11-29', 'forced')], now('2026-11-30T13:00:00Z')).status, PASS, 'a forced run counts as the day\'s check');
  const twice = checkDailyClaims([c('stories_review', '2026-11-29', 'claimed'), c('stories_review', '2026-11-29', 'claimed')], now('2026-11-29T20:00:00Z'));
  assert.deepEqual([twice.status, twice.evidence], [FAIL, 'stories_review 2026-11-29: 2 claimed, 0 skipped']);
  assert.equal(checkDailyClaims([c('stories_review', '2026-11-29', 'unclaimed')], now('2026-11-29T20:00:00Z')).status, FAIL, 'ran without a claim');
  // Codex round 4: attempt 1 claimed the day, its re-run logged skipped; both attempts' logs count
  const attempts = attemptRecords({ id: 8, event: 'schedule' }, [
    { attempt: 1, startedAt: '2026-11-29T13:00:00Z', status: 'completed', conclusion: 'success' },
    { attempt: 2, startedAt: '2026-11-29T14:00:00Z', status: 'completed', conclusion: 'success' },
  ]).map((a, i) => ({ ...a, claims: [c('ingest_health', '2026-11-29', i ? 'skipped' : 'claimed'), c('stories_review', '2026-11-29', i ? 'skipped' : 'claimed')] }));
  assert.equal(checkDailyClaims(attempts.flatMap((a) => a.claims), now('2026-11-30T13:00:00Z')).status, PASS);
}

// --- attempts: each one is its own record at its own start time
assert.deepEqual(attemptRecords({ id: 7, event: 'schedule', attempt: 2, createdAt: '2026-11-28T00:00:00Z' }, [
  { attempt: 1, startedAt: '2026-11-28T00:00:00Z', status: 'completed', conclusion: 'failure', jobs: [] },
  { attempt: 2, startedAt: '2026-11-29T09:00:00Z', status: 'completed', conclusion: 'success', jobs: [] },
]).map((a) => [runLabel(a), a.createdAt, a.conclusion]), [
  ['7', '2026-11-28T00:00:00Z', 'failure'],
  ['7 (attempt 2)', '2026-11-29T09:00:00Z', 'success'],
]);

console.log('verify-prod: all tests passed');
