// Migration 147 (ADO-633: feed_compliance_rules on PROD, a rule for every feed) on PGlite (Postgres 17),
// on a PROD-shaped copy (no table) and a TEST-shaped copy (the table as TEST has it, one feed missing):
// PROD gets TEST's shape with service-role-only access, every feed (inactive ones too) gets the standard
// rule, TEST's table and rows are left as they were, and a re-run changes nothing.
// Skips (exit 0) when @electric-sql/pglite is missing (not a declared dependency).
// Run: node scripts/tests/feed-compliance-rules-pglite.test.mjs
import assert from 'node:assert/strict';
import { applyMigration, migration, pgliteOrSkip, testRunner } from './fixtures/pglite.mjs';

const out = (s) => process.stdout.write(`${s}\n`);
const PGlite = await pgliteOrSkip('feed-compliance-rules-pglite');
const { test, passed } = testRunner(out);

const M147 = migration('147_feed_compliance_rules_table.sql');

// Supabase's default grants on new public tables, so the migration's REVOKE has something to remove.
const base = String.raw`
create role anon; create role authenticated; create role service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
create table public.feed_registry(id bigint primary key, feed_name text, source_name text, is_active boolean not null default true);
insert into public.feed_registry values
  (1, 'Feed One', 'Source One', true),
  (2, 'Feed Two', 'Source Two', true),
  (3, 'Old Feed', 'Old Source', false);
`;

// TEST's table as read from its catalog on November 29, 2026 (the RSS v2 deployment script's CREATE plus
// migration 024's extra foreign key), with its service-role-only grants. Feed 2 has no row (like 177).
const testTable = String.raw`
create table public.feed_compliance_rules (
  feed_id bigint primary key references public.feed_registry(id) on delete cascade,
  source_name text,
  allow_full_text boolean not null default false,
  max_chars integer not null default 1200,
  notes text);
alter table public.feed_compliance_rules add constraint fk_feed_compliance_rules_feed
  foreign key (feed_id) references public.feed_registry(id) on delete cascade;
comment on table public.feed_compliance_rules is 'TEST comment';
revoke all on public.feed_compliance_rules from anon, authenticated;
insert into public.feed_compliance_rules values
  (1, 'Custom Name', false, 3000, 'hand-set rule'),
  (3, 'Old Source', false, 5000, 'existing');
`;

const build = async (extraSql = '') => {
  const db = new PGlite();
  await db.exec(base + extraSql);
  return db;
};
const apply = (db) => applyMigration(db, M147, 'feeds_without_rule');
const rules = async (db) => (await db.query(
  'select feed_id::int, source_name, allow_full_text, max_chars, notes from public.feed_compliance_rules order by feed_id')).rows;
const shape = async (db) => ({
  columns: (await db.query(`select column_name, data_type, is_nullable, column_default from information_schema.columns
    where table_schema = 'public' and table_name = 'feed_compliance_rules' order by ordinal_position`)).rows,
  constraints: (await db.query(`select contype, pg_get_constraintdef(oid) as def from pg_constraint
    where conrelid = 'public.feed_compliance_rules'::regclass order by contype, conname`)).rows,
});
const tableComment = async (db) =>
  (await db.query(`select obj_description('public.feed_compliance_rules'::regclass, 'pg_class') as c`)).rows[0].c;

const BACKFILL_NOTE = '5K char excerpt cap (ADO-633 backfill, migration 147)';
const EXPECT = (rows) => ({ feeds_without_rule: 0, rule_rows: rows, shape_ok: true, rls_enabled: false,
  anon_access: false, authenticated_access: false, service_role_access: true });

const prod = await build();
const prodFirst = await apply(prod);
const testDb = await build(testTable);
const testBefore = await shape(testDb);
const testFirst = await apply(testDb);

await test('PROD: table created; verify row as the EXPECT line says', async () => {
  assert.deepEqual(prodFirst.verify, EXPECT(3));
  assert.ok(prodFirst.notices.includes('feed_compliance_rules created'), prodFirst.notices.join(' | '));
  assert.equal((await prod.query('show lock_timeout')).rows[0].lock_timeout, '0', 'SET LOCAL ends with the transaction');
});

await test("PROD: same columns, defaults and keys as TEST's table (minus the duplicate foreign key)", async () => {
  const p = await shape(prod);
  assert.deepEqual(p.columns, testBefore.columns);
  assert.deepEqual(p.constraints, [
    { contype: 'f', def: 'FOREIGN KEY (feed_id) REFERENCES feed_registry(id) ON DELETE CASCADE' },
    { contype: 'p', def: 'PRIMARY KEY (feed_id)' },
  ]);
  assert.match(await tableComment(prod), /^Per-feed content usage rules for copyright compliance/);
});

await test('PROD: every feed, inactive included, has the standard rule', async () => {
  assert.deepEqual(await rules(prod), [
    { feed_id: 1, source_name: 'Source One', allow_full_text: false, max_chars: 5000, notes: BACKFILL_NOTE },
    { feed_id: 2, source_name: 'Source Two', allow_full_text: false, max_chars: 5000, notes: BACKFILL_NOTE },
    { feed_id: 3, source_name: 'Old Source', allow_full_text: false, max_chars: 5000, notes: BACKFILL_NOTE },
  ]);
});

// Checked on the ACL itself, not only through the migration's own verify row.
await test("PROD: anon and authenticated lose Supabase's default grants; service_role keeps all", async () => {
  const acl = (await prod.query(`select relacl::text as acl from pg_class where oid = 'public.feed_compliance_rules'::regclass`)).rows[0].acl;
  assert.doesNotMatch(acl, /anon=|authenticated=/);
  assert.match(acl, /service_role=arwdDxtm\//);
});

await test('TEST: table left as it was; only the feed without a row gets one', async () => {
  assert.deepEqual(testFirst.verify, EXPECT(3));
  assert.ok(testFirst.notices.includes('feed_compliance_rules already exists - kept as is'), testFirst.notices.join(' | '));
  assert.deepEqual(await shape(testDb), testBefore, 'columns and both foreign keys kept');
  assert.equal(await tableComment(testDb), 'TEST comment');
  assert.deepEqual(await rules(testDb), [
    { feed_id: 1, source_name: 'Custom Name', allow_full_text: false, max_chars: 3000, notes: 'hand-set rule' },
    { feed_id: 2, source_name: 'Source Two', allow_full_text: false, max_chars: 5000, notes: BACKFILL_NOTE },
    { feed_id: 3, source_name: 'Old Source', allow_full_text: false, max_chars: 5000, notes: 'existing' },
  ]);
});

for (const [env, db] of [['PROD', prod], ['TEST', testDb]]) {
  await test(`${env}: re-run inserts nothing and gives the same verify row`, async () => {
    const before = await rules(db);
    const again = await apply(db);
    assert.deepEqual(again.verify, EXPECT(3));
    assert.ok(again.notices.includes('feed_compliance_rules already exists - kept as is'));
    assert.deepEqual(await rules(db), before);
  });
}

// The table is kept wherever it exists, so the verify row must catch a drifted one.
const DROP_FKS = `alter table public.feed_compliance_rules drop constraint feed_compliance_rules_feed_id_fkey,
                                                    drop constraint fk_feed_compliance_rules_feed;`;
const FK = 'foreign key (feed_id) references public.feed_registry';
const DRIFTS = {
  'a foreign key to the wrong column': `${DROP_FKS} alter table public.feed_compliance_rules add ${FK}(alternate_id) on delete cascade;`,
  'a wrong foreign key next to the right ones': `alter table public.feed_compliance_rules add ${FK}(alternate_id) on delete cascade;`,
  'a foreign key that is NOT VALID': `${DROP_FKS} alter table public.feed_compliance_rules add ${FK}(id) on delete cascade not valid;`,
  'a foreign key with ON DELETE RESTRICT': `${DROP_FKS} alter table public.feed_compliance_rules add ${FK}(id) on delete restrict;`,
  'a foreign key with ON UPDATE CASCADE': `${DROP_FKS} alter table public.feed_compliance_rules add ${FK}(id) on delete cascade on update cascade;`,
  'no foreign key': DROP_FKS,
};
for (const [drift, sql] of Object.entries(DRIFTS)) {
  await test(`TEST with ${drift}: shape_ok = false`, async () => {
    const db = await testDb.clone();
    await db.exec(`alter table public.feed_registry add column alternate_id bigint unique;
                   update public.feed_registry set alternate_id = id; ${sql}`);
    assert.equal((await apply(db)).verify.shape_ok, false);
    await db.close();
  });
}

await test('PROD: a feed added later gets its rule on a re-run; deleting a feed deletes its rule', async () => {
  await prod.exec(`insert into public.feed_registry values (4, 'New Feed', 'New Source', true)`);
  assert.deepEqual((await apply(prod)).verify, EXPECT(4));
  await prod.exec('delete from public.feed_registry where id = 3');
  assert.deepEqual((await rules(prod)).map((r) => r.feed_id), [1, 2, 4]);
});

await prod.close();
await testDb.close();

out(`feed-compliance-rules-pglite: ${passed()} tests passed`);
