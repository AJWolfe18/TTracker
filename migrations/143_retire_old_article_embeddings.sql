-- ============================================================================
-- 143: retire the embeddings of old stories' articles (ADO-646)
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
--   - The RSS run re-embeds every article whose embedding is NULL. It now skips
--     embedding_retired_at IS NOT NULL (scripts/rss-tracker-supabase.js), or it
--     would pay OpenAI to undo this and pull each article's content (egress).
-- FIX:
--   - articles.embedding_retired_at: when the embedding was retired. NULL for
--     every other article.
--   - retire_old_article_embeddings(p_after_story_id, p_max_stories, p_max_ms):
--     walks stories in id order after p_after_story_id (cursor pagination: on
--     PROD any full candidate scan costs 1-3 s, so each call continues where the
--     last one stopped instead of searching again). For each story, in one
--     UPDATE, sets embedding_v1 = NULL on ALL of its articles when
--       its newest article (published_at, else created_at) is 30+ days old, AND
--       it was first seen 7+ days ago (the Judge window).
--     Stories whose latest_article_published_at is newer than 30 days are not
--     even looked at (the column equals the newest published_at on every PROD
--     story; the UPDATE checks the articles themselves). Whole stories only: the
--     30-day rule is checked inside the UPDATE, against the story's articles as
--     they are then. Articles in no story are never touched. Idempotent.
--     Looks at up to p_max_stories stories per call and stops after p_max_ms;
--     next_story_id is the cursor for the next call, more_pending = call again.
--     0 (or NULL), NULL, NULL = everything in one call (SQL Editor only).
--   Runs on Sundays (UTC) from every RSS run (scripts/rss/story-maintenance.js):
--   the first Sunday run does the week's work, later ones find nothing to clear.
--   The freed space is reused by new rows; the file only shrinks after the
--   one-time VACUUM FULL articles in the ADO-646 runbook.
-- APPLY: paste the whole file into the Supabase SQL Editor (TEST, then PROD).
--   If asked "Run with/without RLS", choose without (no table is created).
--   Idempotent. On any error run ROLLBACK; alone before retrying.
--   Order with the code is safe either way (the RSS code falls back to its old
--   query while the column is missing). But never call the function before the
--   ADO-646 code is live: the old RSS code would re-embed what it retires.
--   lock_timeout: the ADD COLUMN needs a moment's exclusive lock on articles;
--   if a long query holds it, run ROLLBACK; and retry a minute later.
-- EXPECT: last result, one row: retired_col = 1, retire_fn = 1,
--   anon_can_retire = false, service_can_retire = true.
-- ROLLBACK: first revert the ADO-646 code, then BEGIN;
--   DROP FUNCTION IF EXISTS public.retire_old_article_embeddings(bigint, integer, integer);
--   ALTER TABLE public.articles DROP COLUMN IF EXISTS embedding_retired_at;
--   COMMIT; NOTIFY pgrst, 'reload schema';
--   Retired embeddings are gone. To get them back, drop the column (above) and
--   the RSS run re-embeds 100 articles per run (about $0.25 for all of them).
-- ============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.articles ADD COLUMN IF NOT EXISTS embedding_retired_at TIMESTAMPTZ;

COMMENT ON COLUMN public.articles.embedding_retired_at IS
  'ADO-646: when retire_old_article_embeddings() cleared embedding_v1 (its story went 30+ days without a new article). NULL = never retired. The RSS run does not re-embed retired articles.';

CREATE OR REPLACE FUNCTION public.retire_old_article_embeddings(
  p_after_story_id BIGINT  DEFAULT 0,
  p_max_stories    INTEGER DEFAULT 5000,
  p_max_ms         INTEGER DEFAULT 3000
)
RETURNS TABLE (stories_cleared INTEGER, articles_cleared INTEGER, took_ms INTEGER, more_pending BOOLEAN, next_story_id BIGINT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  t0            TIMESTAMPTZ := clock_timestamp();
  v_old_before  TIMESTAMPTZ := now() - INTERVAL '30 days';  -- newest article older than this
  v_judge_since TIMESTAMPTZ := now() - INTERVAL '7 days';   -- Judge window: never touched
  v_story       RECORD;
  v_seen        INTEGER := 0;
  v_n           INTEGER;
BEGIN
  -- NULL means no limit (a NULL comparison skips the check)
  IF p_max_stories < 1 OR p_max_ms < 1 THEN
    RAISE EXCEPTION 'retire_old_article_embeddings: p_max_stories and p_max_ms must be NULL or at least 1, got % and %',
      p_max_stories, p_max_ms USING ERRCODE = '22023';
  END IF;

  stories_cleared  := 0;
  articles_cleared := 0;
  more_pending     := false;
  next_story_id    := COALESCE(p_after_story_id, 0);

  FOR v_story IN
    SELECT s.id
      FROM public.stories s
     WHERE s.id > COALESCE(p_after_story_id, 0)
       AND s.first_seen_at < v_judge_since                     -- NULL first_seen_at: never
       AND s.latest_article_published_at < v_old_before        -- quick filter; the UPDATE decides
     ORDER BY s.id
     LIMIT p_max_stories
  LOOP
    -- The whole story in one statement, or none of it.
    UPDATE public.articles a
       SET embedding_v1 = NULL,
           embedding_retired_at = now()
      FROM public.article_story asg
     WHERE asg.story_id = v_story.id
       AND a.id = asg.article_id
       AND a.embedding_v1 IS NOT NULL
       AND NOT EXISTS (
         SELECT 1
           FROM public.article_story x
           JOIN public.articles b ON b.id = x.article_id
          WHERE x.story_id = v_story.id
            AND COALESCE(b.published_at, b.created_at) >= v_old_before
       );
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n > 0 THEN
      stories_cleared  := stories_cleared + 1;
      articles_cleared := articles_cleared + v_n;
    END IF;
    v_seen        := v_seen + 1;
    next_story_id := v_story.id;

    IF clock_timestamp() - t0 >= p_max_ms * INTERVAL '1 millisecond' THEN
      more_pending := true;
      EXIT;
    END IF;
  END LOOP;

  took_ms      := (EXTRACT(EPOCH FROM (clock_timestamp() - t0)) * 1000)::integer;
  more_pending := more_pending OR COALESCE(v_seen >= p_max_stories, false);
  RETURN NEXT;
END;
$$;

COMMENT ON FUNCTION public.retire_old_article_embeddings(bigint, integer, integer) IS
  'ADO-646: sets articles.embedding_v1 = NULL (and embedding_retired_at) for ALL articles of stories whose newest article is 30+ days old and that were first seen 7+ days ago. Whole stories only. Walks stories by id after p_after_story_id: at most p_max_stories per call, stopping after p_max_ms; NULL = no limit. Returns next_story_id (the cursor for the next call) and more_pending. Caller: scripts/rss/story-maintenance.js (Sunday RSS runs). service_role only.';

REVOKE ALL ON FUNCTION public.retire_old_article_embeddings(bigint, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.retire_old_article_embeddings(bigint, integer, integer) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- Verify: the column and the function exist, service role only.
SELECT
  (SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'articles' AND column_name = 'embedding_retired_at')::int AS retired_col,
  (SELECT COUNT(*) FROM pg_proc WHERE oid = to_regprocedure('public.retire_old_article_embeddings(bigint, integer, integer)'))::int AS retire_fn,
  has_function_privilege('anon', 'public.retire_old_article_embeddings(bigint, integer, integer)', 'EXECUTE') AS anon_can_retire,
  has_function_privilege('service_role', 'public.retire_old_article_embeddings(bigint, integer, integer)', 'EXECUTE') AS service_can_retire;
