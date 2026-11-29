// ADO-646: runs migrations 141, 142 and 143 on PGlite (Postgres 17 + pgvector) against a copy of the
// PROD stories / articles / article_story shape: the same indexes that matter (both HNSW indexes, the
// lifecycle and needs_review partial indexes, the btree/GIN ones) and the same row triggers
// (set_updated_at, flag_story_for_review). The real recompute_story_from_members (migration 105) and
// recompute_story_centroids (022_1) are sliced in to check they still behave with retired embeddings.
// Checks:
//   142 aging: the thresholds, which stories it may touch, batching (newest first, more_pending,
//     same end state as one call), the time cap, idempotency, bad arguments, grants, and that
//     the updates are HOT once ix_stories_lifecycle_state is gone (and are not while it exists).
//   143 retirement: whole stories only, the 30-day threshold, the 7-day Judge guard, unattached
//     articles untouched, batching never splits a story, the time cap, idempotency, HOT after 141,
//     and the recompute functions keep the centroid of a fully retired story.
// Skips (exit 0) when @electric-sql/pglite or its vector extension is missing (not a declared dependency).
// Run: node scripts/tests/story-maintenance-pglite.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const out = (s) => process.stdout.write(`${s}\n`);

let PGlite;
let vector;
try {
  ({ PGlite } = await import(pathToFileURL(path.join(repo, 'node_modules/@electric-sql/pglite/dist/index.js')).href));
  ({ vector } = await import(pathToFileURL(path.join(repo, 'node_modules/@electric-sql/pglite/dist/vector/index.js')).href));
} catch {
  out('story-maintenance-pglite: SKIP (@electric-sql/pglite with vector not installed)');
  process.exit(0);
}

const read = (f) => fs.readFileSync(path.join(repo, 'migrations', f), 'utf8');
const M141 = read('141_drop_unused_article_embedding_index.sql');
const M142 = read('142_story_lifecycle_aging.sql');
const M143 = read('143_retire_old_article_embeddings.sql');
const slice = (file, from, to) => {
  const text = read(file);
  const a = text.indexOf(from); const b = text.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error(`marker not found in ${file}: ${from} / ${to}`);
  return text.slice(a, b);
};
const RECOMPUTE_MEMBERS = slice('105_unmerge_story.sql',
  'CREATE OR REPLACE FUNCTION public.recompute_story_from_members', 'COMMENT ON FUNCTION public.recompute_story_from_members');
const RECOMPUTE_ALL = slice('022_1_clustering_v2_expert_fixes.sql',
  'CREATE OR REPLACE FUNCTION recompute_story_centroids()', 'COMMENT ON FUNCTION recompute_story_centroids');

// PROD shape (November 28, 2026), trimmed to the columns these functions and triggers use.
// fillfactor 10 leaves room on every page, so a non-HOT update below can only mean an indexed column changed.
const SCHEMA = String.raw`
create extension if not exists vector;
create role anon; create role authenticated; create role service_role;
create table public.stories(
  id bigint primary key, status text default 'active',
  lifecycle_state text default 'emerging'
    constraint stories_lifecycle_state_check check (lifecycle_state in ('emerging','growing','stable','stale','closed','archived')),
  first_seen_at timestamptz, last_updated_at timestamptz default now(), latest_article_published_at timestamptz,
  merged_into_story_id bigint, updated_at timestamptz default now(),
  needs_review boolean default false, review_reason text, summary_neutral text, confidence_score numeric,
  enrichment_failure_count int, centroid_embedding_v1 vector(3), entity_counter jsonb default '{}'::jsonb,
  top_entities text[] default '{}'::text[], source_count int
) with (fillfactor = 10);
create index ix_stories_centroid_emb_v1_hnsw on public.stories using hnsw (centroid_embedding_v1 vector_cosine_ops) with (m = 16, ef_construction = 64);
create index ix_stories_lifecycle_state on public.stories (lifecycle_state) where lifecycle_state in ('emerging','growing','stable');
create index idx_stories_needs_review on public.stories (needs_review) where needs_review = true;
create index idx_stories_updated on public.stories (last_updated_at desc);
create index idx_stories_latest_article_published_at on public.stories (latest_article_published_at desc nulls last);
create index ix_stories_status_first_seen on public.stories (status, first_seen_at desc);
create index ix_stories_top_entities_gin on public.stories using gin (top_entities);

create table public.articles(
  id text primary key, published_at timestamptz default now(), created_at timestamptz not null default now(),
  embedding_v1 vector(3), embedding_model_v1 text default 'text-embedding-ada-002',
  entities jsonb default '[]'::jsonb, updated_at timestamptz not null default now(), source_name text
) with (fillfactor = 10);
create index ix_articles_emb_v1_hnsw on public.articles using hnsw (embedding_v1 vector_cosine_ops) with (m = 16, ef_construction = 64);
create index ix_articles_published_at_btree on public.articles (published_at);
create index ix_articles_created_source on public.articles (created_at desc, source_name);
create index ix_articles_entities_gin on public.articles using gin (entities);

create table public.article_story(
  article_id text primary key references public.articles(id) on delete cascade,
  story_id bigint references public.stories(id) on delete cascade
);
create index ix_article_story_story_id on public.article_story (story_id);

create function public.set_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
create trigger trg_stories_set_updated_at before update on public.stories for each row execute function public.set_updated_at();
create trigger trg_articles_set_updated_at before update on public.articles for each row execute function public.set_updated_at();
-- PROD body of flag_story_for_review
create function public.flag_story_for_review() returns trigger language plpgsql as $$
declare reasons text[] := array[]::text[];
begin
  if new.summary_neutral is not null and length(new.summary_neutral) < 50 then reasons := array_append(reasons, 'Summary too short'); end if;
  if new.confidence_score is not null and new.confidence_score < 0.5 then reasons := array_append(reasons, 'Low confidence score'); end if;
  if new.enrichment_failure_count is not null and new.enrichment_failure_count > 0 then reasons := array_append(reasons, 'Enrichment failed'); end if;
  if array_length(reasons, 1) > 0 then new.needs_review := true; new.review_reason := array_to_string(reasons, '; '); end if;
  return new;
end $$;
create trigger story_review_flag_trigger before insert or update on public.stories for each row execute function public.flag_story_for_review();
`;

async function fresh() {
  const db = new PGlite({ extensions: { vector } });
  await db.exec(SCHEMA);
  await db.exec(RECOMPUTE_MEMBERS);
  await db.exec(RECOMPUTE_ALL);
  return db;
}
const lastRow = (results) => results[results.length - 1].rows[0];
const one = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];
const many = async (db, sql, params = []) => (await db.query(sql, params)).rows;

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed += 1; out(`  ok  ${name}`); }
  catch (e) { out(`  FAIL ${name}`); throw e; }
};

/** Inserts within one transaction, then the n_tup_upd / n_tup_hot_upd this transaction made on a table. */
async function updateStats(db, table, sql) {
  await db.exec('begin');
  const result = await one(db, sql);
  const s = await one(db, `select n_tup_upd::int as upd, n_tup_hot_upd::int as hot from pg_stat_xact_user_tables where relname = '${table}'`);
  await db.exec('rollback');
  return { result, ...s };
}

// ============================================================================
// 142: story aging
// ============================================================================

// 40 live stories: last article 1 h, 10 h, 3 days or 10 days ago (by id % 4); every 5th one has no
// latest_article_published_at and falls back to first_seen_at (same age). Plus: a merged tombstone,
// a hand-closed and a hand-archived story (all old), and one story the review trigger already flags.
const AGING_SEED = String.raw`
insert into public.stories(id, first_seen_at, latest_article_published_at, centroid_embedding_v1)
select g,
       now() - (array[interval '1 hour', interval '10 hours', interval '3 days', interval '10 days'])[g % 4 + 1],
       case when g % 5 = 0 then null
            else now() - (array[interval '1 hour', interval '10 hours', interval '3 days', interval '10 days'])[g % 4 + 1] end,
       ('[' || (g % 7 + 1) || ',' || (g % 3 + 1) || ',1]')::vector
  from generate_series(1, 40) g;
insert into public.stories(id, first_seen_at, latest_article_published_at, merged_into_story_id, lifecycle_state, status) values
  (901, now() - interval '30 days', now() - interval '30 days', 1, 'emerging', 'merged_into'),
  (902, now() - interval '30 days', now() - interval '30 days', null, 'closed', 'active'),
  (903, now() - interval '30 days', now() - interval '30 days', null, 'archived', 'active');
insert into public.stories(id, first_seen_at, latest_article_published_at, summary_neutral, needs_review)
  values (950, now() - interval '9 days', now() - interval '9 days', 'too short', true);
`;
const EXPECTED_BY_MOD = ['emerging', 'growing', 'stable', 'stale']; // id % 4 -> state
const expectedState = (id) => (id === 950 ? 'stale' : EXPECTED_BY_MOD[id % 4]);

async function agingDb() {
  const db = await fresh();
  await db.exec(AGING_SEED);
  const verify = lastRow(await db.exec(M142));
  return { db, verify };
}
const age = async (db, rows, ms) => one(db, 'select * from public.age_story_lifecycle_states($1, $2)', [rows, ms]);
const states = async (db) => Object.fromEntries((await many(db, 'select id, lifecycle_state from public.stories order by id')).map((r) => [r.id, r.lifecycle_state]));
const PENDING_AT_START = 31; // the 41 live stories minus the 10 that are 1 hour old (already 'emerging')

await test('142 verify query: functions in, old function and dead index out, service role only', async () => {
  const { verify } = await agingDb();
  assert.deepEqual(verify, { aging_fn: 1, rule_fn: 1, old_fn: 0, lifecycle_index: 0, anon_can_age: false, service_can_age: true });
});

await test('story_lifecycle_for: 6 h / 48 h / 120 h boundaries, NULL is stale', async () => {
  const { db } = await agingDb();
  const at = async (age) => (await one(db, `select public.story_lifecycle_for(now() - interval '${age}', null, now()) as s`)).s;
  assert.equal(await at('5 hours 59 minutes'), 'emerging');
  assert.equal(await at('6 hours 1 minute'), 'growing');
  assert.equal(await at('47 hours 59 minutes'), 'growing');
  assert.equal(await at('48 hours 1 minute'), 'stable');
  assert.equal(await at('119 hours 59 minutes'), 'stable');
  assert.equal(await at('120 hours 1 minute'), 'stale');
  assert.equal((await one(db, 'select public.story_lifecycle_for(null, null, now()) as s')).s, 'stale');
  assert.equal((await one(db, "select public.story_lifecycle_for(now() - interval '1 hour', now() - interval '30 days', now()) as s")).s, 'emerging', 'latest article wins');
  assert.equal((await one(db, "select public.story_lifecycle_for(null, now() - interval '1 hour', now()) as s")).s, 'emerging', 'first seen when no article time');
});

await test('one call ages every live story; tombstones and hand-set closed/archived are left alone', async () => {
  const { db } = await agingDb();
  const r = await age(db, null, null);
  assert.equal(r.rows_changed, PENDING_AT_START);
  assert.equal(r.more_pending, false);
  const s = await states(db);
  for (let id = 1; id <= 40; id += 1) assert.equal(s[id], expectedState(id), `story ${id}`);
  assert.equal(s[950], 'stale');
  assert.deepEqual([s[901], s[902], s[903]], ['emerging', 'closed', 'archived']);
  const review = await one(db, 'select needs_review, review_reason from public.stories where id = 950');
  assert.equal(review.needs_review, true, 'the review trigger keeps its flag');
});

await test('batches of 7: newest ids first, more_pending honest, same end state as one call', async () => {
  const { db } = await agingDb();
  const pendingIds = (await many(db, `select id from public.stories where merged_into_story_id is null
    and lifecycle_state in ('emerging','growing','stable','stale')
    and lifecycle_state <> public.story_lifecycle_for(latest_article_published_at, first_seen_at, now())
    order by id desc limit 7`)).map((r) => Number(r.id));
  const first = await age(db, 7, null);
  assert.deepEqual([first.rows_changed, first.more_pending], [7, true]);
  const s1 = await states(db);
  for (const id of pendingIds) assert.equal(s1[id], expectedState(id), `newest pending story ${id} went first`);
  let total = first.rows_changed; let calls = 1; let row = first;
  while (row.more_pending && calls < 20) { row = await age(db, 7, null); total += row.rows_changed; calls += 1; }
  assert.equal(total, PENDING_AT_START);
  assert.equal(calls, 5, '31 rows at 7 per call = 4 full calls + 1 partial');
  const ref = await agingDb();
  await age(ref.db, null, null);
  assert.deepEqual(await states(db), await states(ref.db));
});

await test('time cap: a slow row stops the call after it, the rest waits for the next call', async () => {
  const { db } = await agingDb();
  await db.exec(String.raw`create function public.slow_row() returns trigger language plpgsql as $$
    begin perform pg_sleep(0.02); return new; end $$;
    create trigger slow before update on public.stories for each row execute function public.slow_row();`);
  const r = await age(db, 500, 5);
  assert.deepEqual([r.rows_changed, r.more_pending], [1, true]);
  assert.ok(r.took_ms >= 5);
  await db.exec('drop trigger slow on public.stories');
  const rest = await age(db, 500, 3000);
  assert.deepEqual([rest.rows_changed, rest.more_pending], [PENDING_AT_START - 1, false]);
});

await test('idempotent: a second call changes nothing', async () => {
  const { db } = await agingDb();
  await age(db, null, null);
  const again = await age(db, 500, 3000);
  assert.deepEqual([again.rows_changed, again.more_pending], [0, false]);
});

await test('a reopened stale story (attach set it to growing) is recomputed from its new article', async () => {
  const { db } = await agingDb();
  await age(db, null, null);
  await db.exec("update public.stories set lifecycle_state = 'growing', latest_article_published_at = now() - interval '2 hours' where id = 3");
  const r = await age(db, 500, 3000);
  assert.equal(r.rows_changed, 1);
  assert.equal((await states(db))[3], 'emerging');
});

await test('bad batch size or time cap is refused with 22023', async () => {
  const { db } = await agingDb();
  for (const [rows, ms] of [[0, 3000], [-1, 3000], [500, 0]]) {
    await assert.rejects(age(db, rows, ms), (e) => e.code === '22023');
  }
});

await test('grants: anon and authenticated cannot call the aging functions', async () => {
  const { db } = await agingDb();
  for (const sig of ['public.age_story_lifecycle_states(integer, integer)', 'public.story_lifecycle_for(timestamptz, timestamptz, timestamptz)']) {
    for (const [role, ok] of [['service_role', true], ['anon', false], ['authenticated', false]]) {
      assert.equal((await one(db, `select has_function_privilege('${role}', '${sig}', 'execute') as ok`)).ok, ok, `${role} on ${sig}`);
    }
  }
});

await test('HOT: with ix_stories_lifecycle_state gone, every aging update is HOT (triggers on, HNSW present)', async () => {
  const { db } = await agingDb();
  const s = await updateStats(db, 'stories', 'select * from public.age_story_lifecycle_states(null, null)');
  assert.equal(s.result.rows_changed, PENDING_AT_START);
  assert.equal(s.upd, PENDING_AT_START);
  assert.equal(s.hot, PENDING_AT_START, 'no index entry written, so no HNSW insert');
});

await test('HOT control: with the old lifecycle index back, the same updates are not HOT', async () => {
  const { db } = await agingDb();
  await db.exec("create index ix_stories_lifecycle_state on public.stories (lifecycle_state) where lifecycle_state in ('emerging','growing','stable')");
  const s = await updateStats(db, 'stories', 'select * from public.age_story_lifecycle_states(null, null)');
  assert.equal(s.upd, PENDING_AT_START);
  assert.equal(s.hot, 0);
});

await test('re-running 142 is idempotent', async () => {
  const { db } = await agingDb();
  const verify = lastRow(await db.exec(M142));
  assert.equal(verify.aging_fn, 1);
  assert.equal(Number((await one(db, "select count(*) n from pg_proc where proname = 'age_story_lifecycle_states'")).n), 1);
});

// ============================================================================
// 141 + 143: article embedding index and retirement
// ============================================================================

// Stories (first_seen_at, article ages in days; null = no published_at, created_at says 1 day):
//   1  60d first seen, articles 40/35/31 d            -> retired (all 3)
//   2  60d, articles 40/29 d                           -> kept (newest 29 d)
//   3  3d first seen, articles 40/35 d                 -> kept (Judge window)
//   4  60d, articles 40 d and one with no published_at created 1 d ago -> kept
//   5  60d, newest article 30 days + 1 hour            -> retired
//   6  60d, newest article 30 days - 1 hour            -> kept
//   100-129 60d, two articles 50 d each                -> retired
// Plus article 'loose' (90 d, in no story)             -> kept
const RETIRE_SEED = String.raw`
insert into public.stories(id, first_seen_at, centroid_embedding_v1) values
  (1, now() - interval '60 days', '[1,0,0]'), (2, now() - interval '60 days', '[0,1,0]'),
  (3, now() - interval '3 days', '[0,0,1]'), (4, now() - interval '60 days', '[1,1,0]'),
  (5, now() - interval '60 days', '[1,0,1]'), (6, now() - interval '60 days', '[0,1,1]');
insert into public.stories(id, first_seen_at, centroid_embedding_v1)
  select g, now() - interval '60 days', '[1,1,1]' from generate_series(100, 129) g;
insert into public.articles(id, published_at, created_at, embedding_v1) values
  ('a1', now() - interval '40 days', now() - interval '40 days', '[1,2,3]'),
  ('a2', now() - interval '35 days', now() - interval '35 days', '[2,3,4]'),
  ('a3', now() - interval '31 days', now() - interval '31 days', '[3,4,5]'),
  ('b1', now() - interval '40 days', now() - interval '40 days', '[1,0,0]'),
  ('b2', now() - interval '29 days', now() - interval '29 days', '[0,1,0]'),
  ('c1', now() - interval '40 days', now() - interval '40 days', '[1,0,0]'),
  ('c2', now() - interval '35 days', now() - interval '35 days', '[0,1,0]'),
  ('d1', now() - interval '40 days', now() - interval '40 days', '[1,0,0]'),
  ('d2', null,                       now() - interval '1 day',   '[0,1,0]'),
  ('e1', now() - interval '30 days 1 hour', now() - interval '30 days 1 hour', '[1,0,0]'),
  ('f1', now() - interval '29 days 23 hours', now() - interval '29 days 23 hours', '[1,0,0]'),
  ('loose', now() - interval '90 days', now() - interval '90 days', '[5,5,5]');
insert into public.articles(id, published_at, created_at, embedding_v1)
  select 'z' || g || '-' || k, now() - interval '50 days', now() - interval '50 days', ('[' || g || ',' || k || ',1]')::vector
    from generate_series(100, 129) g, generate_series(1, 2) k;
insert into public.article_story(article_id, story_id) values
  ('a1', 1), ('a2', 1), ('a3', 1), ('b1', 2), ('b2', 2), ('c1', 3), ('c2', 3), ('d1', 4), ('d2', 4), ('e1', 5), ('f1', 6);
insert into public.article_story(article_id, story_id)
  select 'z' || g || '-' || k, g from generate_series(100, 129) g, generate_series(1, 2) k;
-- As on PROD: latest_article_published_at = the newest published_at of the story's articles
update public.stories s set latest_article_published_at = (select max(a.published_at) from public.article_story x
  join public.articles a on a.id = x.article_id where x.story_id = s.id);
`;
const RETIRED_STORIES = 32; // 1, 5 and 100-129
const RETIRED_ARTICLES = 64; // 3 + 1 + 60

async function retireDb({ with141 = true } = {}) {
  const db = await fresh();
  await db.exec(RETIRE_SEED);
  const v141 = with141 ? lastRow(await db.exec(M141)) : null;
  const v143 = lastRow(await db.exec(M143));
  return { db, v141, v143 };
}
const retire = async (db, stories, ms, force = false) => one(db, 'select * from public.retire_old_article_embeddings($1, $2, $3)', [stories, ms, force]);
const cursor = async (db) => one(db, "select after_id::int, pass_completed_at is not null as done from public.maintenance_cursors where job = 'retire_old_article_embeddings'");
const withEmbedding = async (db) => new Set((await many(db, 'select id from public.articles where embedding_v1 is not null')).map((r) => r.id));
/** Stories that have some articles with and some without an embedding (must never exist). */
const splitStories = async (db) => (await many(db, `select asg.story_id from public.article_story asg join public.articles a on a.id = asg.article_id
  group by asg.story_id having bool_or(a.embedding_v1 is null) and bool_or(a.embedding_v1 is not null)`)).map((r) => r.story_id);

await test('141 verify query: article HNSW index gone, story centroid index kept; re-run is idempotent', async () => {
  const { db, v141 } = await retireDb();
  assert.deepEqual(v141, { article_hnsw_index: 0, centroid_hnsw_index: 1 });
  assert.deepEqual(lastRow(await db.exec(M141)), { article_hnsw_index: 0, centroid_hnsw_index: 1 });
});

await test('143 verify query: column and function in, service role only; re-run is idempotent', async () => {
  const { db, v143 } = await retireDb();
  const want = { retired_col: 1, cursors_table: 1, rls_on: true, retire_fn: 1, anon_can_retire: false, service_can_retire: true };
  assert.deepEqual(v143, want);
  assert.deepEqual(lastRow(await db.exec(M143)), want);
  assert.equal((await one(db, "select has_function_privilege('authenticated', 'public.retire_old_article_embeddings(integer, integer, boolean)', 'execute') as ok")).ok, false);
});

await test('whole stories only, the 30-day threshold and the 7-day Judge guard', async () => {
  const { db } = await retireDb();
  const r = await retire(db, null, null);
  assert.deepEqual([r.stories_cleared, r.embeddings_cleared, r.articles_stamped, r.more_pending], [RETIRED_STORIES, RETIRED_ARTICLES, RETIRED_ARTICLES, false]);
  const left = await withEmbedding(db);
  for (const id of ['a1', 'a2', 'a3', 'e1']) assert.ok(!left.has(id), `${id} retired`);
  for (const id of ['b1', 'b2']) assert.ok(left.has(id), `${id} kept: its story has a 29-day-old article`);
  for (const id of ['c1', 'c2']) assert.ok(left.has(id), `${id} kept: story first seen 3 days ago`);
  for (const id of ['d1', 'd2']) assert.ok(left.has(id), `${id} kept: an article with no published_at was created yesterday`);
  assert.ok(left.has('f1'), 'f1 kept: 29 days 23 hours is under 30 days');
  assert.ok(left.has('loose'), 'an article in no story is never touched');
  assert.deepEqual(await splitStories(db), []);
  const stamped = await one(db, 'select count(*)::int n, count(*) filter (where embedding_v1 is null)::int nulls from public.articles where embedding_retired_at is not null');
  assert.deepEqual(stamped, { n: RETIRED_ARTICLES, nulls: RETIRED_ARTICLES });
});

await test('pages of 4 stories, the place kept in maintenance_cursors: never a partly retired story, more_pending honest, same totals', async () => {
  const { db } = await retireDb();
  let stories = 0; let articles = 0; let calls = 0; let row;
  do {
    row = await retire(db, 4, null);
    stories += row.stories_cleared; articles += row.embeddings_cleared; calls += 1;
    assert.ok(row.stories_cleared <= 4);
    assert.deepEqual(await splitStories(db), [], `after call ${calls}`);
  } while (row.more_pending && calls < 20);
  assert.deepEqual([stories, articles], [RETIRED_STORIES, RETIRED_ARTICLES]);
  assert.equal(calls, 10, '36 stories (1-6, 100-129) at 4 per page = 9 full pages + 1 that finds none');
  assert.deepEqual(await cursor(db), { after_id: 0, done: true }, 'the pass is recorded as finished');
});

await test('between passes a call returns at once; p_force starts a new pass, which finds nothing (idempotent)', async () => {
  const { db } = await retireDb();
  await retire(db, null, null);
  const notDue = await retire(db, 200, 3000);
  assert.deepEqual([notDue.stories_cleared, notDue.more_pending], [0, false]);
  await db.exec("insert into public.articles(id, published_at, created_at, embedding_v1) values ('h1', now() - interval '50 days', now() - interval '50 days', '[1,1,0]'); insert into public.stories(id, first_seen_at) values (8, now() - interval '60 days'); insert into public.article_story values ('h1', 8);");
  assert.equal((await retire(db, 200, 3000)).stories_cleared, 0, 'not due: the new old story waits for the next pass');
  const forced = await retire(db, 200, 3000, true);
  assert.equal(forced.stories_cleared, 1, 'a forced pass retires it');
  const again = await retire(db, 200, 3000, true);
  assert.deepEqual([again.stories_cleared, again.embeddings_cleared, again.articles_stamped, again.more_pending], [0, 0, 0, false]);
});

await test('a story whose articles have no published_at is judged by created_at (cached latest_article_published_at is NULL)', async () => {
  const { db } = await retireDb();
  await db.exec(String.raw`insert into public.stories(id, first_seen_at, latest_article_published_at) values (7, now() - interval '60 days', null);
    insert into public.articles(id, published_at, created_at, embedding_v1) values
      ('g1', null, now() - interval '45 days', '[1,0,0]'), ('g2', null, now() - interval '40 days', '[0,1,0]');
    insert into public.article_story values ('g1', 7), ('g2', 7);`);
  await retire(db, null, null);
  const left = await withEmbedding(db);
  assert.ok(!left.has('g1') && !left.has('g2'), 'both retired');
});

await test('every article of a retired story is stamped, even one that never had an embedding; old stamps are kept', async () => {
  const { db } = await retireDb();
  await db.exec(String.raw`insert into public.articles(id, published_at, created_at, embedding_v1) values
      ('a5', now() - interval '45 days', now() - interval '45 days', null);
    insert into public.article_story values ('a5', 1);
    update public.articles set embedding_v1 = null, embedding_retired_at = '2026-01-01T00:00:00Z' where id = 'a3';`);
  const r = await retire(db, null, null);
  assert.equal(r.stories_cleared, RETIRED_STORIES);
  assert.equal(r.embeddings_cleared, RETIRED_ARTICLES - 1, 'a3 had no vector left, a5 never had one');
  assert.equal(r.articles_stamped, RETIRED_ARTICLES, 'a5 stamped; a3 already was');
  const stamps = Object.fromEntries((await many(db, "select id, embedding_retired_at::text t from public.articles where id in ('a3', 'a5')")).map((x) => [x.id, x.t]));
  assert.match(stamps.a3, /^2026-01-01/, 'an existing stamp is kept');
  assert.ok(stamps.a5, 'the never-embedded article is stamped, so the RSS run will not embed it');
  const again = await retire(db, null, null, true);
  assert.deepEqual([again.stories_cleared, again.embeddings_cleared, again.articles_stamped], [0, 0, 0]);
});
await test('a story with a locked article is undone as a whole and skipped; the rest of the pass goes on', async () => {
  const { db } = await retireDb();
  // Stands in for another transaction holding article a2 (PGlite has one connection):
  // the same error lock_timeout raises.
  await db.exec(String.raw`create function public.busy_row() returns trigger language plpgsql as $$
    begin if new.id = 'a2' then raise exception 'lock timeout' using errcode = '55P03'; end if; return new; end $$;
    create trigger busy before update on public.articles for each row execute function public.busy_row();`);
  const r = await retire(db, null, null);
  assert.deepEqual([r.stories_skipped, r.stories_cleared, r.more_pending], [1, RETIRED_STORIES - 1, false]);
  const left = await withEmbedding(db);
  for (const id of ['a1', 'a2', 'a3']) assert.ok(left.has(id), `${id} kept: story 1 was skipped whole`);
  assert.equal(Number((await one(db, "select count(*) n from public.articles where id in ('a1','a2','a3') and embedding_retired_at is not null")).n), 0);
  assert.deepEqual(await splitStories(db), []);
});

await test('busy: when the pass row cannot be taken, a call does nothing and says so', async () => {
  const { db } = await retireDb();
  await db.exec("delete from public.maintenance_cursors");  // same answer as a row another call holds (SKIP LOCKED)
  const r = await retire(db, null, null);
  assert.deepEqual([r.busy, r.stories_cleared, r.more_pending], [true, 0, false]);
  assert.equal((await withEmbedding(db)).size, 72);
});

await test('the migration seeds the pass row, so a first pass starts right away', async () => {
  const { db } = await retireDb();
  assert.deepEqual(await cursor(db), { after_id: 0, done: false });
});
await test('a story with over 1,000 rows to change is left for a hand-run, which retires it whole', async () => {
  const { db } = await retireDb();
  await db.exec(String.raw`insert into public.stories(id, first_seen_at) values (9, now() - interval '90 days');
    insert into public.articles(id, published_at, created_at, embedding_v1)
      select 'big-' || g, now() - interval '60 days', now() - interval '60 days', '[1,2,3]' from generate_series(1, 1001) g;
    insert into public.article_story select 'big-' || g, 9 from generate_series(1, 1001) g;`);
  const batched = await retire(db, 5000, 3000);
  assert.deepEqual([batched.big_stories_skipped, batched.stories_cleared], [1, RETIRED_STORIES]);
  const bigLeft = async () => Number((await one(db, "select count(*) n from public.articles where id like 'big-%' and embedding_v1 is not null")).n);
  assert.equal(await bigLeft(), 1001, 'untouched by the batched call');
  const byHand = await retire(db, null, null, true);
  assert.deepEqual([byHand.big_stories_skipped, byHand.stories_cleared, byHand.embeddings_cleared], [0, 1, 1001]);
  assert.equal(await bigLeft(), 0);
});
await test('time cap: stops after the first slow story, which is fully retired', async () => {
  const { db } = await retireDb();
  await db.exec(String.raw`create function public.slow_row() returns trigger language plpgsql as $$
    begin perform pg_sleep(0.01); return new; end $$;
    create trigger slow before update on public.articles for each row execute function public.slow_row();`);
  const r = await retire(db, 200, 5);
  assert.deepEqual([r.stories_cleared, r.embeddings_cleared, r.more_pending], [1, 3, true], 'story 1 (3 articles) goes first');
  assert.deepEqual(await splitStories(db), []);
  await db.exec('drop trigger slow on public.articles');
  assert.deepEqual(await cursor(db), { after_id: 1, done: false }, 'the place is saved');
  const rest = await retire(db, 200, 3000);
  assert.deepEqual([rest.stories_cleared, rest.more_pending], [RETIRED_STORIES - 1, false], 'the next call continues after story 1');
});

await test('a fresh article keeps the whole story, whatever latest_article_published_at says', async () => {
  const { db } = await retireDb();
  // Story 1 was all old; a fresh article attaches but the cached latest_article_published_at still says old.
  await db.exec("insert into public.articles(id, published_at, embedding_v1) values ('a4', now(), '[9,9,9]'); insert into public.article_story values ('a4', 1);");
  await retire(db, null, null);
  const left = await withEmbedding(db);
  for (const id of ['a1', 'a2', 'a3', 'a4']) assert.ok(left.has(id), `${id} kept`);
});

await test('bad batch size or time cap is refused with 22023', async () => {
  const { db } = await retireDb();
  for (const [n, ms] of [[0, 3000], [200, -1]]) await assert.rejects(retire(db, n, ms), (e) => e.code === '22023');
  assert.equal((await withEmbedding(db)).size, 72, 'nothing changed');
});

await test('recompute_story_from_members keeps the centroid of a fully retired story', async () => {
  const { db } = await retireDb();
  await retire(db, null, null);
  await db.exec('select public.recompute_story_from_members(1)');
  const s = await one(db, 'select centroid_embedding_v1::text c, source_count, latest_article_published_at is not null as has_latest from public.stories where id = 1');
  assert.equal(s.c, '[1,0,0]', 'COALESCE kept the old centroid');
  assert.equal(s.source_count, 3);
  assert.equal(s.has_latest, true);
});

await test('recompute_story_centroids skips fully retired stories and still recomputes live ones', async () => {
  const { db } = await retireDb();
  await retire(db, null, null);
  await db.exec('select recompute_story_centroids()');
  const c = Object.fromEntries((await many(db, 'select id, centroid_embedding_v1::text c from public.stories where id in (1, 2, 100)')).map((r) => [r.id, r.c]));
  assert.equal(c[1], '[1,0,0]', 'retired story 1 untouched');
  assert.equal(c[100], '[1,1,1]', 'retired story 100 untouched');
  assert.equal(c[2], '[0.5,0.5,0]', 'live story 2 = average of its two embeddings');
});

await test('HOT: after 141, retiring updates are HOT; with the article HNSW index they are not', async () => {
  const after = await retireDb();
  const a = await updateStats(after.db, 'articles', 'select * from public.retire_old_article_embeddings(null, null)');
  assert.deepEqual([a.result.embeddings_cleared, a.upd, a.hot], [RETIRED_ARTICLES, RETIRED_ARTICLES, RETIRED_ARTICLES]);
  const before = await retireDb({ with141: false });
  const b = await updateStats(before.db, 'articles', 'select * from public.retire_old_article_embeddings(null, null)');
  assert.deepEqual([b.upd, b.hot], [RETIRED_ARTICLES, 0]);
});

out(`story-maintenance-pglite: ${passed} passed`);
