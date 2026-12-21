// ADO-636: a merge carries the front to the surviving story, an unmerge puts it back, and the one-time
// clean-up does the same for merges from before. Runs the whole migration 149 on PGlite.
// SKIPS (exit 0) when @electric-sql/pglite is missing (not a declared dependency).
// Run: node scripts/tests/merge-front-pglite.test.mjs
import assert from 'node:assert/strict';
import { applyMigration, as, migration, pgliteOrSkip, testRunner } from './fixtures/pglite.mjs';

const { test, passed } = testRunner((line) => process.stdout.write(`${line}\n`));
const PGlite = await pgliteOrSkip('merge-front-pglite');
const { vector } = await import('@electric-sql/pglite/vector');

const M105 = migration('105_unmerge_story.sql');
const RECOMPUTE = M105.slice(M105.indexOf('CREATE OR REPLACE FUNCTION public.recompute_story_from_members'), M105.indexOf('COMMENT ON FUNCTION public.recompute_story_from_members'));
const M149 = migration('149_merge_carries_front.sql');

// PROD shape (December 21, 2026), trimmed to what these functions use
const SCHEMA = `
create extension vector; create role anon; create role authenticated; create role service_role;
create table stories(id bigint primary key, status text default 'active', primary_headline text, merged_into_story_id bigint,
  first_seen_at timestamptz default now(), last_updated_at timestamptz default now(), latest_article_published_at timestamptz,
  centroid_embedding_v1 vector(3), entity_counter jsonb, top_entities text[], topic_slugs text[], source_count int);
create table articles(id text primary key, embedding_v1 vector(3), published_at timestamptz default now(), entities jsonb);
create table article_story(article_id text primary key references articles(id), story_id bigint references stories(id));
create table judge_run_merge_count(run_id text primary key, merge_count int, updated_at timestamptz);
create table story_merge_audit(id bigint generated always as identity primary key, merged_at timestamptz not null default now(),
  run_id text, loser_id bigint not null, survivor_id bigint not null, loser_article_ids text[] not null, unmerged_at timestamptz);
create table clustering_judge_log(source text, story_id_a bigint, story_id_b bigint, headline_a text, headline_b text,
  verdict text, rationale text, merged boolean, dry_run boolean, run_id text);
create table events(id bigint primary key, name text);
create table event_updates(id bigint primary key, event_id bigint not null references events(id) on delete cascade, unique (id, event_id));
grant select on stories to service_role;
create table story_event(story_id bigint primary key references stories(id) on delete cascade,
  event_id bigint not null references events(id) on delete cascade, event_update_id bigint references event_updates(id) on delete set null,
  assigned_by text not null check (assigned_by in ('agent','human')), confidence numeric, assigned_at timestamptz not null default now(),
  reassigned_at timestamptz, reassigned_from_event_id bigint references events(id) on delete set null, note text,
  constraint story_event_update_same_event_fkey foreign key (event_update_id, event_id) references event_updates(id, event_id));
grant insert, select on story_event to service_role;
insert into events values (1, 'Iran'), (2, 'Tariffs'), (3, 'Epstein');
insert into event_updates values (11, 1);`;

/** A database with stories 1 to 5, one article each. Every test gets its own. */
async function database({ migrated = true } = {}) {
  const db = new PGlite({ extensions: { vector } });
  await db.exec(SCHEMA);
  await db.exec(RECOMPUTE);
  await db.exec(`insert into stories(id, primary_headline) select n, 'Story ' || n from generate_series(1, 5) n;
    insert into articles(id, embedding_v1) select 'a' || n, '[1,2,3]' from generate_series(1, 5) n;
    insert into article_story select 'a' || n, n from generate_series(1, 5) n;`);
  if (migrated) await applyMigration(db, M149, 'merged_stories_with_front');
  return db;
}
const file = (db, story, event, more = '') => db.exec(`insert into story_event(story_id, event_id, assigned_by, confidence, note, assigned_at) values (${story}, ${event}, 'agent', 0.8, 'why ${story}', now() - interval '${story} days'); ${more}`);
const fronts = async (db) => Object.fromEntries((await db.query('select story_id, event_id from story_event order by story_id')).rows.map((r) => [r.story_id, r.event_id]));
const row = async (db, story) => (await db.query('select * from story_event where story_id = $1', [story])).rows[0];
let runs = 0;
const call = async (db, sql) => { const [{ answer }] = await as(db, 'service_role', `select ${sql} as answer`); return answer; };
const merge = async (db, loser, survivor) => { const answer = await call(db, `merge_stories(${loser}, ${survivor}, 'run-${++runs}')`); assert.equal(answer.ok, true, JSON.stringify(answer)); return answer; };
const unmerge = async (db, loser) => { const answer = await call(db, `unmerge_story(${loser}, 'run-${++runs}')`); assert.equal(answer.ok, true, JSON.stringify(answer)); return answer; };

await test('the survivor has no front: it takes the loser\'s, unchanged, and unmerge gives it back', async () => {
  const db = await database();
  await file(db, 1, 1, `update story_event set event_update_id = 11, assigned_by = 'human', reassigned_at = now(), reassigned_from_event_id = 2 where story_id = 1;`);
  const before = await row(db, 1);
  assert.equal((await merge(db, 1, 2)).front, 'moved');
  assert.deepEqual(await row(db, 2), { ...before, story_id: 2, via_merge_id: 1 });
  assert.equal(await row(db, 1), undefined);
  await unmerge(db, 1);
  assert.deepEqual(await row(db, 1), before);
  assert.deepEqual(await fronts(db), { 1: 1 });
});

await test('two different fronts: the survivor\'s wins, the dropped one is logged and comes back on unmerge', async () => {
  const db = await database();
  await file(db, 1, 1); await file(db, 2, 2);
  const before = [await row(db, 1), await row(db, 2)];
  assert.equal((await merge(db, 1, 2)).front, 'dropped');
  assert.deepEqual(await fronts(db), { 2: 2 });
  const { rows: [audit] } = await db.query('select loser_front, loser_front_result from story_merge_audit');
  assert.deepEqual([audit.loser_front.event_id, audit.loser_front.note, audit.loser_front_result], [1, 'why 1', 'dropped']);
  await unmerge(db, 1);
  assert.deepEqual([await row(db, 1), await row(db, 2)], before);
});

await test('the same front on both, and no front at all', async () => {
  const db = await database();
  await file(db, 1, 1); await file(db, 2, 1);
  assert.equal((await merge(db, 1, 2)).front, 'same_front');
  assert.deepEqual(await fronts(db), { 2: 1 });
  assert.equal((await merge(db, 3, 2)).front, null);
  await unmerge(db, 3); await unmerge(db, 1);
  assert.deepEqual(await fronts(db), { 1: 1, 2: 1 });
});

await test('someone filed the survivor elsewhere after the merge: unmerge leaves that alone', async () => {
  const db = await database();
  await file(db, 1, 1);
  await merge(db, 1, 2);
  await db.exec('update story_event set event_id = 2, reassigned_at = now(), reassigned_from_event_id = 1 where story_id = 2');
  await unmerge(db, 1);
  assert.deepEqual(await fronts(db), { 1: 1, 2: 2 });
});

await test('two stories brought a front: undoing the first leaves the survivor on the second', async () => {
  const db = await database();
  await file(db, 1, 1); await file(db, 3, 1); await file(db, 4, 2);
  await merge(db, 1, 2); await merge(db, 3, 2); await merge(db, 4, 2);
  await unmerge(db, 1);
  assert.deepEqual(await fronts(db), { 1: 1, 2: 1 });
  await unmerge(db, 3);
  assert.deepEqual(await fronts(db), { 1: 1, 2: 2, 3: 1 });
  await unmerge(db, 4);
  assert.deepEqual(await fronts(db), { 1: 1, 3: 1, 4: 2 });
});

await test('a chain (1 into 2, 2 into 3) carries the front to the end, and back', async () => {
  const db = await database();
  await file(db, 1, 1);
  await merge(db, 1, 2); await merge(db, 2, 3);
  assert.deepEqual(await fronts(db), { 3: 1 });
  await unmerge(db, 2);
  assert.deepEqual(await fronts(db), { 2: 1 });
  await unmerge(db, 1);
  assert.deepEqual(await fronts(db), { 1: 1 });
});

await test('the front or its update was deleted since the merge: unmerge still works', async () => {
  const db = await database();
  await file(db, 1, 1, 'update story_event set event_update_id = 11, reassigned_from_event_id = 3 where story_id = 1;');
  await merge(db, 1, 2);
  await db.exec('delete from event_updates where id = 11; delete from events where id = 3;');
  await unmerge(db, 1);
  const restored = await row(db, 1);
  assert.deepEqual([restored.event_id, restored.event_update_id, restored.reassigned_from_event_id], [1, null, null]);
  await merge(db, 1, 2);
  await db.exec('delete from events where id = 1');
  await unmerge(db, 1);
  assert.deepEqual(await fronts(db), {});
});

await test('a refused merge and a merge that was already done change no front', async () => {
  const db = await database();
  await file(db, 1, 1);
  assert.equal((await call(db, `merge_stories(1, 99, 'run-x')`)).ok, false);
  assert.deepEqual(await fronts(db), { 1: 1 });
  await merge(db, 1, 2);
  assert.equal((await merge(db, 1, 2)).skipped, true);
  assert.deepEqual(await fronts(db), { 2: 1 });
});

await test('clean-up of older merges: move, same front, conflict, chain and a merge without a snapshot; a second run changes nothing', async () => {
  const db = await database({ migrated: false });
  await db.exec(`insert into stories(id) select n from generate_series(6, 12) n;
    update stories set status = 'merged_into', merged_into_story_id = v.target from (values (1, 2), (3, 4), (5, 6), (7, 8), (8, 9), (10, 11)) v(loser, target) where id = v.loser;
    insert into story_merge_audit(merged_at, loser_id, survivor_id, loser_article_ids) values
      (now() - interval '1 day', 8, 9, '{}'), (now() - interval '9 days', 1, 2, '{}'), (now() - interval '8 days', 3, 4, '{}'), (now() - interval '7 days', 5, 6, '{}'), (now() - interval '6 days', 7, 8, '{}');`);
  for (const [story, event] of [[1, 1], [3, 1], [4, 1], [5, 1], [6, 2], [7, 3], [10, 2]]) await file(db, story, event);
  const first = await applyMigration(db, M149, 'merged_stories_with_front');
  assert.equal(Number(first.verify.merged_stories_with_front), 0);
  const expected = { 2: 1, 4: 1, 6: 2, 9: 3, 11: 2 };
  assert.deepEqual(await fronts(db), expected);
  await applyMigration(db, M149, 'merged_stories_with_front');
  assert.deepEqual(await fronts(db), expected);
  await unmerge(db, 5);
  assert.deepEqual(await fronts(db), { ...expected, 5: 1 });
});

await test('clean-up: a chain without any snapshot (12 into 11, 11 into 10) ends at the live story', async () => {
  const db = await database({ migrated: false });
  await db.exec(`insert into stories(id) select n from generate_series(10, 12) n;
    update stories set status = 'merged_into', merged_into_story_id = id - 1 where id in (11, 12);`);
  await file(db, 12, 1);
  await applyMigration(db, M149, 'merged_stories_with_front');
  assert.deepEqual(await fronts(db), { 10: 1 });
});

await test('the inherited front was removed and another merge brought one filed at the same second: each story gets its own back', async () => {
  const db = await database();
  await db.exec("insert into story_event(story_id, event_id, assigned_by) values (1, 1, 'agent'), (3, 2, 'agent')");
  await merge(db, 1, 2);
  await db.exec('delete from story_event where story_id = 2');
  await merge(db, 3, 2);
  await unmerge(db, 1);
  assert.deepEqual(await fronts(db), { 1: 1, 2: 2 });
  await unmerge(db, 3);
  assert.deepEqual(await fronts(db), { 1: 1, 3: 2 });
});

await test('a link to an update, or a combined front, that the survivor got since goes back with the loser', async () => {
  const db = await database();
  await file(db, 1, 1);
  await merge(db, 1, 2);
  await db.exec('update story_event set event_update_id = 11 where story_id = 2');
  await unmerge(db, 1);
  assert.equal((await row(db, 1)).event_update_id, 11);
  await merge(db, 1, 2);
  await db.exec('update story_event set event_update_id = null, event_id = 3 where story_id = 2'); // as ADO-610 combined fronts
  await unmerge(db, 1);
  assert.deepEqual(await fronts(db), { 1: 3 });
});

await test('the agent files a story that was just merged away: refused without an error, other stories go through', async () => {
  const db = await database();
  await file(db, 1, 1);
  await merge(db, 1, 2);
  const rows = await as(db, 'service_role', `insert into story_event(story_id, event_id, assigned_by) values (1, 3, 'agent'), (4, 3, 'agent') returning story_id`);
  assert.deepEqual(rows.map((r) => Number(r.story_id)), [4]);
  assert.deepEqual(await fronts(db), { 2: 1, 4: 3 });
  await unmerge(db, 1);
  await db.exec(`delete from story_event where story_id = 1; insert into story_event(story_id, event_id, assigned_by) values (1, 3, 'human')`);
  assert.deepEqual(await fronts(db), { 1: 3, 4: 3 }, 'a restored story can be filed again');
});

await test('a row that is on a merged story anyway never replaces its snapshot', async () => {
  const db = await database();
  const stray = () => db.exec('alter table story_event disable trigger user; insert into story_event(story_id, event_id, assigned_by) values (1, 3, \'agent\'); alter table story_event enable trigger user;');
  await file(db, 1, 1);
  await merge(db, 1, 2);
  await stray();
  await applyMigration(db, M149, 'merged_stories_with_front');
  assert.deepEqual(await fronts(db), { 2: 1 });
  await stray();
  await unmerge(db, 1);
  assert.deepEqual(await fronts(db), { 1: 1 });
});

await test('the next front in line was deleted: the one after it takes over', async () => {
  const db = await database();
  await file(db, 1, 1); await file(db, 3, 2); await file(db, 4, 3);
  await merge(db, 1, 2); await merge(db, 3, 2); await merge(db, 4, 2);
  await db.exec('delete from events where id = 2');
  await unmerge(db, 1);
  assert.deepEqual(await fronts(db), { 1: 1, 2: 3 });
});

await test('both functions lock story_event before they lock a story, so they cannot deadlock with the front writers', () => {
  for (const name of ['merge_stories', 'unmerge_story']) {
    const body = M149.slice(M149.indexOf(`FUNCTION public.${name}(`) >= 0 ? M149.indexOf(`FUNCTION public.${name}(`) : M149.indexOf(`FUNCTION ${name}(`));
    const lock = body.indexOf('LOCK TABLE story_event IN EXCLUSIVE MODE');
    assert.ok(lock > 0 && lock < body.indexOf('FOR UPDATE;'), name);
  }
});

await test('nobody can call the helpers directly, and only service_role can merge', async () => {
  const db = await database();
  const { rows } = await db.query(`select r.rolname, p.proname, has_function_privilege(r.rolname, p.oid, 'execute') as allowed
    from pg_proc p cross join pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role')
     and p.proname in ('merge_story_front', 'restore_story_front', 'unmerge_story_front', 'skip_front_for_merged_story')`);
  assert.equal(rows.length, 12);
  assert.ok(rows.every((r) => !r.allowed), JSON.stringify(rows.filter((r) => r.allowed)));
});

process.stdout.write(`merge-front-pglite: ${passed()} passed\n`);
