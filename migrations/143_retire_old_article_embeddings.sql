-- ============================================================================
-- 143: retire the embeddings of old stories' articles, once a week (ADO-646)
-- WHY: article embeddings are only needed while a story can still change.
--   Clustering compares a NEW article with story centroids (stories keep theirs),
--   and the Judge only pairs stories first seen in the last 7 days
--   (get_clustering_judge_candidates: both stories, p_days = 7 in
--   scripts/clustering/judge-publish.js). On PROD, November 28, 2026,
--   24,685 of 28,805 embeddings (about 145 MB) belong to 16,733 stories whose
--   newest article is 30+ days old.
--   What still reads articles.embedding_v1, and why NULL is safe there:
--   - merge_stories and recompute_story_from_members (merge, unmerge, admin
--     Combine) average the non-NULL embeddings and COALESCE to the old centroid
--     when there are none, so an all-retired story keeps its centroid. When a
--     retired story is combined with a live one, or an old story is reopened by
--     a new article and later recomputed, the centroid is the average of the
--     articles that still have embeddings: the recent coverage. Accepted: both
--     are rare (the Judge never pairs old stories) and new articles are compared
--     with exactly that recent coverage.
--   - recompute_story_centroids (manual, not scheduled) only touches stories
--     that have at least one embedding, so retired stories keep their centroid.
--   - get_unclustered_articles wants unattached articles; retired ones are all
--     attached (article_story).
--   - The RSS run embeds every article whose embedding is NULL. It now skips
--     embedding_retired_at IS NOT NULL, and its save does too
--     (scripts/rss-tracker-supabase.js), or it would pay OpenAI to undo this and
--     pull each article's content (egress).
-- FIX:
--   - articles.embedding_retired_at: when the article was retired. NULL for
--     every other article.
--   - The rule, in ONE statement per story: a story is retirable when it was
--     first seen 7+ days ago (the Judge window) AND its newest article, by
--     published_at else created_at, is 30+ days old (read from the articles
--     themselves, never from a cached column). Then EVERY article of the story
--     is retired: embedding_v1 = NULL and embedding_retired_at set (kept if
--     already set), including articles that never had an embedding, so the RSS
--     run never embeds them either. Whole stories only. Articles in no story are
--     never touched.
--   - retire_old_article_embeddings(p_max_stories, p_max_ms, p_force) works
--     through all stories in id order, one weekly PASS at a time. Its place in
--     the pass is kept in maintenance_cursors (new, one row), so each call and
--     each RSS run continues where the last one stopped (a full candidate scan
--     costs 1-3 s on PROD, and restarting from the first story every run would
--     never reach the last ones once the pass outgrows a run's time). When a pass
--     ends, the next one starts 7 days later; until then a call returns at once
--     (more_pending = false). p_force = true starts a new pass now.
--   - Safe next to merges: before writing a story it takes the story row lock
--     that merge_stories and unmerge_story take before they move articles
--     (migrations 102, 105, 107), with NOWAIT. So membership cannot change under
--     the write, and a story a merge holds is skipped, not waited for.
--   - No lock waits: each story is its own sub-block that takes, in this order and
--     all with NOWAIT, the story row and then every article row it will change,
--     before it writes. Any of them busy (a merge, an admin edit) undoes and
--     skips the whole story (stories_skipped), done in the next pass.
--     lock_timeout 500 ms is only a safety net. In a batched call, a story with
--     over 1,000 rows to change (counted after the story lock, so a merge cannot
--     grow it) is left for a hand-run with NULL limits (big_stories_skipped;
--     PROD's largest story has 160 articles), so one story's write stays small. The cursor
--     row is seeded here and taken with SKIP LOCKED: a second caller gets
--     busy = true at once. So a lock can never push a call toward the ~8 s limit.
--   - Per call: at most p_max_stories stories looked at, stopping after p_max_ms
--     (NULL = no limit, SQL Editor only). more_pending = the pass is not done.
--     embeddings_cleared counts vectors set to NULL, articles_stamped counts
--     rows that got embedding_retired_at.
--   The RSS run calls it every run (scripts/rss/story-maintenance.js).
--   The freed space is reused by new rows; the file only shrinks after the
--   one-time VACUUM FULL articles in the ADO-646 runbook.
-- APPLY: paste the whole file into the Supabase SQL Editor (TEST, then PROD).
--   If asked "Run with/without RLS", choose with (maintenance_cursors turns RLS on).
--   Idempotent. On any error run ROLLBACK; alone before retrying.
--   Order with the code is safe either way (the RSS code falls back to its old
--   queries while the column is missing). But never call the function before
--   the ADO-646 code is live: the old RSS code would re-embed what it retires.
--   lock_timeout: the ADD COLUMN needs a moment's exclusive lock on articles;
--   if a long query holds it, run ROLLBACK; and retry a minute later.
-- EXPECT: last result, one row: retired_col = 1, cursors_table = 1, rls_on = true,
--   retire_fn = 1, anon_can_retire = false, service_can_retire = true.
-- ROLLBACK: first revert the ADO-646 code, then BEGIN;
--   DROP FUNCTION IF EXISTS public.retire_old_article_embeddings(integer, integer, boolean);
--   DROP TABLE IF EXISTS public.maintenance_cursors;
--   ALTER TABLE public.articles DROP COLUMN IF EXISTS embedding_retired_at;
--   COMMIT; NOTIFY pgrst, 'reload schema';
--   Retired embeddings are gone. To get them back, drop the column (above) and
--   the RSS run re-embeds 100 articles per run (about $0.25 for all of them).
-- ============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.articles ADD COLUMN IF NOT EXISTS embedding_retired_at TIMESTAMPTZ;

COMMENT ON COLUMN public.articles.embedding_retired_at IS
  'ADO-646: when retire_old_article_embeddings() retired the article (its whole story went 30+ days without a new article): embedding_v1 is NULL from then on. NULL = never retired. The RSS run never embeds a retired article.';

-- Where a batched maintenance job is in its pass. Written only by the job's own function.
CREATE TABLE IF NOT EXISTS public.maintenance_cursors (
  job               TEXT        PRIMARY KEY CHECK (job ~ '^[a-z_]{1,60}$'),
  after_id          BIGINT      NOT NULL DEFAULT 0,  -- last id done in the current pass; 0 = no pass running
  pass_completed_at TIMESTAMPTZ,                     -- when the last full pass ended
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE public.maintenance_cursors IS
  'ADO-646: the place of a batched maintenance job in its pass (after_id) and when its last pass ended, so the job resumes across calls and RSS runs. One row per job; written only by the job function (retire_old_article_embeddings). service_role only.';

ALTER TABLE public.maintenance_cursors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.maintenance_cursors FROM PUBLIC, anon, authenticated;

-- Seeded here, so the function never has to insert it (an insert can wait on a concurrent one).
INSERT INTO public.maintenance_cursors (job) VALUES ('retire_old_article_embeddings') ON CONFLICT (job) DO NOTHING;

-- Earlier review drafts of this migration had other signatures; none was applied anywhere.
DROP FUNCTION IF EXISTS public.retire_old_article_embeddings(integer, integer);
DROP FUNCTION IF EXISTS public.retire_old_article_embeddings(bigint, integer, integer);
DROP FUNCTION IF EXISTS public.retire_old_article_embeddings(integer, integer, boolean);

CREATE FUNCTION public.retire_old_article_embeddings(
  p_max_stories INTEGER DEFAULT 5000,
  p_max_ms      INTEGER DEFAULT 3000,
  p_force       BOOLEAN DEFAULT false
)
RETURNS TABLE (
  stories_cleared    INTEGER,  -- stories with at least one article changed
  embeddings_cleared INTEGER,  -- vectors set to NULL
  articles_stamped   INTEGER,  -- rows that got embedding_retired_at
  stories_skipped    INTEGER,  -- a needed row was busy in another transaction; done next pass
  big_stories_skipped INTEGER, -- over c_max_story_rows rows to change: left for a hand-run (NULL limits)
  busy               BOOLEAN,  -- another call holds the pass right now; this one did nothing
  took_ms            INTEGER,
  more_pending       BOOLEAN   -- the pass is not finished: call again
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
-- Any lock this function needs and cannot get within 500 ms (a merge or an admin edit
-- holding an article) skips that story instead of waiting toward the API's ~8 s limit.
SET lock_timeout = '500ms'
AS $$
DECLARE
  c_job      CONSTANT TEXT := 'retire_old_article_embeddings';
  -- Keeps one story's write well inside a call (PROD's largest story has 160 articles).
  c_max_story_rows CONSTANT INTEGER := 1000;
  v_todo     INTEGER;
  t0         TIMESTAMPTZ := clock_timestamp();
  v_after    BIGINT;
  v_done_at  TIMESTAMPTZ;
  v_story_id BIGINT;
  v_seen     INTEGER := 0;
  v_cleared  INTEGER;
  v_stamped  INTEGER;
BEGIN
  -- NULL means no limit (a NULL comparison skips the check)
  IF p_max_stories < 1 OR p_max_ms < 1 THEN
    RAISE EXCEPTION 'retire_old_article_embeddings: p_max_stories and p_max_ms must be NULL or at least 1, got % and %',
      p_max_stories, p_max_ms USING ERRCODE = '22023';
  END IF;

  stories_cleared := 0; embeddings_cleared := 0; articles_stamped := 0;
  stories_skipped := 0; big_stories_skipped := 0;
  busy := false;
  more_pending := false;

  -- The pass's place, locked without waiting. If another call holds it (an RSS run and
  -- a hand-run at the same time), this one leaves the work to that one.
  SELECT after_id, pass_completed_at INTO v_after, v_done_at
    FROM public.maintenance_cursors WHERE job = c_job FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    busy := true;
    took_ms := (EXTRACT(EPOCH FROM (clock_timestamp() - t0)) * 1000)::integer;
    RETURN NEXT;
    RETURN;
  END IF;

  -- Between passes: the next one starts 7 days after the last one ended.
  IF v_after = 0 AND v_done_at > now() - INTERVAL '7 days' AND NOT COALESCE(p_force, false) THEN
    took_ms := (EXTRACT(EPOCH FROM (clock_timestamp() - t0)) * 1000)::integer;
    RETURN NEXT;
    RETURN;
  END IF;

  FOR v_story_id IN
    SELECT s.id FROM public.stories s
     WHERE s.id > v_after
     ORDER BY s.id
     LIMIT p_max_stories
  LOOP
    v_seen  := v_seen + 1;
    v_after := v_story_id;

    -- Anything left to retire in this story? (cheap, no locks)
    IF EXISTS (SELECT 1 FROM public.article_story x JOIN public.articles a ON a.id = x.article_id
                WHERE x.story_id = v_story_id AND (a.embedding_v1 IS NOT NULL OR a.embedding_retired_at IS NULL)) THEN
      BEGIN
        -- 1. The lock merge_stories and unmerge_story take on a story before they move its
        --    articles (migrations 102, 105, 107). From here no merge can change this story's
        --    membership; if one holds it now, skip (NOWAIT).
        PERFORM 1 FROM public.stories WHERE id = v_story_id FOR UPDATE NOWAIT;
        -- 2. Every row the write will change, taken now without waiting, so the write below
        --    never waits on a row. Batched calls take at most one row over the cap.
        SELECT COUNT(*) INTO v_todo FROM (
          SELECT 1 FROM public.article_story x JOIN public.articles a ON a.id = x.article_id
           WHERE x.story_id = v_story_id AND (a.embedding_v1 IS NOT NULL OR a.embedding_retired_at IS NULL)
           LIMIT CASE WHEN p_max_ms IS NULL THEN NULL ELSE c_max_story_rows + 1 END
             FOR UPDATE OF a NOWAIT) todo;

        IF v_todo > c_max_story_rows AND p_max_ms IS NOT NULL THEN
          big_stories_skipped := big_stories_skipped + 1;
        ELSE
          -- 3. The rule and the write in one statement: the whole story, or none of it.
          WITH members AS (
            SELECT a.id,
                   a.embedding_v1 IS NOT NULL     AS has_vector,
                   a.embedding_retired_at IS NULL AS unstamped,
                   COALESCE(a.published_at, a.created_at) AS article_at
              FROM public.article_story x
              JOIN public.articles a ON a.id = x.article_id
             WHERE x.story_id = v_story_id
          ),
          retirable AS (
            SELECT 1
              FROM public.stories s
             WHERE s.id = v_story_id
               AND s.first_seen_at < now() - INTERVAL '7 days'                    -- Judge window (NULL: never)
               AND (SELECT MAX(m.article_at) FROM members m) < now() - INTERVAL '30 days'
          ),
          changed AS (
            UPDATE public.articles a
               SET embedding_v1         = NULL,
                   embedding_retired_at = COALESCE(a.embedding_retired_at, now())
              FROM members m
             WHERE a.id = m.id
               AND (m.has_vector OR m.unstamped)
               AND EXISTS (SELECT 1 FROM retirable)
            RETURNING m.has_vector, m.unstamped
          )
          SELECT COUNT(*) FILTER (WHERE has_vector), COUNT(*) FILTER (WHERE unstamped)
            INTO v_cleared, v_stamped
            FROM changed;

          IF v_cleared + v_stamped > 0 THEN
            stories_cleared := stories_cleared + 1;
          END IF;
          embeddings_cleared := embeddings_cleared + v_cleared;
          articles_stamped   := articles_stamped + v_stamped;
        END IF;
      EXCEPTION WHEN lock_not_available THEN
        -- A merge holds the story, or another transaction holds one of its rows: this story's
        -- write is undone as a whole and waits for the next pass.
        stories_skipped := stories_skipped + 1;
      END;
    END IF;

    IF clock_timestamp() - t0 >= p_max_ms * INTERVAL '1 millisecond' THEN
      more_pending := true;
      EXIT;
    END IF;
  END LOOP;

  more_pending := more_pending OR COALESCE(v_seen >= p_max_stories, false);
  IF more_pending THEN
    UPDATE public.maintenance_cursors SET after_id = v_after, updated_at = now() WHERE job = c_job;
  ELSE
    -- Walked past the last story: the pass is done.
    UPDATE public.maintenance_cursors SET after_id = 0, pass_completed_at = now(), updated_at = now() WHERE job = c_job;
  END IF;

  took_ms := (EXTRACT(EPOCH FROM (clock_timestamp() - t0)) * 1000)::integer;
  RETURN NEXT;
END;
$$;

COMMENT ON FUNCTION public.retire_old_article_embeddings(integer, integer, boolean) IS
  'ADO-646: weekly pass over all stories (place kept in maintenance_cursors). Retires EVERY article of each story first seen 7+ days ago whose newest article (published_at, else created_at) is 30+ days old: embedding_v1 = NULL, embedding_retired_at set (kept if set). Whole stories only, decided from the articles in the same statement. A story whose rows stay locked for 500 ms is skipped as a whole (stories_skipped) until the next pass; busy = another call holds the pass. At most p_max_stories per call, stopping after p_max_ms; NULL = no limit. A new pass starts 7 days after the last one ended, or now with p_force. Caller: scripts/rss/story-maintenance.js (every RSS run). service_role only.';

REVOKE ALL ON FUNCTION public.retire_old_article_embeddings(integer, integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.retire_old_article_embeddings(integer, integer, boolean) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- Verify: the column, the cursor table (RLS on) and the function exist, service role only.
SELECT
  (SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'articles' AND column_name = 'embedding_retired_at')::int AS retired_col,
  (to_regclass('public.maintenance_cursors') IS NOT NULL)::int AS cursors_table,
  (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.maintenance_cursors')) AS rls_on,
  (SELECT COUNT(*) FROM pg_proc WHERE oid = to_regprocedure('public.retire_old_article_embeddings(integer, integer, boolean)'))::int AS retire_fn,
  has_function_privilege('anon', 'public.retire_old_article_embeddings(integer, integer, boolean)', 'EXECUTE') AS anon_can_retire,
  has_function_privilege('service_role', 'public.retire_old_article_embeddings(integer, integer, boolean)', 'EXECUTE') AS service_can_retire;
