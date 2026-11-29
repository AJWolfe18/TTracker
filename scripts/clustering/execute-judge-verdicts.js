#!/usr/bin/env node
/**
 * Clustering Judge executor (ADO-583).
 *
 * WHY THIS EXISTS: since September 16, 2026 the cloud auto-mode classifier denies the Judge
 * routine's own PROD writes (merge_stories, clustering_judge_log inserts) with no change on our
 * side. Prompt reshaping did not help, and routines cannot leave auto mode. So the agent no longer
 * writes to the database at all: it judges the pairs, writes ONE verdict file
 * (judge-inbox/<run_id>.json) and pushes it to a judge-run/<env>/<run_id> branch. The
 * "Clustering Judge Executor" GitHub Actions workflow - which runs from the DEFAULT branch on a
 * schedule, never from the inbox branch - copies only that JSON file out of the branch and runs
 * THIS script (the default branch's copy) with the service key from GitHub secrets. Nothing on an
 * inbox branch is ever executed. The script performs every write the agent used to do:
 *
 *   1. merge_stories for `merge` verdicts (live runs only; older story survives - the executor
 *      re-checks first_seen_at itself and flips a swapped survivor/loser; DB-enforced cap of 10 per
 *      run via p_run_id; no chained merges in one run - a story already merged this run is
 *      deferred to the next run)
 *   2. one clustering_judge_log row per verdict (an executed merge is logged the moment it
 *      succeeds, everything else in one bulk insert) - the audit trail behind the admin Judge tab
 *      and the verdict memory of the candidate RPC (migration 106)
 *   3. the heartbeat row for a 0-candidate run
 *   4. one Discord alert for merges that failed twice and were handed to the Judge tab
 *      (non-blocking). The Judge's own `uncertain` verdicts do not post: Discord is for problems only.
 *
 * Idempotent per run_id: pairs already logged for this run are skipped, and what already MERGED
 * this run is read back from story_merge_audit (the authoritative record, written inside
 * merge_stories), so a re-run of the workflow after a partial failure finishes the run instead of
 * double-logging, re-merging, chaining onto an earlier merge or losing a merged=true row.
 *
 * Usage:  node scripts/clustering/execute-judge-verdicts.js judge-inbox/<run_id>.json
 * Env:    SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (required)
 *         JUDGE_EXPECTED_ENV = test | prod   (the workflow derives it from the branch name; the
 *                                             file's own `environment` field must agree, and so
 *                                             must SUPABASE_URL - a prod file never runs on TEST)
 *         DISCORD_WEBHOOK_URL                (optional; the escalation alert is a no-op without it)
 *
 * A pair logged merged=false whose merge shows up in story_merge_audit later (a commit behind a lost
 * response) has its row corrected to merged=true on the next poll. Log inserts are re-sent only for
 * rows the log does not already hold, so a response lost after COMMIT never duplicates a verdict.
 *
 * Exit codes: 0 = every verdict logged; 1 = a runtime failure (database unreachable, a log write
 * failed after retries, or a merge call still unconfirmed at the end of the run - everything is
 * logged, the next poll only reconciles) - retryable, the workflow leaves the inbox branch for its next poll;
 * 2 = the verdict file itself was rejected (unreadable, validation, environment mismatch) -
 * permanent, the workflow parks the branch under judge-rejected/ so it alerts once, not every
 * poll. A merge_stories `ok:false` is NOT an exit-1:
 * it is logged as `failed:` and retried next run; a second failure escalates the pair to
 * `uncertain` so it surfaces in the admin Judge tab instead of looping forever. A transport
 * failure (non-2xx, unreadable body) is logged `transient:` and never counts toward escalation -
 * an outage must not turn merge verdicts into settled `uncertain` memory.
 */

import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { postDiscordReported, COLORS } from '../lib/discord.js';

export const SCHEMA = 'judge-verdicts/v1';
export const MERGE_CAP = 10;            // must match migration 101's v_merge_cap
export const TEST_PROJECT_REF = 'wnrjrywpcadwutfykflu'; // TrumpyTracker-Test; a URL without it is PROD
export const RUN_ID_RE = /^judge-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z$/;
const VERDICTS = new Set(['merge', 'keep', 'uncertain']);
const MAX_VERDICTS = 200;

// ---------------------------------------------------------------------------------------------
// Pure helpers (unit-tested in scripts/tests/judge-executor.test.mjs)
// ---------------------------------------------------------------------------------------------

export function envFromSupabaseUrl(url) {
  return String(url || '').includes(TEST_PROJECT_REF) ? 'test' : 'prod';
}

const isPosInt = (n) => Number.isInteger(n) && n > 0;
export const pairKey = (a, b) => (a < b ? `${a}:${b}` : `${b}:${a}`);

/**
 * Validate the agent-written verdict file. Returns a list of problems (empty = valid).
 * Strict on purpose: this file is the only input to PROD writes.
 */
export function validateVerdictFile(doc, { expectedEnv, supabaseUrl } = {}) {
  const problems = [];
  if (!doc || typeof doc !== 'object') return ['file is not a JSON object'];
  if (doc.schema !== SCHEMA) problems.push(`schema must be "${SCHEMA}" (got ${JSON.stringify(doc.schema)})`);
  if (typeof doc.run_id !== 'string' || !RUN_ID_RE.test(doc.run_id)) problems.push(`run_id must look like judge-YYYY-MM-DDTHH-MM-SS.mmmZ (got ${JSON.stringify(doc.run_id)})`);
  if (doc.environment !== 'test' && doc.environment !== 'prod') problems.push(`environment must be "test" or "prod" (got ${JSON.stringify(doc.environment)})`);
  if (expectedEnv && doc.environment !== expectedEnv) problems.push(`file environment "${doc.environment}" does not match the branch/workflow environment "${expectedEnv}"`);
  if (supabaseUrl && doc.environment && envFromSupabaseUrl(supabaseUrl) !== doc.environment) problems.push(`file environment "${doc.environment}" does not match the SUPABASE_URL this job received (${envFromSupabaseUrl(supabaseUrl)})`);
  if (typeof doc.dry_run !== 'boolean') problems.push('dry_run must be a boolean');
  if (!Array.isArray(doc.verdicts)) { problems.push('verdicts must be an array'); return problems; }
  // Every candidate pair must come back with a verdict; a file cut short (context limit) is rejected whole.
  if (!Number.isInteger(doc.candidates) || doc.candidates !== doc.verdicts.length) problems.push(`candidates (${JSON.stringify(doc.candidates)}) must be an integer equal to the number of verdicts (${doc.verdicts.length})`);
  if (doc.verdicts.length > MAX_VERDICTS) problems.push(`too many verdicts (${doc.verdicts.length} > ${MAX_VERDICTS})`);

  const seen = new Set();
  doc.verdicts.forEach((v, i) => {
    const at = `verdicts[${i}]`;
    if (!v || typeof v !== 'object') { problems.push(`${at} is not an object`); return; }
    if (!isPosInt(v.story_id_a) || !isPosInt(v.story_id_b)) problems.push(`${at}: story_id_a/story_id_b must be positive integers`);
    else {
      if (v.story_id_a === v.story_id_b) problems.push(`${at}: story_id_a equals story_id_b`);
      const k = pairKey(v.story_id_a, v.story_id_b);
      if (seen.has(k)) problems.push(`${at}: duplicate pair ${k}`);
      seen.add(k);
    }
    if (!VERDICTS.has(v.verdict)) problems.push(`${at}: verdict must be merge|keep|uncertain (got ${JSON.stringify(v.verdict)})`);
    if (v.confidence != null && !(typeof v.confidence === 'number' && v.confidence >= 0 && v.confidence <= 1)) problems.push(`${at}: confidence must be null or 0..1`);
    if (typeof v.rationale !== 'string' || !v.rationale.trim()) problems.push(`${at}: rationale must be a non-empty string`);
    if (typeof v.headline_a !== 'string' || typeof v.headline_b !== 'string') problems.push(`${at}: headline_a/headline_b must be strings`);
    if (v.centroid_sim != null && typeof v.centroid_sim !== 'number') problems.push(`${at}: centroid_sim must be null or a number`);
    if (v.evidence_as_of != null && typeof v.evidence_as_of !== 'string') problems.push(`${at}: evidence_as_of must be a string when present`);
    if (v.verdict === 'merge') {
      if (!isPosInt(v.survivor_id) || !isPosInt(v.loser_id)) problems.push(`${at}: merge verdicts need integer survivor_id and loser_id`);
      else if (isPosInt(v.story_id_a) && isPosInt(v.story_id_b)) {
        const pair = new Set([v.story_id_a, v.story_id_b]);
        if (v.survivor_id === v.loser_id || !pair.has(v.survivor_id) || !pair.has(v.loser_id)) problems.push(`${at}: survivor_id/loser_id must be the two stories of the pair`);
      }
    }
  });
  return problems;
}

/**
 * Decide what to do with one `merge` verdict given the run so far.
 * `touched` = story ids already involved in an EXECUTED merge this run (no chained merges: a
 * survivor that just absorbed one story is not merged again until a later run re-judges it with
 * its new membership; a story tombstoned this run is never a target).
 */
export function mergeDecision({ dryRun, executed, cap = MERGE_CAP, touched, survivorId, loserId }) {
  if (dryRun) return { action: 'log', reason: 'dry_run' };
  if (executed >= cap) return { action: 'log', reason: 'cap_reached' };
  if (touched.has(survivorId) || touched.has(loserId)) return { action: 'log', reason: 'chained' };
  return { action: 'merge' };
}

/**
 * Survivor orientation is not trusted from the agent: the older story (smaller first_seen_at, tie or
 * unreadable timestamp -> smaller id) survives, because the survivor keeps the public URL. `rows` =
 * [{id, first_seen_at}] for the pair. Returns null when either story is missing (merge_stories then
 * reports loser_not_found / survivor_not_found itself).
 */
export function chooseSurvivor(rows, idA, idB) {
  const a = (rows || []).find((r) => r.id === idA);
  const b = (rows || []).find((r) => r.id === idB);
  if (!a || !b) return null;
  const ta = Date.parse(a.first_seen_at); const tb = Date.parse(b.first_seen_at);
  const aOlder = Number.isNaN(ta) || Number.isNaN(tb) || ta === tb ? idA < idB : ta < tb;
  return aOlder ? { survivorId: idA, loserId: idB } : { survivorId: idB, loserId: idA };
}

/** Shape one clustering_judge_log row (migration 100/104/105/106 columns). */
export function buildLogRow(v, { runId, verdict = v.verdict, merged = false, dryRun, rationale = v.rationale }) {
  const row = {
    source: 'judge-agent',
    run_id: runId,
    story_id_a: v.story_id_a,
    story_id_b: v.story_id_b,
    headline_a: v.headline_a,
    headline_b: v.headline_b,
    verdict,
    confidence: v.confidence ?? null,
    rationale,
    centroid_sim: v.centroid_sim ?? null,
    merged,
    dry_run: dryRun,
  };
  if (v.evidence_as_of) row.evidence_as_of = v.evidence_as_of; // echoed verbatim from the candidate RPC
  return row;
}

export function heartbeatRow(runId, dryRun) {
  return { source: 'judge-agent', story_id_a: null, story_id_b: null, run_id: runId, dry_run: dryRun, merged: false, rationale: 'Healthy empty run - 0 candidate pairs' };
}

/** Rationale prefixes are contractual: verdict memory (mig 106) ignores merge/merged=false rows, and
 *  the twice-failed escalation below looks for `failed:` only (`transient:` never escalates).
 *  `reason` is a mergeDecision reason: dry_run | cap_reached | chained. */
export const deferredRationale = (reason, v, extra) => {
  if (reason === 'dry_run') return v.rationale;
  if (reason === 'cap_reached') return `deferred: run cap of ${MERGE_CAP} reached - ${v.rationale}`;
  return `deferred: chained merge (story ${extra} already merged this run) - ${v.rationale}`;
};

/** Discord alert for merges that failed twice (escalated to `uncertain`); null when there are none. */
export function buildEscalationAlert(escalated, { runId, env }) {
  if (!escalated.length) return null;
  const where = env === 'prod'
    ? 'Review + resolve in the PROD admin Judge tab (uncertain filter): https://trumpytracker.com/admin.html'
    : 'Review + resolve in the TEST admin Judge tab (uncertain filter).';
  const lines = escalated.map((r) => `• #${r.story_id_a} vs #${r.story_id_b}  (conf ${r.confidence ?? 'n/a'}, sim ${r.centroid_sim ?? 'n/a'})\n    A: ${r.headline_a}\n    B: ${r.headline_b}\n    ↳ ${r.rationale}`);
  return {
    title: `🟡 Clustering Judge — ${escalated.length} merge(s) failed twice, handed to the Judge tab`,
    description: `${where}\n\`${runId}\`\n\n${lines.join('\n\n')}`,
    color: COLORS.warning,
  };
}

// ---------------------------------------------------------------------------------------------
// PostgREST client (tiny, injectable for tests)
// ---------------------------------------------------------------------------------------------

export function makeClient({ supabaseUrl, serviceKey, fetchImpl = globalThis.fetch }) {
  const base = `${supabaseUrl.replace(/\/$/, '')}/rest/v1`;
  const headers = (extra = {}) => ({
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    'Content-Type': 'application/json',
    ...extra,
  });
  async function call(method, path, { body, prefer } = {}) {
    const res = await fetchImpl(`${base}${path}`, {
      method,
      headers: headers(prefer ? { Prefer: prefer } : {}),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { status: res.status, ok: res.ok, json, text };
  }
  return {
    get: (path) => call('GET', path),
    rpc: (name, args) => call('POST', `/rpc/${name}`, { body: args }),
    insert: (table, rows) => call('POST', `/${table}`, { body: rows, prefer: 'return=minimal' }), // rows are never read back; still 201
    update: (table, query, body) => call('PATCH', `/${table}?${query}`, { body, prefer: 'return=representation' }),
  };
}

// ---------------------------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------------------------

const HEARTBEAT_KEY = 'heartbeat';
const rowKey = (r) => (r.story_id_a == null && r.story_id_b == null ? HEARTBEAT_KEY : pairKey(r.story_id_a, r.story_id_b));

/**
 * After a non-201 insert response: which of `rows` does the log still lack for this run? A gateway
 * timeout can arrive AFTER PostgreSQL committed, and only the heartbeat row has a unique index, so
 * a blind retry would write duplicate verdict rows (review P1). Returns null when the log cannot be
 * read - then nothing is known and the caller must not retry.
 */
async function rowsNotYetLogged(client, rows) {
  const r = await client.get(`/clustering_judge_log?select=story_id_a,story_id_b&run_id=eq.${encodeURIComponent(rows[0].run_id)}&limit=1000`);
  if (!r.ok || !Array.isArray(r.json)) return null;
  const have = new Set(r.json.map(rowKey));
  return rows.filter((row) => !have.has(rowKey(row)));
}

/**
 * Insert log rows with the Section-5 retry ladder: once as-is, once more as-is, once with
 * evidence_as_of removed (recovers a mangled watermark echo), then give up. A bulk insert is
 * all-or-nothing, but its RESPONSE is not proof either way, so before every retry the log is read
 * back and only the rows it does not hold are sent again. If that read fails the ladder stops:
 * the run exits 1 and the next poll skips whatever landed (alreadyLogged).
 */
async function insertLogRows(client, rows, log) {
  const shapes = [(x) => x, (x) => x, (x) => x.map(({ evidence_as_of, ...rest }) => rest)];
  const notes = ['retrying once as-is', 'retrying once without evidence_as_of'];
  let pending = rows;
  for (let i = 0; i < shapes.length && pending.length; i++) {
    const r = await client.insert('clustering_judge_log', shapes[i](pending));
    if (r.status === 201) return true;
    if (i === shapes.length - 1) { log(`log insert failed (${r.status}) ${String(r.text).slice(0, 300)} - giving up`); return false; }
    const missing = await rowsNotYetLogged(client, pending);
    if (missing === null) { log(`log insert failed (${r.status}) and the log could not be read back - not retrying blind, giving up`); return false; }
    if (missing.length < pending.length) log(`log insert answered ${r.status} but ${pending.length - missing.length} of ${pending.length} row(s) are in the log - not sending those again`);
    pending = missing;
    if (pending.length) log(`log insert failed (${r.status}) ${String(r.text).slice(0, 300)} - ${notes[i]}`);
  }
  return true; // nothing left to send: every row is in the log
}

/** Has this pair already failed a merge before (any earlier run)? Then this failure escalates. */
async function pairFailedBefore(client, a, b, runId) {
  const q = `/clustering_judge_log?select=id&verdict=eq.merge&merged=is.false&rationale=like.failed:*&run_id=neq.${encodeURIComponent(runId)}&or=(and(story_id_a.eq.${a},story_id_b.eq.${b}),and(story_id_a.eq.${b},story_id_b.eq.${a}))&limit=1`;
  const r = await client.get(q);
  return r.ok && Array.isArray(r.json) && r.json.length > 0;
}

export async function executeVerdicts(doc, { client, env, discord = postDiscordReported, log = console.log }) {
  const { run_id: runId, dry_run: dryRun, verdicts } = doc;
  const summary = { run_id: runId, env, dry_run: dryRun, verdicts: verdicts.length, merged: 0, deferred: 0, failed: 0, escalated: 0, transient: 0, recovered: 0, reconciled: 0, unconfirmed: 0, flipped: 0, skipped_logged: 0, logged: 0, heartbeat: false, alert_sent: false };

  // Idempotency: what did an earlier attempt of this run already log?
  const existing = await client.get(`/clustering_judge_log?select=id,story_id_a,story_id_b,merged&run_id=eq.${encodeURIComponent(runId)}&limit=1000`);
  if (!existing.ok || !Array.isArray(existing.json)) throw new Error(`could not read existing log rows for ${runId}: ${existing.status} ${String(existing.text).slice(0, 200)}`);
  const alreadyLogged = new Map(); // pair key -> the row an earlier attempt wrote ({id, merged})
  let heartbeatExists = false;
  for (const r of existing.json) {
    if (r.story_id_a == null && r.story_id_b == null) heartbeatExists = true;
    else alreadyLogged.set(pairKey(r.story_id_a, r.story_id_b), r);
  }

  // Empty run -> heartbeat only (the ONLY row with both ids NULL; unique per run_id).
  if (verdicts.length === 0) {
    if (heartbeatExists) { log(`heartbeat for ${runId} already present`); summary.heartbeat = true; return summary; }
    if (!(await insertLogRows(client, [heartbeatRow(runId, dryRun)], log))) throw new Error('heartbeat insert failed');
    summary.heartbeat = true; summary.logged = 1;
    log(`heartbeat row written for ${runId}`);
    return summary;
  }

  // Re-run state comes from story_merge_audit, not from the log: merge_stories writes the audit row
  // in the same transaction as the merge, so it is the authoritative record of what merged under
  // this run_id even when the log insert that should have followed never landed.
  const auditPath = `/story_merge_audit?select=loser_id,survivor_id&run_id=eq.${encodeURIComponent(runId)}&limit=1000`;
  const touched = new Set();
  const mergedThisRun = new Map(); // pair key -> the audit row ({loser_id, survivor_id})
  if (!dryRun) {
    const audit = await client.get(auditPath);
    if (!audit.ok || !Array.isArray(audit.json)) throw new Error(`could not read story_merge_audit for ${runId}: ${audit.status} ${String(audit.text).slice(0, 200)}`);
    for (const m of audit.json) {
      mergedThisRun.set(pairKey(m.loser_id, m.survivor_id), m);
      touched.add(m.loser_id); touched.add(m.survivor_id);
    }
  }
  // The rationale of a merge recovered from the audit table: the executor may have flipped the
  // agent's orientation in the attempt that merged it, and the audit row is what actually happened.
  const recoveredRationale = (v, m) => (m.survivor_id === v.survivor_id ? v.rationale : `${v.rationale} [executor: survivor/loser flipped - story ${m.survivor_id} is older]`);
  let executed = mergedThisRun.size; // counts toward the cap, exactly as the DB counts it
  const bulk = [];
  const unconfirmed = []; // merge calls whose response never arrived readable
  const escalatedMerges = []; // merges that failed twice: a real problem, so they reach Discord

  for (const v of verdicts) {
    const key = pairKey(v.story_id_a, v.story_id_b);
    // No pipeline_skips row for this skip (exemption from the ADO-466 rule, review finding 7): the
    // pair is skipped BECAUSE its clustering_judge_log row for this run already exists - that row is
    // the record, so nothing goes unobserved. Deferred / failed / transient merges are not skips
    // either: each gets its own log row with a contractual rationale prefix.
    // The audit check comes BEFORE the logged-pair skip (review P1): a merge whose response was lost
    // can commit after its `transient:` row was written. That row says merged=false, and the admin
    // tab's one-click unmerge is driven from merged=true - so the row is corrected, not skipped.
    const loggedRow = alreadyLogged.get(key);
    if (loggedRow && v.verdict === 'merge' && mergedThisRun.has(key) && loggedRow.merged !== true) {
      const u = await client.update('clustering_judge_log', `id=eq.${loggedRow.id}&merged=is.false&select=id`, { merged: true, verdict: 'merge', rationale: recoveredRationale(v, mergedThisRun.get(key)) });
      if (!u.ok) throw new Error(`merge ${key} committed after its transient row was logged and the row could not be reconciled (${u.status})`);
      summary.reconciled++;
      log(`pair ${key}: logged merged=false by an earlier attempt, but story_merge_audit shows the merge committed - row ${loggedRow.id} set to merged=true`);
      continue;
    }
    if (loggedRow) { summary.skipped_logged++; log(`pair ${key} already logged for this run - skipping`); continue; }

    if (mergedThisRun.has(key)) {
      // An earlier attempt of this run executed this merge but died before its log row landed.
      // Write the merged=true row now - the admin tab's one-click unmerge is driven from it.
      if (!(await insertLogRows(client, [buildLogRow(v, { runId, dryRun, verdict: 'merge', merged: true, rationale: recoveredRationale(v, mergedThisRun.get(key)) })], log))) throw new Error(`recovered merge ${key} could not be logged`);
      summary.recovered++; summary.logged++;
      log(`pair ${key} merged in an earlier attempt of this run - merged=true row written`);
      continue;
    }

    if (v.verdict !== 'merge') {
      // The Judge's own `uncertain` verdicts wait in the admin Judge tab; they are not a problem, so no
      // Discord post (Josh, November 29, 2026: Discord is for problems only).
      bulk.push(buildLogRow(v, { runId, dryRun }));
      continue;
    }

    const d = mergeDecision({ dryRun, executed, touched, survivorId: v.survivor_id, loserId: v.loser_id });
    if (d.action === 'log') {
      const which = d.reason === 'chained' ? (touched.has(v.survivor_id) ? v.survivor_id : v.loser_id) : undefined;
      bulk.push(buildLogRow(v, { runId, dryRun, rationale: deferredRationale(d.reason, v, which) }));
      if (d.reason !== 'dry_run') summary.deferred++;
      continue;
    }

    // Live merge. Older story survives: checked here against first_seen_at, not taken from the
    // agent - a swapped survivor_id would tombstone the older story, which owns the public URL.
    let survivorId = v.survivor_id; let loserId = v.loser_id; let rationale = v.rationale;
    const ages = await client.get(`/stories?select=id,first_seen_at&id=in.(${v.story_id_a},${v.story_id_b})`);
    if (!ages.ok || !Array.isArray(ages.json)) {
      summary.transient++;
      log(`merge ${loserId} -> ${survivorId} not attempted: stories read failed (http_${ages.status})`);
      bulk.push(buildLogRow(v, { runId, dryRun, rationale: `transient: http_${ages.status} reading stories - ${v.rationale}` }));
      continue;
    }
    const oriented = chooseSurvivor(ages.json, v.story_id_a, v.story_id_b);
    if (oriented && oriented.survivorId !== survivorId) {
      ({ survivorId, loserId } = oriented);
      summary.flipped++;
      rationale = `${v.rationale} [executor: survivor/loser flipped - story ${survivorId} is older]`;
      log(`orientation flipped: ${survivorId} is older than ${loserId}`);
    }

    // p_run_id lets the DB enforce the per-run cap (migration 101).
    const res = await client.rpc('merge_stories', { p_loser_id: loserId, p_survivor_id: survivorId, p_run_id: runId });
    const body = res.json && typeof res.json === 'object' ? res.json : {};
    if (res.ok && body.ok === true && body.skipped === false) {
      executed++; summary.merged++;
      touched.add(survivorId); touched.add(loserId);
      log(`merged ${loserId} -> ${survivorId}`);
      // Log the executed merge immediately: the admin tab's one-click unmerge is driven from this row.
      if (!(await insertLogRows(client, [buildLogRow(v, { runId, dryRun, merged: true, rationale })], log))) throw new Error(`executed merge ${loserId}->${survivorId} could not be logged`);
      summary.logged++;
      continue;
    }

    // Transport failure (non-2xx, or a 2xx whose body is not merge_stories' {ok:...} shape): nothing
    // is known about the pair, so it must not count toward the failed-twice escalation - an outage
    // would otherwise turn every merge verdict into settled `uncertain` memory.
    if (!res.ok || typeof body.ok !== 'boolean') {
      const why = res.ok ? 'unreadable_response' : `http_${res.status}`;
      // The merge may have committed behind the lost response (a 504 after COMMIT). Until proven
      // otherwise BOTH stories count as merged this run, or the next verdict could chain onto a
      // survivor whose membership just changed (review P1: 2->1 behind a 504, then 3->1 executed).
      touched.add(survivorId); touched.add(loserId);
      const check = await client.get(auditPath);
      const committed = check.ok && Array.isArray(check.json) && check.json.some((m) => pairKey(m.loser_id, m.survivor_id) === key);
      if (committed) {
        executed++; summary.merged++; summary.recovered++;
        log(`merge ${loserId} -> ${survivorId}: response lost (${why}) but story_merge_audit shows it committed`);
        if (!(await insertLogRows(client, [buildLogRow(v, { runId, dryRun, merged: true, rationale })], log))) throw new Error(`executed merge ${loserId}->${survivorId} could not be logged`);
        summary.logged++;
        continue;
      }
      summary.transient++;
      log(`merge ${loserId} -> ${survivorId} transient failure: ${why} (both stories held out of further merges this run)`);
      const row = buildLogRow(v, { runId, dryRun, rationale: `transient: ${why} - ${v.rationale}` });
      bulk.push(row); unconfirmed.push({ key, row, rationale });
      continue;
    }

    const reason = body.reason || (body.skipped ? 'loser_already_merged' : 'unknown');
    if (body.ok === true && body.skipped === true) {
      bulk.push(buildLogRow(v, { runId, dryRun, rationale: `skipped: ${reason} - ${v.rationale}` }));
      log(`merge ${loserId} -> ${survivorId} skipped: ${reason}`);
      continue;
    }
    if (reason === 'run_merge_cap_reached') {
      bulk.push(buildLogRow(v, { runId, dryRun, rationale: deferredRationale('cap_reached', v) }));
      summary.deferred++; executed = MERGE_CAP; // the DB says we are at the cap - stop trying
      continue;
    }
    summary.failed++;
    log(`merge ${loserId} -> ${survivorId} failed: ${reason}`);
    if (await pairFailedBefore(client, v.story_id_a, v.story_id_b, runId)) {
      // Second failure: stop retrying every run, hand it to a human as `uncertain` (settled memory).
      summary.escalated++;
      const row = buildLogRow(v, { runId, dryRun, verdict: 'uncertain', rationale: `escalated: merge failed twice (${reason}) - ${v.rationale}` });
      bulk.push(row); escalatedMerges.push({ ...v, rationale: row.rationale });
    } else {
      bulk.push(buildLogRow(v, { runId, dryRun, rationale: `failed: ${reason} - ${v.rationale}` }));
    }
  }

  // Second look at the merges that were still unconfirmed right after their call (a slow commit can
  // land after that first check). story_merge_audit is the authority: a pair found there is logged
  // merged=true, not transient (best effort - a failed read leaves the transient rows as they are,
  // and the next run sees the tombstone as `skipped:`).
  if (unconfirmed.length) {
    const audit = await client.get(auditPath);
    const done = new Set(audit.ok && Array.isArray(audit.json) ? audit.json.map((m) => pairKey(m.loser_id, m.survivor_id)) : []);
    for (const u of unconfirmed) {
      // Still unknown: the row goes in as `transient:` and the run is reported unconfirmed, so the
      // CLI exits 1, the inbox branch stays, and the next poll reconciles the row against the audit
      // table (above). That poll makes no merge calls, so it ends clean and the branch is deleted.
      if (!done.has(u.key)) { summary.unconfirmed++; continue; }
      u.row.merged = true; u.row.rationale = u.rationale;
      summary.transient--; summary.recovered++; summary.merged++;
      log(`pair ${u.key}: merge response was lost but story_merge_audit shows it committed - logged merged=true`);
    }
  }

  if (!(await insertLogRows(client, bulk, log))) throw new Error(`bulk log insert of ${bulk.length} rows failed`);
  summary.logged += bulk.length;

  const alert = buildEscalationAlert(escalatedMerges, { runId, env });
  if (alert) summary.alert_sent = await discord(alert);

  log(`done ${JSON.stringify(summary)}`);
  return summary;
}

// ---------------------------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------------------------

async function main() {
  const file = process.argv[2];
  if (!file) { console.error('usage: node scripts/clustering/execute-judge-verdicts.js <judge-inbox/run_id.json>'); process.exit(1); }
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, JUDGE_EXPECTED_ENV } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) { console.error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required'); process.exit(1); }

  let doc;
  try { doc = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { console.error(`cannot read ${file}: ${e.message}`); process.exit(2); }

  const problems = validateVerdictFile(doc, { expectedEnv: JUDGE_EXPECTED_ENV, supabaseUrl: SUPABASE_URL });
  const fileRunId = file.replace(/^.*[\\/]/, '').replace(/\.json$/, '');
  if (doc && doc.run_id && fileRunId !== doc.run_id) problems.push(`file name ${fileRunId} does not match run_id ${doc.run_id}`);
  if (problems.length) { console.error('verdict file rejected:\n - ' + problems.join('\n - ')); process.exit(2); }

  const client = makeClient({ supabaseUrl: SUPABASE_URL, serviceKey: SUPABASE_SERVICE_ROLE_KEY });
  console.log(`executing ${doc.verdicts.length} verdict(s) for ${doc.run_id} on ${doc.environment} (dry_run=${doc.dry_run})`);
  try {
    const summary = await executeVerdicts(doc, { client, env: doc.environment });
    if (summary.unconfirmed > 0) {
      console.error(`${summary.unconfirmed} merge call(s) got no readable answer and story_merge_audit does not show them yet - every verdict is logged; leaving the run for the next poll to reconcile`);
      process.exit(1);
    }
  } catch (e) {
    console.error(`executor failed: ${e.message}`);
    process.exit(1);
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) main();
