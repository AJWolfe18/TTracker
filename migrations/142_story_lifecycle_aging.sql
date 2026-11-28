-- ============================================================================
-- 142: story aging runs again, in small batches (ADO-646)
-- WHY: every story is lifecycle_state 'emerging' (PROD 19,658 of 19,658,
--   TEST 3,728 of 3,728, November 28, 2026). update_story_lifecycle_states()
--   (migration 022) exists but nothing calls it: scripts/rss/lifecycle.js had
--   no importers. So clustering treats every story since January as fresh and
--   the stale-story rule (scoring.js canReopenStaleStory: score >= 0.80 plus 2
--   shared entities before attaching to a story quiet for 5+ days) never fires.
--   The old function cannot simply be called: it rewrites every story in one
--   statement, the API cancels statements after ~8 s, and a stories UPDATE that
--   is not HOT also inserts into the 154 MB centroid HNSW index (0.4-0.7 s a row).
-- FIX:
--   - story_lifecycle_for(latest article, first seen, now): the 022 rule in one
--     place. emerging < 6 h, growing < 48 h, stable < 120 h, else stale, counted
--     from latest_article_published_at (kept by every attach, merge and unmerge;
--     equal to the real newest article for every PROD story on November 28),
--     else first_seen_at. time_range, the 022 first choice, is never written.
--   - age_story_lifecycle_states(p_max_rows, p_max_ms): changes at most
--     p_max_rows stories per call (newest id first) and stops after p_max_ms,
--     so a call stays far under the API limit even when every row is slow.
--     more_pending = call again. The RSS run drains it every run
--     (scripts/rss/story-maintenance.js). NULL, NULL = everything, no time cap
--     (SQL Editor only). Only the four automatic states are written:
--     'closed' / 'archived' (by hand only, none exist) and merged tombstones
--     are left alone.
--   - DROP ix_stories_lifecycle_state: 0 scans on PROD and TEST since stats
--     began (August 4, 2025); its predicate (emerging, growing, stable) cannot
--     serve any reader, since every query asks for all four states. It is the
--     only stories index on lifecycle_state, so without it an aging UPDATE
--     changes no indexed column and can be HOT: no index writes, no HNSW insert.
--     (The row triggers write updated_at, not indexed, and needs_review, which
--     they would flip for 0 stories on PROD and TEST today.) HOT also needs free
--     room on the row's page; without it a row costs the full index write, and
--     p_max_ms keeps the call short anyway. A row another transaction holds (a
--     merge, an admin edit) is skipped with SKIP LOCKED and counted in
--     rows_skipped, never waited for: the next run picks it up. Tested in
--     scripts/tests/story-maintenance-pglite.test.mjs.
--   - DROP update_story_lifecycle_states(): no callers (no pg_cron, no code),
--     and one call from the SQL Editor would rewrite every story.
-- READERS (checked November 28, 2026; none breaks once stories age):
--   - find_similar_stories (140) and candidate-generation.js
--     ACTIVE_LIFECYCLE_STATES include all four states, so aged stories stay
--     candidates. Only 'closed'/'archived' drop out, and aging never sets them.
--   - hybrid-clustering.js: a 'stale' candidate needs canReopenStaleStory on
--     the normal attach path (the designed rule, live for the first time);
--     attachToStory sets a reopened stale story to 'growing' and bumps
--     reopen_count, and the next aging run recomputes the real state.
--   - admin-stories lists it read-only; the admin edit form never sends it;
--     optimistic locking uses last_updated_at, which aging does not touch.
--   - The site (src/), views and RLS policies do not read lifecycle_state.
--     The site shows status = 'active' stories; status is a separate column
--     that aging never touches.
-- APPLY: paste the whole file into the Supabase SQL Editor (TEST, then PROD).
--   The DROPs trigger a "destructive operation" prompt: confirm Run.
--   Idempotent. On any error run ROLLBACK; alone before retrying.
--   Apply before the ADO-646 code ships. Code that ships first only logs a
--   pipeline_skips row per run (story_maintenance / maintenance_failed).
-- EXPECT: last result, one row: aging_fn = 1, rule_fn = 1, old_fn = 0,
--   lifecycle_index = 0, anon_can_age = false, service_can_age = true.
-- ROLLBACK: BEGIN;
--   DROP FUNCTION IF EXISTS public.age_story_lifecycle_states(integer, integer);
--   DROP FUNCTION IF EXISTS public.story_lifecycle_for(timestamptz, timestamptz, timestamptz);
--   CREATE INDEX IF NOT EXISTS ix_stories_lifecycle_state ON public.stories (lifecycle_state)
--     WHERE lifecycle_state IN ('emerging', 'growing', 'stable');
--   then paste migration 022 lines 260-300 (update_story_lifecycle_states) if wanted;
--   COMMIT; NOTIFY pgrst, 'reload schema'; and revert the RSS code (it records
--   a skip row per run without the function). Stories already aged keep their
--   states; set them back with UPDATE stories SET lifecycle_state = 'emerging'
--   only if clustering must ignore the stale rule again.
-- ============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP INDEX IF EXISTS public.ix_stories_lifecycle_state;
DROP FUNCTION IF EXISTS public.update_story_lifecycle_states();

CREATE OR REPLACE FUNCTION public.story_lifecycle_for(
  p_latest_article_at TIMESTAMPTZ,
  p_first_seen_at     TIMESTAMPTZ,
  p_now               TIMESTAMPTZ
)
RETURNS TEXT
LANGUAGE sql
STABLE
PARALLEL SAFE
SET search_path = public
AS $$
  SELECT CASE
    WHEN COALESCE(p_latest_article_at, p_first_seen_at) > p_now - INTERVAL '6 hours'   THEN 'emerging'
    WHEN COALESCE(p_latest_article_at, p_first_seen_at) > p_now - INTERVAL '48 hours'  THEN 'growing'
    WHEN COALESCE(p_latest_article_at, p_first_seen_at) > p_now - INTERVAL '120 hours' THEN 'stable'
    ELSE 'stale'                                         -- also no timestamp at all
  END;
$$;

COMMENT ON FUNCTION public.story_lifecycle_for(timestamptz, timestamptz, timestamptz) IS
  'ADO-646: the story aging rule (migration 022 thresholds), counted from the latest article, else first seen: emerging < 6 h, growing < 48 h, stable < 120 h, else stale. Used by age_story_lifecycle_states.';

-- The return columns changed while this migration was in review; CREATE OR REPLACE cannot change them.
DROP FUNCTION IF EXISTS public.age_story_lifecycle_states(integer, integer);

CREATE FUNCTION public.age_story_lifecycle_states(
  p_max_rows INTEGER DEFAULT 2000,
  p_max_ms   INTEGER DEFAULT 3000
)
RETURNS TABLE (rows_changed INTEGER, rows_skipped INTEGER, took_ms INTEGER, more_pending BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  t0      TIMESTAMPTZ := clock_timestamp();
  v_story RECORD;
  v_seen  INTEGER := 0;
  v_n     INTEGER;
BEGIN
  -- NULL means no limit (a NULL comparison skips the check)
  IF p_max_rows < 1 OR p_max_ms < 1 THEN
    RAISE EXCEPTION 'age_story_lifecycle_states: p_max_rows and p_max_ms must be NULL or at least 1, got % and %',
      p_max_rows, p_max_ms USING ERRCODE = '22023';
  END IF;

  rows_changed := 0;
  rows_skipped := 0;
  more_pending := false;

  FOR v_story IN
    SELECT s.id
      FROM public.stories s
     WHERE s.merged_into_story_id IS NULL
       AND s.lifecycle_state IN ('emerging', 'growing', 'stable', 'stale')
       AND s.lifecycle_state <> public.story_lifecycle_for(s.latest_article_published_at, s.first_seen_at, now())
     ORDER BY s.id DESC
     LIMIT p_max_rows
  LOOP
    v_seen := v_seen + 1;
    -- One row at a time, so the time check below can stop between rows. Lock it
    -- without waiting: a busy row is left for the next run.
    PERFORM 1 FROM public.stories s WHERE s.id = v_story.id FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN
      rows_skipped := rows_skipped + 1;
    ELSE
      -- The state is worked out again from the row as it is now: an article that
      -- attached since the loop started is taken into account.
      UPDATE public.stories s
         SET lifecycle_state = public.story_lifecycle_for(s.latest_article_published_at, s.first_seen_at, now())
       WHERE s.id = v_story.id
         AND s.merged_into_story_id IS NULL
         AND s.lifecycle_state IN ('emerging', 'growing', 'stable', 'stale')
         AND s.lifecycle_state <> public.story_lifecycle_for(s.latest_article_published_at, s.first_seen_at, now());
      GET DIAGNOSTICS v_n = ROW_COUNT;
      rows_changed := rows_changed + v_n;
    END IF;

    IF clock_timestamp() - t0 >= p_max_ms * INTERVAL '1 millisecond' THEN
      more_pending := true;
      EXIT;
    END IF;
  END LOOP;

  took_ms := (EXTRACT(EPOCH FROM (clock_timestamp() - t0)) * 1000)::integer;
  -- A full batch or a stop on time means there may be more; the caller asks
  -- again. At worst one extra call returns 0 rows and more_pending = false.
  more_pending := more_pending OR COALESCE(v_seen >= p_max_rows, false);
  RETURN NEXT;
END;
$$;

COMMENT ON FUNCTION public.age_story_lifecycle_states(integer, integer) IS
  'ADO-646: sets stories.lifecycle_state from story_lifecycle_for(). At most p_max_rows changed stories per call (newest id first), stopping after p_max_ms; NULL = no limit. Busy rows are skipped (SKIP LOCKED, rows_skipped), never waited for. Skips merged tombstones and the manual closed/archived states. more_pending = call again. Caller: scripts/rss/story-maintenance.js, every RSS run. service_role only.';

REVOKE ALL ON FUNCTION public.story_lifecycle_for(timestamptz, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.age_story_lifecycle_states(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.story_lifecycle_for(timestamptz, timestamptz, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.age_story_lifecycle_states(integer, integer) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- Verify: the new functions exist (service role only), the old one and the dead index are gone.
SELECT
  (SELECT COUNT(*) FROM pg_proc WHERE oid = to_regprocedure('public.age_story_lifecycle_states(integer, integer)'))::int AS aging_fn,
  (SELECT COUNT(*) FROM pg_proc WHERE oid = to_regprocedure('public.story_lifecycle_for(timestamptz, timestamptz, timestamptz)'))::int AS rule_fn,
  (SELECT COUNT(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'update_story_lifecycle_states')::int AS old_fn,
  (SELECT COUNT(*) FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'ix_stories_lifecycle_state')::int AS lifecycle_index,
  has_function_privilege('anon', 'public.age_story_lifecycle_states(integer, integer)', 'EXECUTE') AS anon_can_age,
  has_function_privilege('service_role', 'public.age_story_lifecycle_states(integer, integer)', 'EXECUTE') AS service_can_age;
