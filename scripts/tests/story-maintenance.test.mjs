// ADO-646: unit tests for scripts/rss/story-maintenance.js (no database).
// The batched loop, the time budget, the Sunday-only embedding retirement, and the
// pipeline_skips rows for a failed or unfinished step. Also the RSS run's article
// embedding query: it skips retired embeddings, and falls back while migration 143 is missing.
// Run: node scripts/tests/story-maintenance.test.mjs
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://test.local';
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-key';
process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || 'test-key';

import assert from 'node:assert/strict';
import { runStoryMaintenance, isRetireDay } from '../rss/story-maintenance.js';
import { drainBatches } from '../lib/batched-rpc.js';
import { PIPELINES, REASONS } from '../lib/skip-reasons.js';
import { RSSTracker } from '../rss-tracker-supabase.js';

const out = (s) => process.stdout.write(`${s}\n`);
const SATURDAY = Date.parse('2026-11-28T12:00:00Z');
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

await test('isRetireDay is Sunday in UTC only', () => {
  assert.equal(isRetireDay(new Date(SUNDAY)), true);
  assert.equal(isRetireDay(new Date(SATURDAY)), false);
  assert.equal(isRetireDay(new Date('2026-11-29T23:59:59Z')), true);
  assert.equal(isRetireDay(new Date('2026-11-30T00:00:00Z')), false);
});

await test('drainBatches repeats while more_pending and sums the numeric columns', async () => {
  const sb = fakeSupabase({ f: [batch(500, true), batch(500, true), batch(42, false)] });
  const r = await drainBatches(sb, { fn: 'f', args: { p_max_rows: 500 } }, { budgetMs: 60_000 });
  assert.deepEqual(r, { calls: 3, rows_changed: 1042, took_ms: 30, pending: false });
  assert.deepEqual(sb.calls[0], { fn: 'f', args: { p_max_rows: 500 } });
});

await test('drainBatches stops when the budget is spent and says pending', async () => {
  let t = 0;
  const sb = fakeSupabase({ f: [() => { t += 4000; return batch(10, true); }] });
  const r = await drainBatches(sb, { fn: 'f', args: {} }, { budgetMs: 10_000, now: () => t });
  assert.equal(r.calls, 3, '4 s per call: stops once 10 s are used');
  assert.equal(r.pending, true);
});

await test('drainBatches throws the RPC error with what earlier calls applied', async () => {
  const sb = fakeSupabase({ f: [batch(5, true), { data: null, error: { code: '57014', message: 'statement timeout' } }] });
  await assert.rejects(drainBatches(sb, { fn: 'f', args: {} }, { budgetMs: 60_000 }),
    (e) => e.code === '57014' && /statement timeout/.test(e.message) && e.applied.rows_changed === 5 && e.applied.calls === 1);
});

await test('Saturday: aging only, nothing recorded when it catches up', async () => {
  const sb = fakeSupabase({ age_story_lifecycle_states: [batch(3, false)] });
  const r = await runStoryMaintenance(sb, { endBy: SATURDAY + 60_000, now: () => SATURDAY });
  assert.deepEqual(sb.calls.map((c) => c.fn), ['age_story_lifecycle_states']);
  assert.deepEqual(sb.calls[0].args, { p_max_rows: 2000, p_max_ms: 3000 });
  assert.equal(r.aging.rows_changed, 3);
  assert.equal(r.retire, undefined);
  assert.equal(sb.skips.length, 0);
});

await test('Sunday: aging, then the embedding retirement', async () => {
  const sb = fakeSupabase({
    age_story_lifecycle_states: [batch(0, false)],
    retire_old_article_embeddings: [
      { data: [{ stories_cleared: 200, articles_cleared: 310, took_ms: 900, more_pending: true }], error: null },
      { data: [{ stories_cleared: 35, articles_cleared: 40, took_ms: 100, more_pending: false }], error: null },
    ],
  });
  const r = await runStoryMaintenance(sb, { endBy: SUNDAY + 60_000, now: () => SUNDAY });
  assert.deepEqual(sb.calls.map((c) => c.fn), ['age_story_lifecycle_states', 'retire_old_article_embeddings', 'retire_old_article_embeddings']);
  assert.deepEqual(sb.calls[1].args, { p_max_stories: 2000, p_max_ms: 3000 });
  assert.equal(r.retire.stories_cleared, 235);
  assert.equal(r.retire.articles_cleared, 350);
  assert.equal(r.retire.pending, false);
  assert.equal(sb.skips.length, 0);
});

await test('a step that runs out of time records maintenance_behind and the next step still gets its turn', async () => {
  let t = SUNDAY;
  const sb = fakeSupabase({
    age_story_lifecycle_states: [() => { t += 6000; return batch(8, true); }],
    retire_old_article_embeddings: [batch(0, false)],
  });
  const r = await runStoryMaintenance(sb, { endBy: SUNDAY + 10_000, now: () => t });
  assert.equal(r.aging.pending, true);
  const behind = sb.skips.filter((s) => s.reason === REASONS.MAINTENANCE_BEHIND);
  assert.equal(behind.length, 2, 'aging fell behind, and retirement had no time left');
  assert.equal(behind[0].pipeline, PIPELINES.STORY_MAINTENANCE);
  assert.equal(behind[0].entity_id, 'aging');
  assert.equal(behind[0].metadata.rows_changed, 16);
  assert.equal(behind[1].entity_id, 'retire_embeddings');
  assert.equal(sb.calls.filter((c) => c.fn === 'retire_old_article_embeddings').length, 0);
});

await test('a missing function (migration not applied) records maintenance_failed and never throws', async () => {
  const sb = fakeSupabase({});
  const r = await runStoryMaintenance(sb, { endBy: SUNDAY + 60_000, now: () => SUNDAY });
  assert.match(r.aging.error, /age_story_lifecycle_states/);
  assert.match(r.retire.error, /retire_old_article_embeddings/);
  const failed = sb.skips.filter((s) => s.reason === REASONS.MAINTENANCE_FAILED);
  assert.deepEqual(failed.map((s) => [s.entity_id, s.metadata.code]), [['aging', 'PGRST202'], ['retire_embeddings', 'PGRST202']]);
});

await test('the budget is at least 10 s even when the run is already past its end time, and at most 60 s', async () => {
  let t = SATURDAY;
  const sb = fakeSupabase({ age_story_lifecycle_states: [() => { t += 4000; return batch(1, true); }] });
  await runStoryMaintenance(sb, { endBy: SATURDAY - 30_000, now: () => t });
  assert.equal(sb.calls.length, 3, '10 s floor: 4 s calls stop after the third');
  t = SATURDAY;
  const sb2 = fakeSupabase({ age_story_lifecycle_states: [() => { t += 4000; return batch(1, true); }] });
  await runStoryMaintenance(sb2, { endBy: SATURDAY + 600_000, now: () => t });
  assert.equal(sb2.calls.length, 15, '60 s cap: 4 s calls stop after the fifteenth');
});
// ---- The RSS run's embedding query ----

function articlesQueryMock(firstError) {
  const queries = [];
  return {
    queries,
    from() {
      const q = { filters: [] };
      queries.push(q);
      const chain = {
        select() { return chain; },
        is(col, val) { q.filters.push(`${col}=${val}`); return chain; },
        order() { return chain; },
        limit() { return chain; },
        then(resolve, reject) {
          const result = queries.length === 1 && firstError ? { data: null, error: firstError } : { data: [], error: null };
          return Promise.resolve(result).then(resolve, reject);
        },
      };
      return chain;
    },
  };
}

await test('enrichArticles never re-embeds a retired embedding', async () => {
  const tracker = new RSSTracker();
  tracker.supabase = articlesQueryMock(null);
  await tracker.enrichArticles();
  assert.deepEqual(tracker.supabase.queries.map((q) => q.filters), [['embedding_v1=null', 'embedding_retired_at=null']]);
});

await test('enrichArticles falls back to the old query while migration 143 is missing (42703)', async () => {
  const tracker = new RSSTracker();
  tracker.supabase = articlesQueryMock({ code: '42703', message: 'column articles.embedding_retired_at does not exist' });
  await tracker.enrichArticles();
  assert.deepEqual(tracker.supabase.queries.map((q) => q.filters), [
    ['embedding_v1=null', 'embedding_retired_at=null'],
    ['embedding_v1=null'],
  ]);
});

out(`story-maintenance: ${passed} passed`);
