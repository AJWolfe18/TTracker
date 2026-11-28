// ADO-646: unit tests for scripts/rss/story-maintenance.js (no database).
// The batched loop, the time budget, the order and time split of the two jobs, and the
// pipeline_skips rows for a failed or unfinished step. Also the RSS run's article
// embedding query: it skips retired embeddings, and falls back while migration 143 is missing.
// Run: node scripts/tests/story-maintenance.test.mjs
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://test.local';
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-key';
process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || 'test-key';

import assert from 'node:assert/strict';
import { runStoryMaintenance } from '../rss/story-maintenance.js';
import { drainBatches, HEADROOM_MS } from '../lib/batched-rpc.js';
import { PIPELINES, REASONS } from '../lib/skip-reasons.js';
import { RSSTracker } from '../rss-tracker-supabase.js';

const out = (s) => process.stdout.write(`${s}\n`);
const SUNDAY = Date.parse('2026-11-29T12:00:00Z');

/** rpc(fn) answers from responders[fn] (a list consumed in order, the last one repeats). */
function fakeSupabase(responders) {
  const calls = [];
  const skips = [];
  return {
    calls, skips,
    async rpc(fn, args) {
      calls.push({ fn, args });
      const list = responders[fn] ?? [{ error: { code: 'PGRST202', message: `no ${fn}` } }];
      const next = list.length > 1 ? list.shift() : list[0];
      return typeof next === 'function' ? next() : next;
    },
    from(table) {
      return { insert: async (row) => { skips.push({ table, ...row }); return { error: null }; } };
    },
  };
}
const batch = (n, more) => ({ data: [{ rows_changed: n, took_ms: 10, more_pending: more }], error: null });

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed += 1; out(`  ok  ${name}`); }
  catch (e) { out(`  FAIL ${name}`); throw e; }
};

await test('drainBatches repeats while more_pending and sums the numeric columns', async () => {
  const sb = fakeSupabase({ f: [batch(500, true), batch(500, true), batch(42, false)] });
  const r = await drainBatches(sb, { fn: 'f', args: { p_max_rows: 500, p_max_ms: 3000 } }, { budgetMs: 60_000, now: () => 0 });
  assert.deepEqual(r, { calls: 3, rows_changed: 1042, took_ms: 30, pending: false });
  assert.deepEqual(sb.calls[0], { fn: 'f', args: { p_max_rows: 500, p_max_ms: 3000 } });
});

await test('drainBatches stops when the budget is spent and says pending', async () => {
  let t = 0;
  const sb = fakeSupabase({ f: [() => { t += 4000; return batch(10, true); }] });
  const r = await drainBatches(sb, { fn: 'f', args: {} }, { budgetMs: 10_000, now: () => t });
  assert.equal(r.calls, 2, '4 s per call: after 8 s only the 2 s headroom is left, so no third call');
  assert.equal(r.pending, true);
});

await test('drainBatches throws the RPC error with what earlier calls applied', async () => {
  const sb = fakeSupabase({ f: [batch(5, true), { data: null, error: { code: '57014', message: 'statement timeout' } }] });
  await assert.rejects(drainBatches(sb, { fn: 'f', args: {} }, { budgetMs: 60_000 }),
    (e) => e.code === '57014' && /statement timeout/.test(e.message) && e.applied.rows_changed === 5 && e.applied.calls === 1);
});

await test('drainBatches keeps to its budget: each call gets only the time left, minus the headroom', async () => {
  let t = 0;
  // Each call runs its full p_max_ms and then overruns by 500 ms (the row in progress).
  const sb = fakeSupabase({ f: [() => { t += sb.calls.at(-1).args.p_max_ms + 500; return batch(1, true); }] });
  const r = await drainBatches(sb, { fn: 'f', args: { p_max_ms: 3000 } }, { budgetMs: 60_000, now: () => t });
  assert.equal(r.pending, true);
  assert.ok(t <= 60_000, `used ${t} ms of a 60,000 ms budget`);
  const given = sb.calls.map((c) => c.args.p_max_ms);
  assert.ok(given.every((ms) => ms >= 1 && ms <= 3000));
  assert.ok(given.at(-1) < 3000, 'the last call was cut to fit');
  assert.ok(60_000 - t < 2000 + 3500, 'and the budget was used up to about the headroom');
});

await test('drainBatches with less than the headroom left does not call at all', async () => {
  const sb = fakeSupabase({ f: [batch(1, false)] });
  const r = await drainBatches(sb, { fn: 'f', args: { p_max_ms: 3000 } }, { budgetMs: HEADROOM_MS, now: () => 0 });
  assert.deepEqual(r, { calls: 0, pending: true });
  assert.equal(sb.calls.length, 0);
});
const NOT_DUE = { data: [{ stories_cleared: 0, embeddings_cleared: 0, articles_stamped: 0, stories_skipped: 0, took_ms: 1, more_pending: false }], error: null };

await test('every run: the retirement first (it returns at once when no pass is due), then aging with the time left', async () => {
  let t = SUNDAY;
  const sb = fakeSupabase({
    retire_old_article_embeddings: [NOT_DUE],
    age_story_lifecycle_states: [() => { t += 4000; return batch(1, true); }],
  });
  const r = await runStoryMaintenance(sb, { endBy: SUNDAY + 60_000, now: () => t });
  assert.equal(sb.calls[0].fn, 'retire_old_article_embeddings');
  assert.deepEqual(sb.calls[0].args, { p_max_stories: 5000, p_max_ms: 3000 });
  assert.deepEqual(sb.calls[1].args, { p_max_rows: 2000, p_max_ms: 3000 });
  assert.equal(r.retire.pending, false);
  assert.equal(r.aging.calls, 15, 'aging got the whole minute: 4 s calls stop after the fifteenth');
  assert.deepEqual(sb.skips.map((s) => [s.reason, s.entity_id]), [[REASONS.MAINTENANCE_BEHIND, 'aging']]);
});

await test('a retirement pass sums its batches; the story it had to leave is recorded', async () => {
  const sb = fakeSupabase({
    retire_old_article_embeddings: [
      { data: [{ stories_cleared: 200, embeddings_cleared: 310, articles_stamped: 312, stories_skipped: 1, took_ms: 900, more_pending: true }], error: null },
      { data: [{ stories_cleared: 35, embeddings_cleared: 40, articles_stamped: 40, stories_skipped: 0, took_ms: 100, more_pending: false }], error: null },
    ],
    age_story_lifecycle_states: [batch(0, false)],
  });
  const r = await runStoryMaintenance(sb, { endBy: SUNDAY + 60_000, now: () => SUNDAY });
  assert.deepEqual(sb.calls.map((c) => c.fn), ['retire_old_article_embeddings', 'retire_old_article_embeddings', 'age_story_lifecycle_states']);
  assert.deepEqual(sb.calls[1].args, sb.calls[0].args, 'the function keeps its own place: same arguments every call');
  assert.deepEqual([r.retire.stories_cleared, r.retire.embeddings_cleared, r.retire.articles_stamped, r.retire.stories_skipped], [235, 350, 352, 1]);
  assert.equal(r.retire.pending, false);
  assert.deepEqual(sb.skips.map((s) => [s.reason, s.entity_id, s.metadata.stories_skipped]), [[REASONS.MAINTENANCE_ROWS_BUSY, 'retire_embeddings', 1]],
    'the story left for the next pass because a row was busy is recorded');
});

await test('busy (another call holds the pass) and skipped aging rows are recorded as maintenance_rows_busy', async () => {
  const sb = fakeSupabase({
    retire_old_article_embeddings: [{ data: [{ stories_cleared: 0, stories_skipped: 0, busy: true, took_ms: 1, more_pending: false }], error: null }],
    age_story_lifecycle_states: [{ data: [{ rows_changed: 4, rows_skipped: 2, took_ms: 5, more_pending: false }], error: null }],
  });
  const r = await runStoryMaintenance(sb, { endBy: SUNDAY + 60_000, now: () => SUNDAY });
  assert.equal(r.retire.busy, true, 'the boolean survives the drain');
  assert.deepEqual(sb.skips.map((s) => [s.reason, s.entity_id]), [
    [REASONS.MAINTENANCE_ROWS_BUSY, 'retire_embeddings'],
    [REASONS.MAINTENANCE_ROWS_BUSY, 'aging'],
  ]);
  assert.equal(sb.skips[1].metadata.rows_skipped, 2);
});
await test('a long retirement pass stops at half the time, so aging still runs', async () => {
  let t = SUNDAY;
  const sb = fakeSupabase({
    retire_old_article_embeddings: [() => { t += 6000; return { data: [{ stories_cleared: 9, more_pending: true }], error: null }; }],
    age_story_lifecycle_states: [batch(3, false)],
  });
  const r = await runStoryMaintenance(sb, { endBy: SUNDAY + 20_000, now: () => t });
  assert.deepEqual([r.retire.calls, r.retire.pending], [2, true], 'half of 20 s: two 6 s calls');
  assert.equal(r.aging.rows_changed, 3);
  const behind = sb.skips.filter((s) => s.reason === REASONS.MAINTENANCE_BEHIND);
  assert.equal(behind.length, 1);
  assert.equal(behind[0].pipeline, PIPELINES.STORY_MAINTENANCE);
  assert.equal(behind[0].entity_id, 'retire_embeddings');
  assert.equal(behind[0].metadata.stories_cleared, 18);
});

await test('a run already past its end time calls nothing and records maintenance_behind for each job', async () => {
  const sb = fakeSupabase({ age_story_lifecycle_states: [batch(1, false)], retire_old_article_embeddings: [NOT_DUE] });
  const r = await runStoryMaintenance(sb, { endBy: SUNDAY - 1, now: () => SUNDAY });
  assert.equal(sb.calls.length, 0);
  assert.deepEqual([r.retire.pending, r.aging.pending], [true, true]);
  assert.deepEqual(sb.skips.map((s) => [s.reason, s.entity_id]), [[REASONS.MAINTENANCE_BEHIND, 'retire_embeddings'], [REASONS.MAINTENANCE_BEHIND, 'aging']]);
});

await test('a missing function (migration not applied) records maintenance_failed and never throws', async () => {
  const sb = fakeSupabase({});
  const r = await runStoryMaintenance(sb, { endBy: SUNDAY + 60_000, now: () => SUNDAY });
  assert.match(r.aging.error, /age_story_lifecycle_states/);
  assert.match(r.retire.error, /retire_old_article_embeddings/);
  const failed = sb.skips.filter((s) => s.reason === REASONS.MAINTENANCE_FAILED);
  assert.deepEqual(failed.map((s) => [s.entity_id, s.metadata.code]), [['retire_embeddings', 'PGRST202'], ['aging', 'PGRST202']]);
});
// ---- The RSS run's embedding query and save ----

/** articles: select resolves to `rows` (or firstError on the first query); update resolves with `saved` as its count. */
function articlesMock({ rows = [], firstError = null, saved = 1 } = {}) {
  const queries = [];
  const inserts = [];
  return {
    queries, inserts,
    from(table) {
      if (table === 'pipeline_skips') return { insert: async (row) => { inserts.push(row); return { error: null }; } };
      const q = { kind: 'select', filters: [] };
      queries.push(q);
      const chain = {
        select() { return chain; },
        update() { q.kind = 'update'; return chain; },
        is(col, val) { q.filters.push(`${col}=${val}`); return chain; },
        eq(col, val) { q.filters.push(`${col}==${val}`); return chain; },
        order() { return chain; },
        limit() { return chain; },
        then(resolve, reject) {
          const first = queries.length === 1 && firstError;
          const result = q.kind === 'update' ? { error: null, count: saved }
            : first ? { data: null, error: firstError } : { data: rows, error: null };
          return Promise.resolve(result).then(resolve, reject);
        },
      };
      return chain;
    },
  };
}
const fakeOpenAI = { embeddings: { create: async () => ({ data: [{ embedding: [0.1, 0.2] }] }) } };
const ARTICLE = { id: 'art-1', title: 'T', content: 'C', excerpt: null };

await test('enrichArticles never selects or saves over a retired article', async () => {
  const tracker = new RSSTracker();
  tracker.supabase = articlesMock({ rows: [ARTICLE] });
  tracker.openai = fakeOpenAI;
  await tracker.enrichArticles();
  assert.deepEqual(tracker.supabase.queries.map((q) => [q.kind, q.filters]), [
    ['select', ['embedding_v1=null', 'embedding_retired_at=null']],
    ['update', ['id==art-1', 'embedding_retired_at=null']],
  ]);
  assert.equal(tracker.stats.embeddings_generated, 1);
});

await test('an article retired while its embedding was made is not saved, and the skip is recorded', async () => {
  const tracker = new RSSTracker();
  tracker.supabase = articlesMock({ rows: [ARTICLE], saved: 0 });
  tracker.openai = fakeOpenAI;
  await tracker.enrichArticles();
  assert.equal(tracker.stats.embeddings_generated, 0);
  assert.equal(tracker.supabase.inserts.length, 1);
  assert.equal(tracker.supabase.inserts[0].pipeline, PIPELINES.EMBEDDINGS);
  assert.equal(tracker.supabase.inserts[0].reason, REASONS.EMBEDDING_RETIRED);
  assert.equal(tracker.supabase.inserts[0].entity_id, 'art-1');
});

await test('while migration 143 is missing (42703) both the query and the save run without the filter', async () => {
  const tracker = new RSSTracker();
  tracker.supabase = articlesMock({ rows: [ARTICLE], firstError: { code: '42703', message: 'column articles.embedding_retired_at does not exist' } });
  tracker.openai = fakeOpenAI;
  await tracker.enrichArticles();
  assert.deepEqual(tracker.supabase.queries.map((q) => [q.kind, q.filters]), [
    ['select', ['embedding_v1=null', 'embedding_retired_at=null']],
    ['select', ['embedding_v1=null']],
    ['update', ['id==art-1']],
  ]);
  assert.equal(tracker.stats.embeddings_generated, 1);
});

out(`story-maintenance: ${passed} passed`);
