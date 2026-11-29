-- ============================================================================
-- 147: feed_compliance_rules on PROD, and a rule row for every feed (ADO-633)
-- WHY: PROD never had this table. TEST got it outside the migration history
--   (the RSS v2 deployment scripts); no file in migrations/ creates it
--   (024 only adds constraints to it). So on PROD every feed silently runs
--   on the fetcher's built-in fallback (scripts/rss/fetch_feed.js: 5,000
--   chars when the rule read fails), per-feed limits cannot be set, the admin
--   Feeds tab shows a "no table" notice, and any SQL that inserts a rule row
--   fails. TEST also has one feed without a row: 177 ProPublica Politics.
-- FIX:
--   A) Create the table only where it is missing (PROD), in TEST's exact
--      shape (read from TEST's catalog on November 29, 2026): same columns,
--      types, defaults (max_chars 1200, allow_full_text false), primary key
--      on feed_id, foreign key to feed_registry ON DELETE CASCADE, same
--      comments. Where the table exists (TEST) it is not touched. TEST's
--      duplicate foreign key from 024 is not copied.
--   B) Access: service_role only, like feed_registry on both databases. RLS
--      stays off, as on TEST; anon and authenticated get no privileges, so
--      they can neither read nor write it. Nothing needs anon access: the
--      only readers are the RSS fetcher and the admin-feeds edge function,
--      both with the service role key. TEST already has exactly these grants
--      (relacl checked November 29, 2026), so it changes nothing there. The
--      Supabase advisor's "RLS disabled in public" item for this table is
--      accepted, as it already is for feed_registry and pipeline_skips
--      (RLS off on both databases, no anon or authenticated grants).
--   C) Backfill: every feed without a row gets the standard rule (5,000
--      chars, excerpts only), inactive feeds included, so a feed that is
--      turned back on already has one. Rows that exist are never changed.
--      The fetcher already uses 5,000 for these feeds, so no feed's article
--      text changes.
-- APPLY: TEST first, then PROD, between RSS runs (creating the foreign key
--   briefly blocks writes to feed_registry; lock_timeout caps the wait at
--   5 s). Supabase CLI v3 (see CLAUDE.md), or paste the whole file into the
--   SQL Editor; if the Editor asks "Run with/without RLS", choose without
--   (TEST's shape). Idempotent: a re-run creates nothing and inserts nothing.
--   On any error run ROLLBACK; alone, wait a minute and run it again.
--   No deploy needed: admin-feeds and fetch_feed.js already read the table
--   when it exists.
-- EXPECT: last result, one row: feeds_without_rule = 0, rule_rows = the
--   number of feeds (PROD 21, TEST 25 on November 29, 2026), shape_ok = true,
--   rls_enabled = false, anon_access = false, authenticated_access = false,
--   service_role_access = true.
-- ROLLBACK: PROD only (the table there holds nothing but this backfill):
--   DROP TABLE public.feed_compliance_rules; NOTIFY pgrst, 'reload schema';
--   TEST: DELETE FROM public.feed_compliance_rules WHERE notes LIKE '%migration 147%';
-- ============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';

-- ----------------------------------------------------------------------------
-- PART A: the table, only where it is missing
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.feed_compliance_rules') IS NOT NULL THEN
    RAISE NOTICE 'feed_compliance_rules already exists - kept as is';
    RETURN;
  END IF;

  CREATE TABLE public.feed_compliance_rules (
    feed_id BIGINT PRIMARY KEY REFERENCES public.feed_registry(id) ON DELETE CASCADE,
    source_name TEXT,
    allow_full_text BOOLEAN NOT NULL DEFAULT FALSE,
    max_chars INTEGER NOT NULL DEFAULT 1200,
    notes TEXT
  );

  COMMENT ON TABLE public.feed_compliance_rules IS
    'Per-feed content usage rules for copyright compliance. Default: excerpts only (1200 chars). Set allow_full_text=true only for sources that explicitly permit full-text storage.';
  COMMENT ON COLUMN public.feed_compliance_rules.source_name IS
    'Display name for admin UI. NOT used for joins (use feed_id FK). Allows feed renames without breaking compliance rules.';

  RAISE NOTICE 'feed_compliance_rules created';
END $$;

-- ----------------------------------------------------------------------------
-- PART B: service role only (TEST already matches)
-- ----------------------------------------------------------------------------
REVOKE ALL ON public.feed_compliance_rules FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.feed_compliance_rules TO service_role;

-- ----------------------------------------------------------------------------
-- PART C: the standard rule for every feed that has none
-- ----------------------------------------------------------------------------
INSERT INTO public.feed_compliance_rules (feed_id, max_chars, allow_full_text, source_name, notes)
SELECT fr.id, 5000, FALSE, fr.source_name, '5K char excerpt cap (ADO-633 backfill, migration 147)'
  FROM public.feed_registry fr
ON CONFLICT (feed_id) DO NOTHING;

COMMIT;

-- PostgREST picks up the new table (the admin Feeds tab reads it through the API).
NOTIFY pgrst, 'reload schema';

-- ----------------------------------------------------------------------------
-- Verify
-- ----------------------------------------------------------------------------
SELECT
  (SELECT count(*) FROM public.feed_registry fr
    WHERE NOT EXISTS (SELECT 1 FROM public.feed_compliance_rules r WHERE r.feed_id = fr.id)) AS feeds_without_rule,
  (SELECT count(*) FROM public.feed_compliance_rules) AS rule_rows,
  (SELECT string_agg(format('%s %s %s %s', column_name, data_type, is_nullable, coalesce(column_default, '-')), ', '
                     ORDER BY ordinal_position)
     FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'feed_compliance_rules')
    = 'feed_id bigint NO -, source_name text YES -, allow_full_text boolean NO false, max_chars integer NO 1200, notes text YES -'
  -- Keys, from catalog fields (the printed definition names the schema when public is off the
  -- search_path), columns by name: the primary key is (feed_id), and there is at least one foreign key
  -- and EVERY foreign key is feed_id -> feed_registry(id), ON DELETE CASCADE, ON UPDATE NO ACTION,
  -- MATCH SIMPLE, not deferrable, validated. TEST has two such keys (024 added a copy); PROD gets one.
  AND (WITH keys AS (
         SELECT c.contype, c.confrelid, c.confdeltype, c.confupdtype, c.confmatchtype, c.condeferrable, c.convalidated,
                ARRAY(SELECT a.attname::text FROM pg_attribute a
                       WHERE a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)) AS cols,
                ARRAY(SELECT a.attname::text FROM pg_attribute a
                       WHERE a.attrelid = c.confrelid AND a.attnum = ANY (c.confkey)) AS ref_cols
           FROM pg_constraint c
          WHERE c.conrelid = 'public.feed_compliance_rules'::regclass AND c.contype IN ('p', 'f'))
       SELECT count(*) FILTER (WHERE contype = 'p' AND cols = '{feed_id}' AND convalidated) = 1
          AND count(*) FILTER (WHERE contype = 'f') >= 1
          AND bool_and(contype = 'p'
                       OR (cols = '{feed_id}' AND confrelid = 'public.feed_registry'::regclass AND ref_cols = '{id}'
                           AND confdeltype = 'c' AND confupdtype = 'a' AND confmatchtype = 's'
                           AND NOT condeferrable AND convalidated))
         FROM keys) AS shape_ok,
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.feed_compliance_rules'::regclass) AS rls_enabled,
  has_table_privilege('anon', 'public.feed_compliance_rules', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') AS anon_access,
  has_table_privilege('authenticated', 'public.feed_compliance_rules', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') AS authenticated_access,
  has_table_privilege('service_role', 'public.feed_compliance_rules', 'SELECT') AND
  has_table_privilege('service_role', 'public.feed_compliance_rules', 'INSERT') AND
  has_table_privilege('service_role', 'public.feed_compliance_rules', 'UPDATE') AND
  has_table_privilege('service_role', 'public.feed_compliance_rules', 'DELETE') AS service_role_access;
