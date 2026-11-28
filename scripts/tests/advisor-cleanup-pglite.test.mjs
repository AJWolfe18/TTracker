// Migration 144 (ADO-647: Supabase advisor cleanup) on PGlite (Postgres 17), on PROD-shaped and
// TEST-shaped copies of the tables it touches: same reads and access before and after, advisor
// conditions gone, remaining indexes still serve the lookups, re-run is a no-op.
// Skips (exit 0) when @electric-sql/pglite is missing (not a declared dependency).
// Run: node scripts/tests/advisor-cleanup-pglite.test.mjs
import assert from 'node:assert/strict';
import { migration, pgliteOrSkip, testRunner } from './fixtures/pglite.mjs';
import { plan } from './fixtures/tracker-dataset.mjs';

const out = (s) => process.stdout.write(`${s}\n`);
const PGlite = await pgliteOrSkip('advisor-cleanup-pglite');
const { test, passed } = testRunner(out);

const M144 = migration('144_advisor_cleanup.sql');

// The tables and indexes migration 144 touches, as PROD has them (definitions from pg_indexes and
// pg_policies on PROD, November 28, 2026). `prod: false` builds TEST's shape: no "Public can read
// all ..." policies, no pending_submissions policy, no idx_articles_guid.
const schema = ({ prod }) => String.raw`
-- service_role bypasses RLS on Supabase.
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth;
create function auth.role() returns text language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.role', true), '') $$;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.role() to anon, authenticated, service_role;

create table public.executive_orders(id bigint primary key, title text, is_public boolean);
create table public.political_entries(id bigint primary key, title text, is_public boolean);
create table public.pending_submissions(id bigint primary key, url text);
insert into public.executive_orders select g, 'eo ' || g, g % 3 <> 0 from generate_series(1, 30) g;
insert into public.political_entries select g, 'pe ' || g, g % 4 <> 0 from generate_series(1, 40) g;
insert into public.pending_submissions select g, 'https://x.test/' || g from generate_series(1, 5) g;
alter table public.executive_orders enable row level security;
alter table public.political_entries enable row level security;
alter table public.pending_submissions enable row level security;
grant select on public.executive_orders, public.political_entries to anon, authenticated;
grant all on public.executive_orders, public.political_entries, public.pending_submissions to service_role;
-- Test-only grant so the policy can be exercised (PROD grants anon/authenticated nothing here).
grant select, insert, update, delete on public.pending_submissions to authenticated;
create policy "Allow public read" on public.executive_orders for select to anon, authenticated using (true);
create policy "service_role full access" on public.executive_orders for all to service_role using (true) with check (true);
create policy "Allow public read" on public.political_entries for select to anon, authenticated using (true);
create policy "service_role full access" on public.political_entries for all to service_role using (true) with check (true);
${prod ? `
create policy "Public can read all executive orders" on public.executive_orders for select to public using (true);
create policy "Public can read all political entries" on public.political_entries for select to public using (true);
create policy "Authenticated users can manage submissions" on public.pending_submissions for all to public
  using (auth.role() = 'authenticated');` : ''}

create table public.stories(id bigint primary key, merged_into_story_id bigint);
create table public.tracker_main_line(story_id bigint primary key references public.stories(id) on delete cascade);
insert into public.stories select g, null from generate_series(1, 4000) g;
insert into public.tracker_main_line select g from generate_series(1, 4000) g where g % 7 = 0;
create function public.on_main_line(s public.stories) returns boolean language sql stable
  as $$ select exists (select 1 from public.tracker_main_line m where m.story_id = s.id); $$;
revoke all on function public.on_main_line(public.stories) from public, anon, authenticated;
grant execute on function public.on_main_line(public.stories) to service_role;

create table public.events(id bigint primary key);
create table public.event_updates(id bigint primary key, event_id bigint not null references public.events(id),
  unique (id, event_id));
create table public.story_event(
  story_id bigint primary key references public.stories(id) on delete cascade,
  event_id bigint not null references public.events(id) on delete cascade,
  event_update_id bigint references public.event_updates(id) on delete set null,
  reassigned_from_event_id bigint references public.events(id) on delete set null,
  constraint story_event_update_same_event_fkey foreign key (event_update_id, event_id)
    references public.event_updates(id, event_id));
create index idx_story_event_event_id on public.story_event(event_id);
create index idx_story_event_event_update_id on public.story_event(event_update_id) where event_update_id is not null;
insert into public.events select g from generate_series(1, 40) g;
insert into public.event_updates select g, 1 + g % 40 from generate_series(1, 80) g;
insert into public.story_event
  select g, case when g % 2 = 0 then u.event_id else 1 + g % 40 end, case when g % 2 = 0 then u.id end,
         case when g % 5 = 0 then 1 + g % 40 end
    from generate_series(1, 4000) g join public.event_updates u on u.id = 1 + g % 80;

create table public.articles(id text primary key, url_hash text not null, published_date date not null,
  published_at timestamptz not null, guid text, topic_slug text, entities jsonb, keyphrases text[],
  quote_hashes bigint[], url_canonical text, created_at timestamptz not null default now(), source_name text);
insert into public.articles
  select 'a' || g, md5(g::text), date '2026-01-01' + (g % 300), timestamptz '2026-01-01' + g * interval '17 minutes',
         null, case when g % 3 = 0 then 'slug-' || (g % 50) end, jsonb_build_array(jsonb_build_object('id', 'E' || (g % 30))),
         array['k' || (g % 20)], array[g::bigint], 'https://n.test/' || g, now(), 'src ' || (g % 9)
    from generate_series(1, 6000) g;
create unique index uq_articles_urlhash_day on public.articles(url_hash, published_date);
create index ix_articles_published_at_btree on public.articles(published_at);
create index ix_articles_created_source on public.articles(created_at desc, source_name);
create index idx_articles_url_hash on public.articles(url_hash);
create index ix_articles_entities_gin on public.articles using gin (entities);
create index idx_articles_published_at on public.articles(published_at desc);
create index idx_articles_topic_slug on public.articles(topic_slug) where topic_slug is not null;
create index ix_articles_keyphrases_gin on public.articles using gin (keyphrases);
create index ix_articles_quote_hashes_gin on public.articles using gin (quote_hashes);
create index ix_articles_url_canonical on public.articles(url_canonical) where url_canonical is not null;
${prod ? 'create index idx_articles_guid on public.articles(guid) where guid is not null;' : ''}
analyze public.articles, public.story_event;
`;

const build = async (prod) => {
  const db = new PGlite();
  await db.exec(schema({ prod }));
  return db;
};
const verifyRow = (results) => results.find((r) => r.fields[0]?.name === 'dropped_indexes_left')?.rows[0];
const one = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];

// Run sql as a role with the JWT role claim auth.role() reads, then reset.
async function as(db, role, sql) {
  await db.exec(`set role ${role}; select set_config('request.jwt.claim.role', '${role}', false);`);
  try {
    return (await db.query(sql)).rows;
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.role', '', false);`);
  }
}

// The advisor's multiple_permissive_policies condition: more than one permissive policy for one
// role and one action (a policy TO public applies to every role).
const duplicatePolicies = (db) => db.query(`
  select tablename, r.role, a.action, count(*)::int as n
    from pg_policies p
    cross join (values ('anon'), ('authenticated')) r(role)
    cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) a(action)
   where p.schemaname = 'public' and p.permissive = 'PERMISSIVE'
     and (p.roles && array[r.role, 'public']::name[])
     and (p.cmd = a.action or p.cmd = 'ALL')
   group by 1, 2, 3 having count(*) > 1 order by 1, 2, 3`).then((r) => r.rows);

// The advisor's unindexed_foreign_keys test: a valid index whose leading columns are the key's.
const unindexedForeignKeys = (db) => db.query(`
  select c.conname
    from pg_constraint c
   where c.contype = 'f' and c.conrelid = 'public.story_event'::regclass
     and not exists (select 1 from pg_index i
                      where i.indrelid = c.conrelid and i.indisvalid
                        and (string_to_array(i.indkey::text, ' ')::smallint[])[1:array_length(c.conkey, 1)] = c.conkey)
   order by 1`).then((r) => r.rows.map((x) => x.conname));

const READS = {
  'executive_orders': 'select id, title, is_public from public.executive_orders order by id',
  'political_entries': 'select id, title, is_public from public.political_entries order by id',
};

const EXPECT_PROD = {
  dropped_indexes_left: 0, eo_read_policies: 1, pe_read_policies: 1, other_rls_readers: 0, pending_policy_wrapped: true,
  on_main_line_pinned: true, story_event_fk_indexes: 2, old_update_index: false,
};
const EXPECT_TEST = { ...EXPECT_PROD, pending_policy_wrapped: null };

const before = await build(true);
const after = await before.clone();
const applied = await after.exec(M144);

await test('verify row on PROD shape', async () => {
  assert.deepEqual(verifyRow(applied), EXPECT_PROD);
  // One transaction per object: none is left open, and the session's lock_timeout is back to default.
  // (an open migration transaction would still hold the transaction id its DDL was given)
  assert.equal((await one(after, 'select txid_current_if_assigned() as x')).x, null);
  assert.equal((await one(after, 'show lock_timeout')).lock_timeout, '0');
});

await test('anon and authenticated read the same rows before and after (unpublished rows included, as today)', async () => {
  for (const role of ['anon', 'authenticated']) {
    for (const [name, sql] of Object.entries(READS)) {
      const want = await as(before, role, sql);
      assert.ok(want.length > 0, `${role} ${name}: rows before`);
      assert.deepEqual(await as(after, role, sql), want, `${role} ${name}`);
    }
  }
  // anon still cannot write
  await assert.rejects(as(after, 'anon', `insert into public.executive_orders values (999, 'x', true)`), /permission denied/);
});

await test('duplicate permissive policies: present before, gone after; final policy definitions', async () => {
  const dupes = await duplicatePolicies(before);
  assert.deepEqual(dupes.map((d) => `${d.tablename}/${d.role}/${d.action}`), [
    'executive_orders/anon/SELECT', 'executive_orders/authenticated/SELECT',
    'political_entries/anon/SELECT', 'political_entries/authenticated/SELECT',
  ]);
  assert.deepEqual(await duplicatePolicies(after), []);
  const policies = (await after.query(`select tablename, policyname, roles::text as roles, cmd, qual, with_check
    from pg_policies where schemaname = 'public' and tablename in ('executive_orders', 'political_entries')
    order by 1, 2`)).rows;
  assert.deepEqual(policies, [
    { tablename: 'executive_orders', policyname: 'Allow public read', roles: '{anon,authenticated}', cmd: 'SELECT', qual: 'true', with_check: null },
    { tablename: 'executive_orders', policyname: 'service_role full access', roles: '{service_role}', cmd: 'ALL', qual: 'true', with_check: 'true' },
    { tablename: 'political_entries', policyname: 'Allow public read', roles: '{anon,authenticated}', cmd: 'SELECT', qual: 'true', with_check: null },
    { tablename: 'political_entries', policyname: 'service_role full access', roles: '{service_role}', cmd: 'ALL', qual: 'true', with_check: 'true' },
  ]);
});

await test('pending_submissions: same access, auth.role() wrapped in a SELECT', async () => {
  for (const db of [before, after]) {
    assert.equal((await as(db, 'authenticated', 'select count(*)::int as n from public.pending_submissions'))[0].n, 5);
    await as(db, 'authenticated', `update public.pending_submissions set url = url where id = 1`);
  }
  const p = await one(after, `select roles::text as roles, cmd, qual from pg_policies where tablename = 'pending_submissions'`);
  assert.equal(p.roles, '{public}');
  assert.equal(p.cmd, 'ALL');
  assert.match(p.qual, /\(\s*SELECT auth\.role\(\)/i);
  // A role whose JWT claim is not "authenticated" still sees nothing (grant given only for this check).
  await after.exec('grant select on public.pending_submissions to anon');
  assert.equal((await as(after, 'anon', 'select count(*)::int as n from public.pending_submissions'))[0].n, 0);
  await after.exec('revoke select on public.pending_submissions from anon');
  // The plan evaluates auth.role() once (an InitPlan), not per row.
  const explained = await as(after, 'authenticated', 'explain select * from public.pending_submissions');
  assert.match(explained.map((r) => r['QUERY PLAN']).join('\n'), /InitPlan/);
});

await test('on_main_line: same answers under any search_path; grants unchanged', async () => {
  const config = "select proconfig from pg_proc where oid = 'public.on_main_line(public.stories)'::regprocedure";
  assert.equal((await one(before, config)).proconfig, null);
  assert.deepEqual((await one(after, config)).proconfig, ['search_path=pg_catalog, public, extensions']);
  const q = 'select s.id from public.stories s where public.on_main_line(s) order by 1';
  const want = (await before.query(q)).rows;
  assert.equal(want.length, 571);
  await after.exec('set search_path = pg_catalog');
  try {
    assert.deepEqual((await after.query(q)).rows, want);
  } finally {
    await after.exec('reset search_path');
  }
  const g = await one(after, `select has_function_privilege('anon', 'public.on_main_line(public.stories)', 'execute') as anon,
    has_function_privilege('service_role', 'public.on_main_line(public.stories)', 'execute') as svc`);
  assert.deepEqual(g, { anon: false, svc: true });
});

await test('story_event foreign keys are covered; lookups use the new indexes', async () => {
  assert.deepEqual(await unindexedForeignKeys(before),
    ['story_event_reassigned_from_event_id_fkey', 'story_event_update_same_event_fkey']);
  assert.deepEqual(await unindexedForeignKeys(after), []);
  // The lookup Postgres runs when a front is deleted (ON DELETE SET NULL): no index before 144.
  const reassigned = 'select 1 from public.story_event where reassigned_from_event_id = 3';
  assert.match(await plan(before, reassigned), /Seq Scan on story_event/);
  assert.match(await plan(after, reassigned), /idx_story_event_reassigned_from/);
  // The composite index replaces the single-column one for event_update_id lookups.
  const byUpdate = 'select story_id from public.story_event where event_update_id = 4';
  assert.match(await plan(before, byUpdate), /idx_story_event_event_update_id/);
  assert.match(await plan(after, byUpdate), /idx_story_event_update_event/);
  const left = (await after.query(`select indexname from pg_indexes where tablename = 'story_event' order by 1`)).rows.map((r) => r.indexname);
  assert.deepEqual(left, ['idx_story_event_event_id', 'idx_story_event_reassigned_from', 'idx_story_event_update_event', 'story_event_pkey']);
});

await test('articles: 8 indexes gone, constraint and other indexes kept, the lookups they resembled still use an index', async () => {
  const left = (await after.query(`select indexname from pg_indexes where tablename = 'articles' order by 1`)).rows.map((r) => r.indexname);
  assert.deepEqual(left, ['articles_pkey', 'ix_articles_created_source', 'ix_articles_published_at_btree', 'uq_articles_urlhash_day']);
  // url_hash lookups (ingest upsert, test cleanup) use the unique index's leading column.
  assert.match(await plan(after, `select id from public.articles where url_hash = md5('17')`), /uq_articles_urlhash_day/);
  // newest-first reads use the ascending b-tree backward.
  assert.match(await plan(after, 'select id from public.articles order by published_at desc limit 20'),
    /Index Scan Backward using ix_articles_published_at_btree/);
});

await test('re-run is a no-op with the same verify row', async () => {
  const policiesBefore = (await after.query('select tablename, policyname, qual from pg_policies order by 1, 2')).rows;
  assert.deepEqual(verifyRow(await after.exec(M144)), EXPECT_PROD);
  assert.deepEqual((await after.query('select tablename, policyname, qual from pg_policies order by 1, 2')).rows, policiesBefore);
});

await test('other_rls_readers flags a role that would lose the read the TO public policy gave it', async () => {
  const db = await after.clone();
  await db.exec('create role reporting; grant select on public.executive_orders to reporting;');
  assert.equal(verifyRow(await db.exec(M144)).other_rls_readers, 1);
  await db.close();
});

await test('TEST shape: applies, converges to the same policies, skips pending_submissions; re-run', async () => {
  const testDb = await build(false);
  assert.deepEqual(verifyRow(await testDb.exec(M144)), EXPECT_TEST);
  assert.deepEqual(verifyRow(await testDb.exec(M144)), EXPECT_TEST);
  assert.deepEqual(await duplicatePolicies(testDb), []);
  for (const [name, sql] of Object.entries(READS)) {
    assert.deepEqual(await as(testDb, 'anon', sql), await as(before, 'anon', sql), name);
  }
  const shape = async (db) => (await db.query(`select tablename, policyname, roles::text, cmd, qual from pg_policies
    where tablename in ('executive_orders', 'political_entries') order by 1, 2`)).rows;
  assert.deepEqual(await shape(testDb), await shape(after));
  await testDb.close();
});

await before.close();
await after.close();
out(`advisor-cleanup-pglite: ${passed()} tests passed`);
