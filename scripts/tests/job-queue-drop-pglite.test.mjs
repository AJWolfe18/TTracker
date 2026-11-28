// Migration 145 (ADO-653: drop the retired job queue) on PGlite (Postgres 17), on PROD-shaped and
// TEST-shaped copies: the article upsert writes the same articles and no jobs, the queue and its
// functions are gone, unrelated objects stay, a re-run is a no-op, and anything still using the queue
// stops the migration with nothing changed.
// Skips (exit 0) when @electric-sql/pglite is missing (not a declared dependency).
// Run: node scripts/tests/job-queue-drop-pglite.test.mjs
import assert from 'node:assert/strict';
import { migration, pgliteOrSkip, testRunner } from './fixtures/pglite.mjs';

const out = (s) => process.stdout.write(`${s}\n`);
const PGlite = await pgliteOrSkip('job-queue-drop-pglite');
const { pgcrypto } = await import('@electric-sql/pglite/contrib/pgcrypto');
const { test, passed } = testRunner(out);

const M145 = migration('145_drop_job_queue.sql');
// The upsert bodies live today: PROD = migration 130's inner CREATE, TEST = migration 032's CREATE
// (plus the search_path migration 052 gave it); TEST's unused 14-arg overload = migration 031's.
const M130 = migration('130_upsert_article_store_feed_id_metadata.sql');
const PROD_UPSERT = M130.slice(M130.indexOf('EXECUTE $fn$') + 'EXECUTE $fn$'.length, M130.indexOf('$fn$;'));
const createIn = (file) => {
  const text = migration(file);
  const start = text.indexOf('CREATE OR REPLACE FUNCTION public.upsert_article_and_enqueue_jobs');
  return text.slice(start, text.indexOf('$$;', start) + 3);
};
const TEST_UPSERT = `${createIn('032_fix_digest_migration_028.sql')}
ALTER FUNCTION public.upsert_article_and_enqueue_jobs(text,text,text,timestamptz,text,text,text,text,boolean,jsonb)
  SET search_path = pg_catalog, public, extensions;`;
const TEST_UPSERT_14 = createIn('031_fix_digest_schema_qualification.sql');

const DEAD = ['claim_and_start_job', 'claim_next_job', 'cleanup_old_jobs', 'count_runnable_fetch_jobs',
  'diagnose_job_queue', 'enqueue_fetch_job', 'enqueue_job', 'finish_job', 'list_runnable_fetch_jobs',
  'reset_failed_jobs', 'reset_stuck_jobs', '_job_queue_sync_feed_id', 'job_queue_sync_legacy_type',
  'trigger_enqueue_clustering', 'enqueue_clustering_job'];

// Signatures as listed on each environment (pg_proc, November 28, 2026); bodies are stand-ins that read
// the queue. claim_* return a job_queue row, like the real ones, so the table cannot be dropped first.
const deadRpcs = ({ prod }) => [
  'claim_and_start_job(p_job_type text, p_stale integer default 5) returns public.job_queue',
  'claim_next_job(p_job_type text) returns public.job_queue',
  'cleanup_old_jobs() returns bigint',
  'count_runnable_fetch_jobs() returns bigint',
  'diagnose_job_queue() returns bigint',
  'finish_job(p_id bigint, p_status text, p_result jsonb, p_error text) returns bigint',
  'list_runnable_fetch_jobs() returns bigint',
  'reset_failed_jobs(p_type text, p_max integer) returns bigint',
  'reset_stuck_jobs() returns bigint',
  ...(prod
    ? ['enqueue_fetch_job(p_type text, p_payload jsonb, p_hash text) returns bigint',
       'enqueue_job(p_type text, p_payload jsonb, p_delay integer) returns bigint',
       'reset_stuck_jobs(p_minutes integer) returns bigint']
    : ['enqueue_fetch_job(p_feed_id bigint, p_type text, p_payload jsonb, p_run_at timestamptz, p_hash text) returns bigint',
       'enqueue_fetch_job(p_type text, p_payload jsonb) returns bigint']),
].map((sig) => {
  const returnsRow = sig.endsWith('public.job_queue');
  return `create function public.${sig} language sql as $$ select ${returnsRow ? '*' : 'count(*)'} from public.job_queue ${returnsRow ? 'limit 1' : ''} $$;`;
}).join('\n');

const schema = ({ prod }) => String.raw`
create role anon; create role authenticated; create role service_role;
create schema extensions;
create extension pgcrypto with schema extensions;
create schema admin;

create table public.articles(
  id text primary key, url text, url_hash text, title text, source_name text, source_domain text,
  published_at timestamptz,
  ${prod ? 'published_date date,' : `published_date date generated always as ((published_at at time zone 'UTC')::date) stored,`}
  excerpt text, content text, content_type text default 'news_report', opinion_flag boolean default false,
  feed_id ${prod ? 'text' : 'bigint'}, metadata jsonb default '{}'::jsonb,
  created_at timestamptz, updated_at timestamptz,
  unique (url_hash, published_date));

create table public.job_queue(
  id bigserial primary key, job_type text, type text, payload jsonb, run_at timestamptz, status text,
  ${prod ? 'payload_hash text generated always as (md5(payload::text)) stored,' : 'payload_hash text,'}
  processed_at timestamptz, feed_id bigint, created_at timestamptz default now(), updated_at timestamptz,
  unique (job_type, payload_hash));
${prod ? '' : 'create unique index ux_job_queue_payload_hash_active on public.job_queue(payload_hash) where processed_at is null;'}

-- A shared trigger function the queue used: it must survive.
create table public.feed_registry(id bigint primary key, updated_at timestamptz);
create function public.set_updated_at() returns trigger language plpgsql as $$ begin new.updated_at := now(); return new; end $$;
create trigger trg_job_queue_set_updated_at before update on public.job_queue for each row execute function public.set_updated_at();
create trigger trg_feed_registry_set_updated_at before update on public.feed_registry for each row execute function public.set_updated_at();
-- An unrelated function: it must survive.
create function public.count_articles() returns bigint language sql as $$ select count(*) from public.articles $$;

${deadRpcs({ prod })}

${prod ? `${PROD_UPSERT};` : `${TEST_UPSERT}\n${TEST_UPSERT_14}`}
revoke all on function public.upsert_article_and_enqueue_jobs(text,text,text,timestamptz,text,text,text,text,boolean,jsonb) from public;
grant execute on function public.upsert_article_and_enqueue_jobs(text,text,text,timestamptz,text,text,text,text,boolean,jsonb) to service_role;

${prod ? '' : String.raw`
create function public._job_queue_sync_feed_id() returns trigger language plpgsql as $$
begin if new.feed_id is null and new.payload ? 'feed_id' then new.feed_id := (new.payload->>'feed_id')::bigint; end if; return new; end $$;
create function public.job_queue_sync_legacy_type() returns trigger language plpgsql as $$
begin new.type := coalesce(new.type, new.job_type); new.job_type := coalesce(new.job_type, new.type); return new; end $$;
create trigger trg_job_queue_sync_feed_id before insert or update on public.job_queue for each row execute function public._job_queue_sync_feed_id();
create trigger trg_job_queue_sync_legacy before insert or update on public.job_queue for each row execute function public.job_queue_sync_legacy_type();
create function public.trigger_enqueue_clustering() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    insert into job_queue (job_type, payload, status, run_at)
    values ('story.cluster', jsonb_build_object('article_id', new.id), 'pending', now())
    on conflict (job_type, payload_hash) do nothing;
  end if;
  return new;
end $$;
create trigger trigger_enqueue_clustering after insert on public.articles for each row execute function public.trigger_enqueue_clustering();
create function public.enqueue_clustering_job() returns trigger language plpgsql as $$
begin insert into job_queue (job_type, payload, status) values ('story.cluster', jsonb_build_object('article_id', new.id), 'pending'); return new; end $$;
create view admin.feed_activity_hints as
  select f.id as feed_id, max(j.processed_at) as last_run_at
    from public.feed_registry f left join public.job_queue j on j.feed_id = f.id group by f.id;`}
`;

const build = async (prod) => {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(schema({ prod }));
  return db;
};
const one = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];
const verifyRow = (results) => results.find((r) => r.fields[0]?.name === 'job_queue_exists')?.rows[0];
const apply = async (db) => {
  const notices = [];
  const results = await db.exec(M145, { onNotice: (n) => notices.push(n.message) });
  return { notices, verify: verifyRow(results) };
};
// Runs the migration where it must fail; returns the error message and leaves the session usable.
const applyFails = async (db) => {
  try { await db.exec(M145); } catch (e) { await db.exec('ROLLBACK'); return e.message; }
  assert.fail('migration 145 should have failed');
};

const EXPECT = {
  job_queue_exists: false, feed_activity_hints_exists: false, dead_functions_left: 0,
  functions_mentioning_job_queue: 0, articles_enqueue_trigger: false, upsert_overloads: 1,
};

// The upserts fetch_feed.js sends: new articles, a re-fetch, a second feed with the same URL.
const UPSERTS = [
  ['https://x.test/1', 'First', 'body '.repeat(300), '9', { author: 'A' }],
  ['https://x.test/2', 'Second', 'short', '4', {}],
  ['https://x.test/1', 'First, updated', 'body', '9', { author: 'A' }],
  ['https://x.test/1', 'First', 'body', '21', { author: 'B' }],
];
const runUpserts = async (db) => {
  const results = [];
  for (const [url, title, content, feedId, metadata] of UPSERTS) {
    results.push((await one(db,
      `select public.upsert_article_and_enqueue_jobs($1, $2, $3, '2026-11-28T12:00:00Z'::timestamptz, $4, 'Src', 'x.test',
         'news_report', false, $5::jsonb) as r`, [url, title, content, feedId, JSON.stringify(metadata)])).r);
  }
  return results;
};
const articles = async (db) => (await db.query(`select url, url_hash, title, source_name, source_domain, published_at,
  published_date, excerpt, content, content_type, opinion_flag, feed_id, metadata from public.articles order by url`)).rows;

for (const prod of [true, false]) {
  const env = prod ? 'PROD' : 'TEST';
  const before = await build(prod);
  const after = await before.clone();
  const first = await apply(after);

  await test(`${env}: verify row; the upsert's body is replaced, not skipped`, async () => {
    assert.deepEqual(first.verify, EXPECT);
    assert.ok(first.notices.some((n) => n.includes(`(${env}, migration ${prod ? '130' : '032'} body) no longer writes jobs`)), first.notices.join(' | '));
    assert.equal((await one(after, 'show lock_timeout')).lock_timeout, '0');
    assert.equal((await one(after, 'select txid_current_if_assigned() as x')).x, null);
  });

  await test(`${env}: the upsert writes the same articles as before, returns {article_id, is_new}, no jobs`, async () => {
    const was = await runUpserts(before);
    assert.ok((await one(before, 'select count(*)::int as n from public.job_queue')).n > 0, 'jobs were written before 145');
    const now = await runUpserts(after);
    assert.deepEqual(await articles(after), await articles(before));
    assert.deepEqual(now.map((r) => r.is_new), was.map((r) => r.is_new));
    assert.deepEqual(now.map((r) => r.is_new), [true, true, false, false]);
    for (const r of now) assert.deepEqual(Object.keys(r).sort(), ['article_id', 'is_new']);
  });

  await test(`${env}: grants, SECURITY DEFINER and search_path kept; unrelated objects kept`, async () => {
    const fn = `'public.upsert_article_and_enqueue_jobs(text,text,text,timestamptz,text,text,text,text,boolean,jsonb)'::regprocedure`;
    const shape = `select prosecdef, proconfig, has_function_privilege('anon', ${fn}, 'execute') as anon,
      has_function_privilege('service_role', ${fn}, 'execute') as svc from pg_proc where oid = ${fn}`;
    assert.deepEqual(await one(after, shape), await one(before, shape));
    assert.deepEqual(await one(after, shape), { prosecdef: true, proconfig: ['search_path=pg_catalog, public, extensions'], anon: false, svc: true });
    assert.equal((await one(after, 'select public.count_articles()::int as n')).n, 2);
    await after.exec('insert into public.feed_registry values (1, null); update public.feed_registry set id = 1;');
    assert.ok((await one(after, 'select updated_at from public.feed_registry')).updated_at, 'set_updated_at still fires');
    const left = (await after.query(`select proname from pg_proc where pronamespace = 'public'::regnamespace order by 1`)).rows.map((r) => r.proname);
    assert.deepEqual(left, ['count_articles', 'set_updated_at', 'upsert_article_and_enqueue_jobs']);
  });

  await test(`${env}: re-run is a no-op with the same verify row`, async () => {
    const again = await apply(after);
    assert.deepEqual(again.verify, EXPECT);
    assert.ok(again.notices.some((n) => n.includes('already writes no jobs - skipped')), again.notices.join(' | '));
    assert.deepEqual((await runUpserts(after)).map((r) => r.is_new), [false, false, false, false]);
  });

  await test(`${env}: another function still using the queue stops the migration, nothing changed`, async () => {
    const db = await before.clone();
    await db.exec('create function public.jobs_report() returns bigint language sql as $$ select count(*) from public.job_queue $$;');
    assert.match(await applyFails(db), /still mention job_queue: jobs_report\(\) - nothing dropped/);
    assert.ok((await one(db, `select to_regclass('public.job_queue') is not null as x`)).x, 'job_queue kept');
    assert.match((await one(db, `select prosrc from pg_proc where proname = 'upsert_article_and_enqueue_jobs' limit 1`)).prosrc, /job_queue/,
      'upsert left as it was');
    await db.close();
  });

  await test(`${env}: a view on the queue (no CASCADE) stops the migration, nothing changed`, async () => {
    const db = await before.clone();
    await db.exec('create view public.pending_jobs as select id from public.job_queue;');
    assert.match(await applyFails(db), /depend/);
    assert.equal((await one(db, `select count(*)::int as n from pg_proc where proname = any ($1)`, [DEAD])).n > 0, true);
    await db.close();
  });

  await before.close();
  await after.close();
}

await test('an upsert body the migration does not know, still writing jobs, stops it', async () => {
  const db = await build(true);
  await db.exec(String.raw`
create or replace function public.upsert_article_and_enqueue_jobs(p_url text, p_title text, p_content text, p_published_at timestamptz, p_feed_id text, p_source_name text, p_source_domain text, p_content_type text default 'news_report', p_is_opinion boolean default false, p_metadata jsonb default '{}'::jsonb)
returns jsonb language plpgsql as $$ begin insert into public.job_queue(job_type) values ('x'); return '{}'::jsonb; end $$;`);
  assert.match(await applyFails(db), /unknown version that still writes jobs - nothing changed/);
  assert.ok((await one(db, `select to_regclass('public.job_queue') is not null as x`)).x);
  await db.close();
});

out(`job-queue-drop-pglite: ${passed()} tests passed`);
