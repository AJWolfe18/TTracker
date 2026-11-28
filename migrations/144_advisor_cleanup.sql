-- ============================================================================
-- 144: Supabase advisor cleanup on PROD (ADO-647)
-- WHY: the PROD advisor exports of November 28, 2026 list 86 items. The real
--   ones are fixed here; the rest are won't-fix, with reasons, on ADO-647.
--   (The openai_usage foreign key items came from a stale January 2026
--   export: migration 053 indexed both, on TEST and PROD.)
-- FIX:
--   A) articles: drop 8 indexes that no query has used (PROD idx_scan = 0
--      since statistics began on August 4, 2025), that back no constraint and
--      that no code needs (grep of the repo and of every PROD SQL function and
--      view; evidence on ADO-647). articles gets ~106,000 non-HOT updates, each
--      written into EVERY articles index, the 219 MB HNSW one included; the
--      entities and topic_slug indexes alone keep the entity-extraction
--      UPDATEs from ever being HOT.
--        idx_articles_url_hash        3.5 MB  unique uq_articles_urlhash_day
--                                             has the same leading column
--        ix_articles_entities_gin     2.4 MB  nothing filters with @> or ?
--        idx_articles_published_at    1.8 MB  DESC copy of
--                                             ix_articles_published_at_btree
--        idx_articles_topic_slug      1.7 MB  clustering filters stories.topic_slugs
--        ix_articles_keyphrases_gin   144 kB  clustering v2 leftovers
--        ix_articles_quote_hashes_gin 144 kB  (migration 022), never filtered
--        ix_articles_url_canonical     16 kB  never looked up
--        idx_articles_guid              8 kB  never looked up (empty)
--      Not touched: ix_articles_emb_v1_hnsw (ADO-646 owns it) and every
--      unique index.
--   B) executive_orders, political_entries: two permissive SELECT policies
--      each on PROD ("Allow public read" TO anon, authenticated and "Public
--      can read all ..." TO public, both USING (true)), checked on every anon
--      read. One stays: "Allow public read", exactly what TEST has. Same access
--      on PROD: every other role that can SELECT these tables (postgres,
--      service_role, supabase_admin, supabase_read_only_user) bypasses RLS.
--   C) pending_submissions: (SELECT auth.role()) is evaluated once per query
--      instead of once per row. Same roles, command and test. PROD only (TEST
--      has no such policy).
--   D) on_main_line(stories) (migration 138) gets the search_path of migration
--      140. Its body names public.tracker_main_line in full, so results cannot
--      change. A function with SET is no longer inlined, so it runs once per
--      row it is checked on. That stays cheap: the homepage view
--      v_tracker_stories has its own EXISTS and never calls it; admin-fronts
--      reads a page of stories by id; the social script filters on it only
--      after alarm_level = 5, active and recent (dozens of rows).
--   E) story_event: covering indexes for its 2 unindexed foreign keys.
--      idx_story_event_update_event (event_update_id, event_id) replaces
--      idx_story_event_event_update_id (event_update_id): same leading column
--      and WHERE, so it serves every query the old one did. Plain CREATE INDEX:
--      CONCURRENTLY cannot run inside BEGIN..COMMIT, and story_event is small
--      (5,400 rows, 456 kB), so its writes wait milliseconds.
-- APPLY: paste the whole file into the Supabase SQL Editor (TEST, then PROD),
--   between pipeline runs. The DROP statements trigger a "destructive
--   operation" prompt: confirm Run. Two transactions: the articles drops
--   alone first, then the rest, so articles is never locked while the
--   migration waits on another table. In the second transaction a wait on
--   one small table (political_entries, pending_submissions, story_event) can
--   still hold the locks already taken on the earlier ones; each lock request
--   waits 5 s at most (lock_timeout), then the transaction fails. On any error
--   run ROLLBACK; alone, wait a minute and run the whole file again: both
--   transactions are idempotent. Needs migration 138.
-- EXPECT: last result, one row: dropped_indexes_left = 0, eo_read_policies = 1,
--   pe_read_policies = 1, other_rls_readers = 0, pending_policy_wrapped = true
--   on PROD (NULL on TEST), on_main_line_pinned = true,
--   story_event_fk_indexes = 2, old_update_index = false.
--   other_rls_readers counts roles besides anon and authenticated that can
--   SELECT executive_orders or political_entries and do not bypass RLS
--   (0 on TEST and PROD on November 28, 2026): if it is ever not 0, those
--   roles lost the read the dropped TO public policy gave them.
-- ROLLBACK: BEGIN;
--   CREATE INDEX idx_articles_url_hash ON public.articles (url_hash);
--   CREATE INDEX ix_articles_entities_gin ON public.articles USING gin (entities);
--   CREATE INDEX idx_articles_published_at ON public.articles (published_at DESC);
--   CREATE INDEX idx_articles_topic_slug ON public.articles (topic_slug) WHERE topic_slug IS NOT NULL;
--   CREATE INDEX ix_articles_keyphrases_gin ON public.articles USING gin (keyphrases);
--   CREATE INDEX ix_articles_quote_hashes_gin ON public.articles USING gin (quote_hashes);
--   CREATE INDEX ix_articles_url_canonical ON public.articles (url_canonical) WHERE url_canonical IS NOT NULL;
--   CREATE INDEX idx_articles_guid ON public.articles (guid) WHERE guid IS NOT NULL;   -- PROD only
--   CREATE POLICY "Public can read all executive orders" ON public.executive_orders
--     FOR SELECT TO public USING (true);         -- PROD only
--   CREATE POLICY "Public can read all political entries" ON public.political_entries
--     FOR SELECT TO public USING (true);         -- PROD only
--   ALTER POLICY "Authenticated users can manage submissions" ON public.pending_submissions
--     USING (auth.role() = 'authenticated');   -- PROD only
--   ALTER FUNCTION public.on_main_line(public.stories) RESET search_path;
--   CREATE INDEX idx_story_event_event_update_id ON public.story_event (event_update_id)
--     WHERE event_update_id IS NOT NULL;
--   DROP INDEX public.idx_story_event_reassigned_from;
--   DROP INDEX public.idx_story_event_update_event;
--   COMMIT; NOTIFY pgrst, 'reload schema';
-- ============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ----------------------------------------------------------------------------
-- PART A: drop the unused articles indexes
-- ----------------------------------------------------------------------------
DROP INDEX IF EXISTS public.idx_articles_url_hash;
DROP INDEX IF EXISTS public.ix_articles_entities_gin;
DROP INDEX IF EXISTS public.idx_articles_published_at;
DROP INDEX IF EXISTS public.idx_articles_topic_slug;
DROP INDEX IF EXISTS public.ix_articles_keyphrases_gin;
DROP INDEX IF EXISTS public.ix_articles_quote_hashes_gin;
DROP INDEX IF EXISTS public.ix_articles_url_canonical;
DROP INDEX IF EXISTS public.idx_articles_guid;

COMMIT;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ----------------------------------------------------------------------------
-- PART B: one public read policy each on executive_orders and political_entries
-- ----------------------------------------------------------------------------
-- Dropped and created again so both environments end with the same
-- definition. Inside the transaction, no reader sees the table without one.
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
-- PART C: pending_submissions evaluates auth.role() once per query
-- ----------------------------------------------------------------------------
-- ALTER POLICY changes only the USING expression; it has no IF EXISTS.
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
-- PART D: on_main_line(stories) gets a fixed search_path
-- ----------------------------------------------------------------------------
ALTER FUNCTION public.on_main_line(public.stories)
  SET search_path = pg_catalog, public, extensions;

-- ----------------------------------------------------------------------------
-- PART E: covering indexes for story_event's foreign keys
-- ----------------------------------------------------------------------------
-- story_event_reassigned_from_event_id_fkey (reassigned_from_event_id)
CREATE INDEX IF NOT EXISTS idx_story_event_reassigned_from
  ON public.story_event (reassigned_from_event_id)
  WHERE reassigned_from_event_id IS NOT NULL;

-- story_event_update_same_event_fkey (event_update_id, event_id), in the
-- foreign key's column order; also covers story_event_event_update_id_fkey.
CREATE INDEX IF NOT EXISTS idx_story_event_update_event
  ON public.story_event (event_update_id, event_id)
  WHERE event_update_id IS NOT NULL;

DROP INDEX IF EXISTS public.idx_story_event_event_update_id;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- Verify (read-only).
SELECT
  (SELECT COUNT(*) FROM pg_indexes WHERE schemaname = 'public'
      AND indexname IN ('idx_articles_url_hash', 'ix_articles_entities_gin', 'idx_articles_published_at',
                        'idx_articles_topic_slug', 'ix_articles_keyphrases_gin', 'ix_articles_quote_hashes_gin',
                        'ix_articles_url_canonical', 'idx_articles_guid'))::int                AS dropped_indexes_left,
  (SELECT COUNT(*) FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'executive_orders' AND permissive = 'PERMISSIVE'
      AND cmd IN ('SELECT', 'ALL') AND roles && ARRAY['anon', 'public']::name[])::int        AS eo_read_policies,
  (SELECT COUNT(*) FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'political_entries' AND permissive = 'PERMISSIVE'
      AND cmd IN ('SELECT', 'ALL') AND roles && ARRAY['anon', 'public']::name[])::int        AS pe_read_policies,
  (SELECT COUNT(*) FROM pg_roles r
    WHERE r.rolname NOT LIKE 'pg\_%' AND NOT r.rolsuper AND NOT r.rolbypassrls
      AND r.rolname NOT IN ('anon', 'authenticated')
      AND (has_table_privilege(r.oid, 'public.executive_orders', 'SELECT')
        OR has_table_privilege(r.oid, 'public.political_entries', 'SELECT')))::int          AS other_rls_readers,
  (SELECT bool_and(qual ~* '\(\s*SELECT\s+auth\.role\(\)') FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'pending_submissions'
      AND policyname = 'Authenticated users can manage submissions')                         AS pending_policy_wrapped,
  (SELECT coalesce('search_path=pg_catalog, public, extensions' = ANY (proconfig), false)
     FROM pg_proc WHERE oid = 'public.on_main_line(public.stories)'::regprocedure)           AS on_main_line_pinned,
  (SELECT COUNT(*) FROM pg_indexes WHERE schemaname = 'public'
      AND indexname IN ('idx_story_event_reassigned_from', 'idx_story_event_update_event'))::int AS story_event_fk_indexes,
  (SELECT to_regclass('public.idx_story_event_event_update_id') IS NOT NULL)                 AS old_update_index;
