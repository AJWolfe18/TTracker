#!/usr/bin/env node
// ADO-651: `npm run verify:prod` prints PASS / FAIL / WAIT, with evidence, for the PROD acceptance
// criteria of cards that have shipped but are not closed yet. It replaces reading PROD run logs by
// hand after a deploy.
//
// Read-only: it only lists GitHub Actions runs of this repo and reads their logs and jobs with `gh`
// (needs `gh auth login`). No database access, no PROD keys.
//
// Each CARDS entry names the run source it reads and the time its code reached PROD (`since`); only
// runs after that are judged. Add entries when a card with PROD-only ACs ships; delete them when it
// closes. A new kind of check also needs its function in scripts/lib/prod-checks.js.
//
// Exit code: 1 if any check FAILs (or a source cannot be read), else 0. WAIT means "not enough PROD
// runs yet" and exits 0.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config as scotusTrigger } from '../../netlify/functions/scotus-trigger.mjs';
import { DAILY_CHECKS } from '../lib/daily-check-claim.js';
import { MAINTENANCE_STEPS } from '../rss/story-maintenance.js';
import {
  FAIL, WAIT, judgeCard, attemptRecords, parseRssRun, parseDailyClaims, scotusFetched, scotusGuardVerdict,
  checkZeroRowRefresh, checkPerRowRefresh, checkAnnTimeouts, checkStoryMaintenance,
  checkScotusDispatch, checkScotusOneFetchPerDay, checkDailyClaims,
} from '../lib/prod-checks.js';

// `check` gets the card's judged runs (after its deploy, inside what was read), `since` = the start of
// that window, and `now`.
const BATCH_1_DEPLOY = '2026-11-28T19:30:00Z'; // PR #204: ADO-642, 644, 645
const CARDS = [
  { card: 'ADO-642 AC 4', title: '0-row tracker refresh under 2 s, 6 PROD RSS runs', source: 'rss', since: BATCH_1_DEPLOY,
    check: ({ runs }) => checkZeroRowRefresh(runs.rss) },
  { card: 'ADO-642 AC 4', title: 'each changed row costs under 50 ms', source: 'rss', since: BATCH_1_DEPLOY,
    check: ({ runs }) => checkPerRowRefresh(runs.rss) },
  { card: 'ADO-642 AC 6', title: '0 ANN timeouts, 6 PROD RSS runs', source: 'rss', since: '2026-11-28T20:09:00Z', // migration 140
    check: ({ runs }) => checkAnnTimeouts(runs.rss) },
  { card: 'ADO-644 AC 4', title: 'SCOTUS dispatch within 10 min of the trigger time, 3 days in a row', source: 'scotus', since: BATCH_1_DEPLOY,
    check: ({ runs, since, now }) => checkScotusDispatch(runs.dispatches, { since, now, slot: scotusSlot(), formatTime: ct }) },
  { card: 'ADO-644 AC 2', title: "a late SCOTUS cron run never repeats the day's fetch", source: 'scotus', since: BATCH_1_DEPLOY,
    check: ({ runs }) => checkScotusOneFetchPerDay([...runs.dispatches, ...runs.schedules], { slot: scotusSlot(), formatTime: ct }) },
  { card: 'ADO-645 AC 1', title: 'each daily check claimed once per day', source: 'health', since: BATCH_1_DEPLOY,
    check: ({ runs, since, now }) => checkDailyClaims(runs.health.flatMap((r) => r.claims), { checks: Object.values(DAILY_CHECKS), since, now }) },
  { card: 'ADO-646', title: 'story maintenance runs without error', source: 'rss', since: '2026-11-29T03:07:00Z', // PR #211
    check: ({ runs }) => checkStoryMaintenance(runs.rss, { steps: MAINTENANCE_STEPS }) },
];

// ---------------------------------------------------------------------------------------------
// GitHub reads (gh uses this repo's origin remote; npm runs scripts from the repo root)
// ---------------------------------------------------------------------------------------------

function gh(args) {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

/**
 * Runs of a workflow on main created at or after `from`, newest first, any status or result.
 * `coveredFrom`: the time the list really covers back to (the oldest run read, when the cap cut it short).
 */
function listRuns(workflow, from, cap) {
  const json = gh(['run', 'list', '--workflow', workflow, '--branch', 'main', '--created', `>=${new Date(from).toISOString()}`,
    '--limit', String(cap), '--json', 'databaseId,createdAt,event,status,conclusion,attempt']);
  const runs = JSON.parse(json).map((r) => ({ id: r.databaseId, createdAt: r.createdAt, event: r.event,
    status: r.status, conclusion: r.conclusion, attempt: r.attempt || 1 }));
  const coveredFrom = runs.length >= cap ? Date.parse(runs.at(-1).createdAt) : from;
  return { runs, coveredFrom };
}

/**
 * Every attempt of these runs as its own record (attemptRecords), newest first. GitHub shows only a
 * run's latest attempt unless asked, so a re-run run reads each attempt; a run never re-run is its
 * list row (its createdAt is attempt 1's start), unless its jobs are needed.
 */
function attemptsOf(runs, { jobs = false } = {}) {
  const fields = `attempt,startedAt,status,conclusion${jobs ? ',jobs' : ''}`;
  const read = (run, n) => JSON.parse(gh(['run', 'view', String(run.id), '--attempt', String(n), '--json', fields]));
  return runs
    .flatMap((run) => (run.attempt === 1 && !jobs ? [run]
      : attemptRecords(run, Array.from({ length: run.attempt }, (_, i) => read(run, i + 1)))))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

const attemptLog = (a) => gh(['run', 'view', String(a.id), '--attempt', String(a.attempt), '--log']);
const succeeded = (r) => r.status === 'completed' && r.conclusion === 'success';

/** The successful attempts of these runs, each with what its log says, and how many were left out. */
function successfulAttempts(runs, parse) {
  const attempts = attemptsOf(runs);
  const ok = attempts.filter(succeeded);
  return { ignored: attempts.length - ok.length, judged: ok.map((a) => ({ ...a, ...parse(attemptLog(a)) })) };
}

/** Facts the checks must not copy by hand: read from the SCOTUS workflow itself. */
let workflowFacts;
function scotusWorkflow() {
  if (workflowFacts) return workflowFacts;
  const wf = readFileSync(fileURLToPath(new URL('../../.github/workflows/scotus-tracker.yml', import.meta.url)), 'utf8');
  const fetchStep = /FETCH_STEP: "([^"]+)"/.exec(wf)?.[1];
  const pipelineJob = /\n  scotus_pipeline:\r?\n    name: ([^\r\n]+)/.exec(wf)?.[1];
  const guardJob = /\n  backup_guard:\r?\n    name: ([^\r\n]+)/.exec(wf)?.[1];
  if (!fetchStep || !pipelineJob || !guardJob) throw new Error('scotus-tracker.yml changed shape: FETCH_STEP or a job name not found');
  workflowFacts = { fetchStep, pipelineJob, guardJob };
  return workflowFacts;
}

/** The Netlify trigger's daily slot, from its cron ("47 19 * * *"). */
function scotusSlot() {
  const [minute, hour] = scotusTrigger.schedule.split(' ').map(Number);
  return { hour, minute };
}

// Each source reads its runs from a time (capped) and keeps the attempts its checks may judge:
// successful RSS and health-check attempts; every SCOTUS dispatch attempt (a running one is "not
// yet", not a miss) and every finished scheduled SCOTUS attempt, each with whether it fetched.
const SOURCES = {
  rss: {
    read(from) {
      const { runs, coveredFrom } = listRuns('rss-tracker-prod.yml', from, 24);
      const { ignored, judged } = successfulAttempts(runs, parseRssRun);
      return { coveredFrom, ignored, rss: judged };
    },
  },
  scotus: {
    read(from) {
      const { fetchStep, pipelineJob, guardJob } = scotusWorkflow();
      const { runs, coveredFrom } = listRuns('scotus-tracker.yml', from, 40);
      const judged = attemptsOf(runs, { jobs: true }).map((a) => ({
        ...a,
        fetched: scotusFetched(a.jobs, fetchStep),
        verdict: a.event === 'schedule' ? scotusGuardVerdict(a.jobs, { pipelineJob, guardJob }) : null,
      }));
      return {
        coveredFrom,
        ignored: 0,
        dispatches: judged.filter((r) => r.event === 'workflow_dispatch'),
        schedules: judged.filter((r) => r.event === 'schedule' && r.status === 'completed'),
      };
    },
  },
  health: {
    read(from) {
      const { runs, coveredFrom } = listRuns('rss-health-check.yml', from, 60);
      const { ignored, judged } = successfulAttempts(runs, (log) => ({ claims: parseDailyClaims(log) }));
      return { coveredFrom, ignored, health: judged };
    },
  },
};

/** Reads each source some card uses, from its earliest card's deploy. */
function collect() {
  const data = { now: Date.now() };
  for (const [name, source] of Object.entries(SOURCES)) {
    const cards = CARDS.filter((c) => c.source === name);
    if (!cards.length) continue;
    try {
      data[name] = source.read(Math.min(...cards.map((c) => Date.parse(c.since))));
    } catch (err) {
      const missingGh = err.code === 'ENOENT' ? 'gh is not installed (install the GitHub CLI, then gh auth login)' : null;
      data[name] = { error: missingGh || err.stderr?.trim() || err.message };
    }
  }
  return data;
}

function ct(ms) {
  return new Date(ms).toLocaleString('en-US', {
    timeZone: 'America/Chicago', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit',
  }) + ' CT';
}

function main() {
  console.log(`verify:prod (read-only: GitHub run logs), ${ct(Date.now())}\n`);
  if (!CARDS.length) {
    console.log('No cards registered in CARDS: nothing to check.');
    return;
  }
  const data = collect();
  let failed = 0;
  for (const card of CARDS) {
    const { status, evidence } = judgeCard(card, data[card.source], { now: data.now, formatTime: ct });
    if (status === FAIL) failed += 1;
    console.log(`${status.padEnd(4)}  ${card.card.padEnd(12)}  ${card.title}\n      ${evidence}`);
  }
  console.log(failed ? `\n${failed} check(s) FAILED` : `\nNo failures (${WAIT} = not enough PROD runs yet)`);
  process.exitCode = failed ? 1 : 0;
}

main();
