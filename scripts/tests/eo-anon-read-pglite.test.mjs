// Migration 146 (ADO-652: the public API only returns published executive orders) on PGlite
// (Postgres 17): anon and authenticated stop seeing is_public = false rows, the site's reads return
// the same rows as before, service_role (admin dashboard, EO import) still sees every row, a re-run
// is a no-op, and a leftover policy that would still let the public read stops the migration.
// Skips (exit 0) when @electric-sql/pglite is missing (not a declared dependency).
// Run: node scripts/tests/eo-anon-read-pglite.test.mjs
import assert from 'node:assert/strict';
import { as, migration, pgliteOrSkip, testRunner } from './fixtures/pglite.mjs';

const out = (s) => process.stdout.write(`${s}\n`);
const PGlite = await pgliteOrSkip('eo-anon-read-pglite');
const { test, passed } = testRunner(out);

const M146 = migration('146_eo_anon_read_public_only.sql');

// executive_orders as TEST and PROD have it (pg_policies, November 29, 2026; columns cut to the ones
// the reads below use). 30 rows: every third one is hidden (is_public = false).
const schema = String.raw`
create role anon; create role authenticated; create role service_role bypassrls;
create table public.executive_orders(
  id bigint primary key, order_number text, title text, date date,
  is_public boolean not null default false, needs_manual_review boolean not null default false);
insert into public.executive_orders
  select g, (14300 + g)::text, 'eo ' || g, date '2025-01-20' + g, g % 3 <> 0, g % 9 = 0
    from generate_series(1, 30) g;
alter table public.executive_orders enable row level security;
grant select on public.executive_orders to anon, authenticated;
grant all on public.executive_orders to service_role;
create policy "Allow public read" on public.executive_orders for select to anon, authenticated using (true);
create policy "service role full access" on public.executive_orders for all to service_role using (true) with check (true);
`;

const count = async (db, role, where = 'true') =>
  (await as(db, role, `select count(*)::int as n from public.executive_orders where ${where}`))[0].n;
const visibleIds = (db, role, id) => as(db, role, `select id from public.executive_orders where id = ${id}`);
const verifyRow = (results) => results.find((r) => r.fields[0]?.name === 'policyname')?.rows[0];
const policies = async (db) => (await db.query(`select policyname, roles::text, cmd, qual
  from pg_policies where tablename = 'executive_orders' order by 1`)).rows;

// The site's reads (all filter is_public=eq.true), as SQL: the EO list (src/lib/filters.ts), the
// detail page (src/lib/api.ts, a public id) and the timeline (src/lib/timeline.ts).
const SITE_READS = {
  list: 'select id from public.executive_orders where is_public order by date desc, id desc limit 20',
  detail: 'select id, title from public.executive_orders where id = 4 and is_public',
  timeline: `select id from public.executive_orders where is_public and date >= '2025-01-20' order by date desc limit 25`,
};

const EXPECT = {
  policyname: 'executive_orders_anon_select', roles: '{anon,authenticated}', qual: '(is_public = true)',
  public_rows: 20, hidden_rows: 10,
};

const before = new PGlite();
await before.exec(schema);
const after = await before.clone();

// Set up a copy of the "before" database, check the migration stops on it, and check it rolled back.
async function expectAbort(setupSql, message) {
  const db = await before.clone();
  await db.exec(setupSql);
  const policiesBefore = await policies(db);
  await assert.rejects(db.exec(M146), message);
  await db.exec('rollback');
  assert.deepEqual(await policies(db), policiesBefore);
  assert.equal(await count(db, 'anon'), 30);
  await db.close();
}

await test('before: anon can read hidden rows (the bug)', async () => {
  assert.equal(await count(before, 'anon'), 30);
  assert.equal(await count(before, 'anon', 'not is_public'), 10);
});

await test('applies; the verify row matches the EXPECT line', async () => {
  assert.deepEqual(verifyRow(await after.exec(M146)), EXPECT);
});

await test('anon and authenticated only see public rows; a hidden id comes back empty', async () => {
  for (const role of ['anon', 'authenticated']) {
    assert.equal(await count(after, role), 20, role);
    assert.equal(await count(after, role, 'not is_public'), 0, role);
    assert.deepEqual(await visibleIds(after, role, 3), [], role);
  }
});

await test("the site's reads return the same rows as before", async () => {
  for (const [name, sql] of Object.entries(SITE_READS)) {
    const rows = await as(after, 'anon', sql);
    assert.ok(rows.length > 0, name);
    assert.deepEqual(rows, await as(before, 'anon', sql), name);
  }
});

await test('service_role still sees and edits every row (admin dashboard, EO import dedupe)', async () => {
  assert.equal(await count(after, 'service_role'), 30);
  assert.equal(await count(after, 'service_role', 'not is_public and needs_manual_review'), 3);
  // The EO import's "already saved?" check on an order that is not public yet.
  assert.equal((await as(after, 'service_role', `select id from public.executive_orders where order_number = '14303'`)).length, 1);
  await as(after, 'service_role', 'update public.executive_orders set is_public = true where id = 3');
  assert.deepEqual(await visibleIds(after, 'anon', 3), [{ id: 3 }]);
  await as(after, 'service_role', 'update public.executive_orders set is_public = false where id = 3');
  assert.deepEqual(await visibleIds(after, 'anon', 3), []);
});

await test('anon still cannot write', async () => {
  await assert.rejects(as(after, 'anon', `insert into public.executive_orders(id, title) values (99, 'x')`));
  await assert.rejects(as(after, 'anon', `update public.executive_orders set title = 'x' where id = 1`));
  assert.equal((await after.query('select title from public.executive_orders where id = 1')).rows[0].title, 'eo 1');
});

await test('re-run is a no-op with the same verify row', async () => {
  const policiesBefore = await policies(after);
  assert.deepEqual(verifyRow(await after.exec(M146)), EXPECT);
  assert.deepEqual(await policies(after), policiesBefore);
  assert.deepEqual(policiesBefore.map((p) => p.policyname), ['executive_orders_anon_select', 'service role full access']);
});

await test("drops PROD's old duplicate TO public read policy if it is still there", async () => {
  const db = await before.clone();
  await db.exec(`create policy "Public can read all executive orders" on public.executive_orders for select to public using (true)`);
  assert.deepEqual(verifyRow(await db.exec(M146)), EXPECT);
  assert.equal(await count(db, 'anon'), 20);
  await db.close();
});

await test('an unknown policy that still lets the public read stops the migration, nothing changed', () =>
  expectAbort(`create policy "someone else's read" on public.executive_orders for select to anon using (true)`,
    /other policies still let the public read executive_orders: someone else's read/));

await test('row level security switched off stops the migration, nothing changed', () =>
  expectAbort('alter table public.executive_orders disable row level security', /row level security is off/));

await before.close();
await after.close();
out(`eo-anon-read-pglite: ${passed()} tests passed`);
