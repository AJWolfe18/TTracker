---
paths:
  - "migrations/**"
  - "scripts/**/*.sql"
  - "supabase/**/*.sql"
---

# Database and migration rules

This repo is public: no keys, personal details or open security gaps in this file.

## Migrations
- Use `IF NOT EXISTS`, `timestamptz` and an explicit `ON DELETE` (CASCADE, SET NULL or RESTRICT).
- Keep the header short: what it does, the EXPECT line, rollback. The why goes on the ADO card.
- New tables are private by default: `REVOKE ALL ... FROM PUBLIC, anon, authenticated` and grant `service_role` only
  (example: migration 147). Say in the header whether row level security is on, and why.
- Only a table the public site reads gets `GRANT SELECT ... TO anon` (without it the site cannot see the table), with a
  row level security policy that hides unpublished rows.
- New functions: `REVOKE EXECUTE ... FROM PUBLIC, anon, authenticated`, then `GRANT` to `service_role`. Check with
  `has_function_privilege`.
- Changing a function's `RETURNS TABLE` shape needs `DROP FUNCTION IF EXISTS` first (error 42P13).
- Prefix plpgsql variables with `v_`. A variable that shares a column's name fails at run time, not at CREATE (42702).
- Write partial index predicates as `col IS TRUE`, not bare `col`: PostgREST sends `IS TRUE`, and the planner will not
  match it to a bare boolean.
- The CLI sends a multi-statement string as one transaction, so `VACUUM` goes in its own call.
- Test locally with PGlite (`scripts/tests/*-pglite.test.mjs`) before any shared database.

## PROD data fixes
- Read-only check first, then one transaction that raises on a wrong row count, then a read-only result.
- PROD cancels a statement after about 8 seconds, and each changed story row costs 24-50 ms: write in batches.
- Precompute anything the homepage scans. PROD is small and its cache goes cold between runs.

## Schema facts
- `articles`: unique on `(url_hash, published_date)`. The same URL on another day is a new row.
- `stories`: unique on `story_hash`. Status is `active`, `closed` or `archived`.
- `article_story` has `article_id` alone as its key: one story per article. Count members there, not from
  `stories.source_count`.
- `articles.id` is not in time order: filter on `created_at`.
- TEST and PROD columns differ in places (EO ids are integers on TEST, strings on PROD).
- pgvector HNSW inside a function: plpgsql with `SET plan_cache_mode = force_custom_plan` and an ascending
  `ORDER BY col <=> query`, or the index is skipped.
- Every feed in `feed_registry` needs a `feed_compliance_rules` row. SQL and mechanics:
  `docs/database/database-schema.md`.
