-- ============================================================================
-- 144: Supabase advisor cleanup on PROD (ADO-647)
-- WHY: the PROD advisor exports of November 28, 2026 list 86 items. The real
--   ones are fixed here; the rest are recorded as won't-fix on ADO-647.
--   (The card's count of 119 also included a stale export from January 8,
--   2026, whose openai_usage foreign key items migration 053 had already
--   fixed: idx_openai_usage_article_id and idx_openai_usage_story_id exist on
--   TEST and PROD, so this migration adds nothing for them.)
-- FIX:
--   A) executive_orders, political_entries: two permissive SELECT policies
--      each ("Allow public read" TO anon, authenticated and, on PROD only,
--      "Public can read all ..." TO public, both USING (true)), so Postgres
--      checks both on every anon read. One policy stays: "Allow public read"
--      TO anon, authenticated USING (true), exactly what TEST has today. Same
--      access on PROD: every other role that can SELECT these tables
--      (postgres, service_role, supabase_admin, supabase_read_only_user)
--      bypasses RLS, so "TO public" reached no one else.
--   B) pending_submissions: its policy called auth.role() once per row.
--      (SELECT auth.role()) is evaluated once per query. Same roles, same
--      command (ALL), same test. Only PROD has this policy; on TEST it is
--      skipped.
--   C) on_main_line(stories) (migration 138) gets a fixed search_path, the
--      same one as migration 140. Its body names public.tracker_main_line in
--      full, so the result cannot change. A SQL function with a SET clause is
--      no longer inlined; that is fine here: the homepage view
--      v_tracker_stories has its own EXISTS and never calls it, no index can
--      use it (it is STABLE), and its only callers (admin-fronts, the social
--      script) read a few dozen stories per request.
--   D) story_event: covering indexes for its 2 unindexed foreign keys, so
--      deleting a front or an event update finds the linked rows by index.
--      Plain CREATE INDEX, not CONCURRENTLY: CONCURRENTLY cannot run inside
--      BEGIN..COMMIT, and story_event is small (about 5,400 rows, 456 kB on
--      PROD), so the build holds story_event writes for milliseconds.
--      Partial (IS NOT NULL) like the existing idx_story_event_event_update_id:
--      rows with a NULL key are never looked up by these keys.
--   E) articles: drop 8 indexes that no query has used (PROD idx_scan = 0
--      since statistics began on August 4, 2025), back no constraint, and
--      that no code needs (grep of scripts/, supabase/, src/, public/,
--      netlify/ and every PROD SQL function and view; evidence on ADO-647).
--      articles gets ~106,000 non-HOT updates (a new row version that is
--      written into EVERY articles index, the 219 MB HNSW one included).
--      Two of these indexes are on entities and topic_slug, which the entity
--      extraction UPDATEs set, so today those updates can never be HOT.
--        idx_articles_url_hash        3.5 MB  same leading column as the unique
--                                             uq_articles_urlhash_day, which
--                                             serves every url_hash lookup
--        ix_articles_entities_gin     2.4 MB  nothing filters entities with
--                                             @> or ?; SQL functions unnest
--                                             it per article after joining
--                                             by id
--        idx_articles_published_at    1.8 MB  DESC copy of
--                                             ix_articles_published_at_btree
--                                             (a b-tree reads both ways)
--        idx_articles_topic_slug      1.7 MB  clustering filters
--                                             stories.topic_slugs; the one
--                                             articles.topic_slug filter
--                                             (IS NULL, a backfill script)
--                                             cannot use this partial index
--        ix_articles_keyphrases_gin   144 kB  clustering v2 leftovers
--        ix_articles_quote_hashes_gin 144 kB  (migration 022); never filtered
--        ix_articles_url_canonical     16 kB  never looked up
--        idx_articles_guid              8 kB  never looked up (empty)
--      Not touched: ix_articles_emb_v1_hnsw and ix_stories_lifecycle_state
--      (ADO-646 owns them), unique indexes, and indexes on small, rarely
--      written tables. stories has no other index with zero scans except
--      idx_stories_merged_into, which covers the fk_merged_into_story foreign
--      key and so stays.
-- APPLY: paste the whole file into the Supabase SQL Editor (TEST, then PROD),
--   between pipeline runs (DROP INDEX locks articles until COMMIT, which is
--   well under a second). The DROP statements trigger a "destructive
--   operation" prompt: confirm Run. lock_timeout makes it fail fast instead
--   of queueing behind a long query: on any error run ROLLBACK; alone, wait
--   a minute and run the file again. Needs migration 138 (on_main_line).
--   Idempotent.
-- EXPECT: last result, one row: eo_read_policies = 1, pe_read_policies = 1,
--   pending_policy_wrapped = true on PROD (NULL on TEST, which has no such
--   policy), on_main_line_pinned = true, story_event_fk_indexes = 2,
--   dropped_indexes_left = 0.
-- ROLLBACK: BEGIN;
--   CREATE INDEX idx_articles_url_hash ON public.articles (url_hash);
--   CREATE INDEX ix_articles_entities_gin ON public.articles USING gin (entities);
--   CREATE INDEX idx_articles_published_at ON public.articles (published_at DESC);
--   CREATE INDEX idx_articles_topic_slug ON public.articles (topic_slug) WHERE topic_slug IS NOT NULL;
--   CREATE INDEX ix_articles_keyphrases_gin ON public.articles USING gin (keyphrases);
--   CREATE INDEX ix_articles_quote_hashes_gin ON public.articles USING gin (quote_hashes);
--   CREATE INDEX ix_articles_url_canonical ON public.articles (url_canonical) WHERE url_canonical IS NOT NULL;
--   CREATE INDEX idx_articles_guid ON public.articles (guid) WHERE guid IS NOT NULL;
--   DROP INDEX public.idx_story_event_reassigned_from;
--   DROP INDEX public.idx_story_event_update_event;
--   ALTER FUNCTION public.on_main_line(public.stories) RESET search_path;
--   ALTER POLICY "Authenticated users can manage submissions" ON public.pending_submissions
--     USING (auth.role() = 'authenticated');   -- PROD only
--   CREATE POLICY "Public can read all executive orders" ON public.executive_orders
--     FOR SELECT TO public USING (true);         -- PROD only
--   CREATE POLICY "Public can read all political entries" ON public.political_entries
--     FOR SELECT TO public USING (true);         -- PROD only
--   COMMIT; NOTIFY pgrst, 'reload schema';
-- ============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ----------------------------------------------------------------------------
-- PART A: one public read policy each on executive_orders and political_entries
-- ----------------------------------------------------------------------------
-- Dropped and created again (not left as is) so both environments end with
-- the same definition. Inside the transaction, readers never see the table
-- without a policy.
DROP POLICY IF EXISTS "Public can read all executive orders" ON public.executive_orders;
DROP POLICY IF EXISTS "Allow public read" ON public.executive_orders;
CREATE POLICY "Allow public read" ON public.executive_orders
  FOR SELECT TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "Public can read all political entries" ON public.political_entries;
DROP POLICY IF EXISTS "Allow public read" ON public.political_entries;
CREATE POLICY "Allow public read" ON public.political_entries
  FOR SELECT TO anon, authenticated
  USING (true);

-- ----------------------------------------------------------------------------
-- PART B: pending_submissions evaluates auth.role() once per query
-- ----------------------------------------------------------------------------
-- ALTER POLICY changes only the USING expression: roles and command stay.
-- ALTER POLICY has no IF EXISTS, hence the check (TEST has no such policy).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies
              WHERE schemaname = 'public' AND tablename = 'pending_submissions'
                AND policyname = 'Authenticated users can manage submissions') THEN
    ALTER POLICY "Authenticated users can manage submissions" ON public.pending_submissions
      USING ((SELECT auth.role()) = 'authenticated');
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- PART C: on_main_line(stories) gets a fixed search_path
-- ----------------------------------------------------------------------------
ALTER FUNCTION public.on_main_line(public.stories)
  SET search_path = pg_catalog, public, extensions;

-- ----------------------------------------------------------------------------
-- PART D: covering indexes for story_event's foreign keys
-- ----------------------------------------------------------------------------
-- story_event_reassigned_from_event_id_fkey (reassigned_from_event_id)
CREATE INDEX IF NOT EXISTS idx_story_event_reassigned_from
  ON public.story_event (reassigned_from_event_id)
  WHERE reassigned_from_event_id IS NOT NULL;

-- story_event_update_same_event_fkey (event_update_id, event_id), in the
-- foreign key's column order.
CREATE INDEX IF NOT EXISTS idx_story_event_update_event
  ON public.story_event (event_update_id, event_id)
  WHERE event_update_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- PART E: drop the unused articles indexes
-- ----------------------------------------------------------------------------
-- Last before COMMIT: DROP INDEX locks articles until the transaction ends.
DROP INDEX IF EXISTS public.idx_articles_url_hash;
DROP INDEX IF EXISTS public.ix_articles_entities_gin;
DROP INDEX IF EXISTS public.idx_articles_published_at;
DROP INDEX IF EXISTS public.idx_articles_topic_slug;
DROP INDEX IF EXISTS public.ix_articles_keyphrases_gin;
DROP INDEX IF EXISTS public.ix_articles_quote_hashes_gin;
DROP INDEX IF EXISTS public.ix_articles_url_canonical;
DROP INDEX IF EXISTS public.idx_articles_guid;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- Verify (read-only).
SELECT
  (SELECT COUNT(*) FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'executive_orders' AND permissive = 'PERMISSIVE'
      AND cmd IN ('SELECT', 'ALL') AND roles && ARRAY['anon', 'public']::name[])::int        AS eo_read_policies,
  (SELECT COUNT(*) FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'political_entries' AND permissive = 'PERMISSIVE'
      AND cmd IN ('SELECT', 'ALL') AND roles && ARRAY['anon', 'public']::name[])::int        AS pe_read_policies,
  (SELECT bool_and(qual ~* '\(\s*SELECT\s+auth\.role\(\)') FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'pending_submissions')                       AS pending_policy_wrapped,
  (SELECT COALESCE(bool_or(c LIKE 'search_path=%'), false)
     FROM pg_proc p, unnest(p.proconfig) AS c
    WHERE p.oid = 'public.on_main_line(public.stories)'::regprocedure)                       AS on_main_line_pinned,
  (SELECT COUNT(*) FROM pg_indexes WHERE schemaname = 'public'
      AND indexname IN ('idx_story_event_reassigned_from', 'idx_story_event_update_event'))::int AS story_event_fk_indexes,
  (SELECT COUNT(*) FROM pg_indexes WHERE schemaname = 'public'
      AND indexname IN ('idx_articles_url_hash', 'ix_articles_entities_gin', 'idx_articles_published_at',
                        'idx_articles_topic_slug', 'ix_articles_keyphrases_gin', 'ix_articles_quote_hashes_gin',
                        'ix_articles_url_canonical', 'idx_articles_guid'))::int                AS dropped_indexes_left;
