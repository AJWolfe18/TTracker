// Migration 148 (ADO-263: pardons data quality) on PGlite (Postgres 17), on top of the real
// migrations 056 (pardons table), 061 (uq_pardons_action) and 132 (recheck RPC), with PROD-shaped and
// TEST-shaped rows (same DOJ source_keys, different ids). Checks: the companies become
// 'organization' and nothing else does, districts get the court name, updated_at is untouched, the
// recheck still returns companies, new slugs are capped, the CHECKs hold, a re-run is a no-op, and
// the final check matches the EXPECT line.
// Skips (exit 0) when @electric-sql/pglite is missing (not a declared dependency).
// Run: node scripts/tests/pardons-data-quality-pglite.test.mjs
import assert from 'node:assert/strict';
import { migration, pgliteOrSkip, testRunner } from './fixtures/pglite.mjs';

const out = (s) => process.stdout.write(`${s}\n`);
const PGlite = await pgliteOrSkip('pardons-data-quality-pglite');
const { test, passed } = testRunner(out);

const M148 = migration('148_pardons_data_quality.sql');
const BASE = `
create role anon; create role authenticated; create role service_role;
create table public.stories(id bigint primary key);
create function public.set_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
${migration('056_pardons_table.sql')}
${migration('061_pardons_unique_action_constraint.sql')}
${migration('132_pardons_post_pardon_recheck.sql')}`;

const PINNED = '2026-01-01T00:00:00.000Z'; // every seeded row's updated_at
const JAN6 = 'Granting Pardons and Commutations of Sentences for Certain Offenses Relating to the Events at or near the United States Capitol on January 6, 2021';

// [id, name, source_key, district]; every row enriched, published, checked 90 days ago.
const rows = (ids) => [
  [ids[0], 'HDR Global Trading Limited', '8a0f9dfada56e53a', 'Southern New York'],
  [ids[1], 'Ozy Media, Inc.', '1ff3ff5cb60339ed', 'Eastern New York'],
  [ids[2], 'GDP Tuning LLC', 'a682ceed4ef5bed3', 'District of Idaho'],
  [ids[3], 'Benjamin Delo', 'aaaa000000000001', 'Southern District of New York'],
  [ids[4], 'Tina Peters', 'aaaa000000000002', 'N/A'],
  [ids[5], 'Heather Idoni', 'aaaa000000000003', '1. Middle District of Tennessee2. Eastern District of Michigan3. District of Columbia'],
  [ids[6], 'Mark Bashaw', 'aaaa000000000004', 'Army'],
  // a person whose name looks like a company but whose DOJ key is not on the list: left alone
  [ids[7], 'Not On The List LLC', 'bbbb000000000001', 'Wyoming'],
];

async function seed(db, ids) {
  for (const [id, name, key, district] of rows(ids)) {
    await db.query(
      `insert into public.pardons(id, recipient_name, pardon_date, clemency_type, source_system, source_key,
         conviction_district, enriched_at, is_public, post_pardon_checked_at, updated_at)
       overriding system value
       values ($1, $2, current_date - 400, 'pardon', 'doj_opa', $3, $4, now() - interval '90 days', true,
               now() - interval '90 days', $5::timestamptz)`,
      [id, name, key, district, PINNED],
    );
  }
  await db.query(`insert into public.pardons(id, recipient_name, recipient_type, recipient_count, recipient_criteria,
    pardon_date, clemency_type, source_system, source_key, updated_at) overriding system value
    values (3, $1, 'group', 1500, $1, '2025-01-20', 'pardon', 'doj_opa', 'jan6key', $2::timestamptz)`, [JAN6, PINNED]);
  await db.query("select setval(pg_get_serial_sequence('public.pardons', 'id'), 1000)");
}

const byName = async (db) => Object.fromEntries((await db.query(
  'select recipient_name, recipient_type, conviction_district, updated_at, length(recipient_slug) as slug_len from public.pardons',
)).rows.map((r) => [r.recipient_name, r]));

for (const [label, ids] of [['PROD-shaped', [39, 43, 141, 36, 94, 20, 50, 900]], ['TEST-shaped', [43, 47, 148, 40, 99, 24, 55, 901]]]) {
  out(`${label}:`);
  const db = new PGlite();
  await db.exec(BASE);
  await seed(db, ids);

  let final;
  await test('applies, and the final check matches the EXPECT line', async () => {
    final = (await db.exec(M148)).at(-1).rows[0];
    assert.deepEqual(Object.keys(final), ['organizations', 'people_with_company_names', 'districts_not_court_names', 'recheck_includes_organizations', 'longest_slug']);
    assert.equal(final.organizations, 3); // this fixture has 3 of the 10 companies
    assert.equal(final.people_with_company_names, 1); // the "Not On The List LLC" control row
    assert.equal(final.districts_not_court_names, 0);
    assert.equal(final.recheck_includes_organizations, true);
    assert.equal(final.longest_slug, 145);
  });

  await test('only the listed companies become organization', async () => {
    const r = await byName(db);
    for (const n of ['HDR Global Trading Limited', 'Ozy Media, Inc.', 'GDP Tuning LLC']) assert.equal(r[n].recipient_type, 'organization', n);
    for (const n of ['Benjamin Delo', 'Not On The List LLC']) assert.equal(r[n].recipient_type, 'person', n);
    assert.equal(r[JAN6].recipient_type, 'group');
  });

  await test('districts get the court name; N/A becomes empty; updated_at untouched', async () => {
    const r = await byName(db);
    assert.equal(r['HDR Global Trading Limited'].conviction_district, 'Southern District of New York');
    assert.equal(r['Ozy Media, Inc.'].conviction_district, 'Eastern District of New York');
    assert.equal(r['Tina Peters'].conviction_district, null);
    assert.equal(r['Heather Idoni'].conviction_district, '1. Middle District of Tennessee; 2. Eastern District of Michigan; 3. District of Columbia');
    assert.equal(r['Mark Bashaw'].conviction_district, 'U.S. Army court-martial');
    assert.equal(r['Not On The List LLC'].conviction_district, 'District of Wyoming');
    for (const row of Object.values(r)) assert.equal(new Date(row.updated_at).toISOString(), PINNED, row.recipient_name);
  });

  await test('the updated_at trigger is back on after the migration', async () => {
    await db.query("update public.pardons set nickname = 'x' where recipient_name = 'Benjamin Delo'");
    const r = await byName(db);
    assert.notEqual(new Date(r['Benjamin Delo'].updated_at).toISOString(), PINNED);
  });

  await test('the recheck still returns companies (as it did when they were typed person), never the group', async () => {
    const due = (await db.query('select recipient_name from public.pardons_due_for_recheck(10)')).rows.map((x) => x.recipient_name);
    for (const n of ['HDR Global Trading Limited', 'Ozy Media, Inc.', 'GDP Tuning LLC', 'Benjamin Delo']) assert.ok(due.includes(n), n);
    assert.ok(!due.includes(JAN6));
    const grants = (await db.query(`select has_function_privilege('anon', 'public.pardons_due_for_recheck(integer)', 'execute') as anon,
      has_function_privilege('service_role', 'public.pardons_due_for_recheck(integer)', 'execute') as svc`)).rows[0];
    assert.deepEqual(grants, { anon: false, svc: true });
  });

  await test('CHECKs: an organization takes no count or criteria; unknown types are refused', async () => {
    await assert.rejects(db.query(`insert into public.pardons(recipient_name, recipient_type, recipient_count, recipient_criteria, pardon_date, clemency_type)
      values ('Bad Co LLC', 'organization', 5, 'x', '2026-01-01', 'pardon')`), /pardons_group_fields_chk/);
    await assert.rejects(db.query(`insert into public.pardons(recipient_name, recipient_type, pardon_date, clemency_type)
      values ('Who', 'company', '2026-01-01', 'pardon')`), /violates check constraint/);
    await db.query(`insert into public.pardons(recipient_name, recipient_type, pardon_date, clemency_type)
      values ('Fine Co LLC', 'organization', '2026-01-01', 'pardon')`);
  });

  await test('new slugs: short names unchanged, long names capped at 80 and still unique', async () => {
    const slug = async (name) => (await db.query(
      `insert into public.pardons(recipient_name, recipient_type, recipient_count, recipient_criteria, pardon_date, clemency_type)
       values ($1, 'group', 2, $1, '2026-02-02', 'pardon') returning recipient_slug`, [name])).rows[0].recipient_slug;
    assert.equal(await slug('Ozy Media, Inc. Again'), 'ozy-media-inc-again');
    // two long proclamations on the same day that share their first 80 characters (uq_pardons_action)
    const first = await slug(`${JAN6} again`);
    const second = await slug(`${JAN6} once more`);
    for (const s of [first, second]) {
      assert.match(s, /^granting-pardons-and-commutations-of-sentences-for-certain-offenses-[0-9a-f]{7}$/);
    }
    assert.notEqual(first, second);
    assert.ok((await slug('x'.repeat(120))).length <= 80); // one endless word is still capped
    const r = await byName(db);
    assert.equal(r[JAN6].slug_len, 145); // the existing Jan 6 slug is kept
  });

  await test('re-run is a no-op', async () => {
    const snapshot = async () => (await db.query('select id, recipient_type, conviction_district, updated_at from public.pardons order by id')).rows;
    const before = await snapshot();
    const again = (await db.exec(M148)).at(-1).rows[0];
    assert.deepEqual(await snapshot(), before);
    assert.equal(again.organizations, final.organizations + 1); // + 'Fine Co LLC' from the CHECK test
  });
  await test('the final check counts a district the lists missed, court by court (Codex round 1)', async () => {
    await db.exec(`insert into public.pardons(recipient_name, pardon_date, clemency_type, conviction_district) values
      ('Unsplit list', '2026-03-03', 'pardon', '1. Eastern Texas 2. District of Minnesota'),
      ('Court then junk', '2026-03-03', 'pardon', 'District of Alaska 2. Eastern Texas'),
      ('Second court bad', '2026-03-03', 'pardon', '1. Southern District of Ohio; 2. Northern Alaska')`);
    const check = (await db.exec(M148)).at(-1).rows[0];
    assert.equal(check.districts_not_court_names, 3);
  });
  await db.close();
}

out(`pardons-data-quality-pglite: ${passed()} passed`);
