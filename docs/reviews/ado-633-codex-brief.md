Run `git status` and `git log -3 --oneline` first; stop and say so if you cannot see this repo's working tree.

# Codex review brief: ADO-633 (feed_compliance_rules on PROD)

Review range: `e84fa88..HEAD` (the ADO-633 commit is `9fea1d3`; this brief is the commit after it).

## Goal

PROD has no `feed_compliance_rules` table. TEST has it (created by the old RSS v2 deployment scripts, outside `migrations/`). On PROD every feed silently runs on `scripts/rss/fetch_feed.js`'s fallback (5,000 chars), per-feed limits cannot be set, the admin Feeds tab shows a "no table" notice, and any SQL that inserts a rule row fails. TEST also has one feed without a row (177 ProPublica Politics).

## Acceptance criteria

1. PROD gets `feed_compliance_rules` in TEST's shape via a numbered idempotent migration (`migrations/147_feed_compliance_rules_table.sql`). On TEST it must not touch the table and only add the missing row (feed 177).
2. Every feed on TEST and PROD has a rule row. Decision: inactive feeds too ("every feed").
3. The admin Feeds tab on PROD shows rule status instead of the "no table" notice once the table exists (no deploy needed).

## Files changed

- `migrations/147_feed_compliance_rules_table.sql`: the migration (new).
- `scripts/tests/feed-compliance-rules-pglite.test.mjs`: PGlite test on a PROD-shaped and a TEST-shaped copy (new), wired into `package.json` as `qa:feed-compliance` and into `qa:smoke`.
- `scripts/tests/fixtures/pglite.mjs`: new shared `applyMigration(db, sql, verifyColumn)` helper (older tests keep their local copies).
- `docs/database/database-schema.md`, `docs/features/admin-dashboard/plan.md`: real shape (column default is 1200, so always set 5000), access, migration pointer.
- `supabase/functions/admin-feeds/index.ts`, `public/admin.html`: comment and notice text only. No logic change.
- `scripts/maintenance/2026-10-24-prod-wapo-to-nbc-feed.sql`: "history only" header line.

## Design decisions and why

- **Create only where missing** (DO block on `to_regclass`), so TEST's table, its comment and its duplicate foreign key `fk_feed_compliance_rules_feed` (from migration 024) stay exactly as they are. PROD gets one FK, not two.
- **Shape read from TEST's catalog, read-only, on November 29, 2026**: `feed_id bigint PK REFERENCES feed_registry(id) ON DELETE CASCADE`, `source_name text`, `allow_full_text boolean NOT NULL DEFAULT false`, `max_chars integer NOT NULL DEFAULT 1200`, `notes text`. No other indexes, no triggers, RLS off, no policies, `relacl = {postgres=arwdDxtm, service_role=arwdDxtm}`. The 1200 default is kept for parity (changing it would alter TEST's table); the backfill and the doc template set 5000 explicitly.
- **Access**: `REVOKE ALL FROM PUBLIC, anon, authenticated; GRANT ALL TO service_role`, unconditional (a no-op on TEST, whose ACL already matches). RLS stays off like `feed_registry` and `pipeline_skips` on both databases. Nothing reads the table with anon: the only readers are `fetch_feed.js` and the `admin-feeds` edge function, both service role. PROD's default privileges for postgres-owned tables already exclude anon, but the REVOKE does not rely on that.
- **Backfill**: `INSERT ... SELECT` from `feed_registry`, `ON CONFLICT (feed_id) DO NOTHING`, 5000 / false / `feed_registry.source_name` / a note naming migration 147. Existing rows are never changed.
- **One transaction** with `SET LOCAL lock_timeout = '5s'` (the FK briefly blocks `feed_registry` writes on PROD). `NOTIFY pgrst, 'reload schema'` after COMMIT. A verify SELECT closes the file (EXPECT line in the header).
- **fetch_feed.js unchanged.** After the migration every PROD feed reads max_chars 5000, the same value the fallback used, so no feed's article text changes. Known and left alone: `.single()` errors are swallowed (any read failure falls back to 5000), and the fallback `allow_full_text ?? true` disagrees with the documented false. `allowFullText` is only logged, never used.

## What was verified

- Read-only TEST and PROD catalog queries via the Supabase CLI: TEST shape above; PROD `to_regclass` is NULL; PROD `feed_registry.id` is bigint, 21 feeds, all active; TEST 25 feeds (20 active, 5 inactive), 24 rules, only 177 missing.
- The migration's verify SELECT run read-only against TEST today returns `shape_ok = true, rls_enabled = false, anon_access = false, authenticated_access = false, service_role_access = true, feeds_without_rule = 1, rule_rows = 24` (after applying: 0 and 25).
- PGlite test (8 tests): PROD copy gets TEST's columns, defaults and keys, a row per feed (inactive included), anon and authenticated lose Supabase-style default grants; TEST copy keeps its table, comment, both FKs and hand-set rows, and only gets the missing row; re-runs are no-ops; a later feed is picked up by a re-run; deleting a feed deletes its rule.
- `npm run qa:smoke` passes.

## Round 2 (after Codex round 1, November 29, 2026)

Round 1 P2: `shape_ok` checked only the foreign key's target table and ON DELETE, so a key from `feed_id` to `feed_registry.alternate_id` passed. Fixed in one pass for every key property: the verify now reads both keys from `pg_constraint` with their columns resolved by name through `pg_attribute`. The primary key must be exactly `(feed_id)` and validated. There must be at least one foreign key, and EVERY foreign key must be `feed_id -> feed_registry(id)`, ON DELETE CASCADE, ON UPDATE NO ACTION, MATCH SIMPLE, not deferrable, validated (TEST's two keys both are, checked read-only). Columns were already compared in full (name, type, nullability, default, order, no extras). New PGlite cases, each expecting `shape_ok = false`: wrong referenced column, a wrong key next to the right ones, NOT VALID, ON DELETE RESTRICT, ON UPDATE CASCADE, no foreign key (14 tests). The verify still returns `shape_ok = true` read-only on TEST.

## Risks to probe

1. Anything on PROD or TEST that would make the CREATE, REVOKE or INSERT fail or behave differently than the PGlite copies (roles, ownership, search_path, the SQL Editor's "Run with RLS" prompt).
2. Whether the verify SELECT can report a wrong `shape_ok` on a correct table, or a right one on a wrong table.
3. Whether keeping RLS off is the right call versus enabling RLS with no policies (service role bypasses RLS either way).
4. Whether any reader of `feed_compliance_rules` (grep the repo: `admin-feeds`, `fetch_feed.js`, admin.html) changes behavior once the table exists on PROD, e.g. the Feeds tab "missing" banner counting.
5. Idempotency on a re-run and safety while the RSS pipeline is running.

Please return findings ranked P1 / P2 / P3 with file:line.
