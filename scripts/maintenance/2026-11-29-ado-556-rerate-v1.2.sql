-- ADO-556 one-off: re-rate recent high-stakes stories under Stories agent prompt claude-v1.2.
--
-- WHY: prompt v1.1 under-rated acts that were later stopped (ballot-blocking suits, a deported
-- citizen, a defied court order sat at 3). v1.2 (PR #212, November 29, 2026) judges the act.
-- The candidate RPC (stories_needing_enrichment, migration 124) never re-offers an unchanged
-- story, so these need a nudge.
--
-- HOW: add two keys to enrichment_meta: last_attempt_status = 'failed' (puts the story in the RPC's
-- retry branch; only that RPC reads the key) and rerate_requested (a marker so progress can tell a
-- queued story from a real failure). Everything else stays:
-- - last_enriched_at and the evidence watermark are untouched, so the RPC still lists every
--   unread article or Judge merge in new_article_ids. An article that attaches while the story
--   waits makes it a 'new_articles' candidate with that article listed (an earlier draft NULLed
--   last_enriched_at, which hid such articles: Codex rounds 1-2).
-- - The RPC orders by last_enriched_at, so these weeks-old stories run after brand-new ones.
-- - summary_neutral stays, so the story stays on the site with its current copy. The agent's
--   success PATCH replaces enrichment_meta whole (prompt_version 'claude-v1.2', both keys gone). A
--   failed attempt keeps the old copy and retries under the normal 3-attempt cap.
--
-- TARGET (Josh, November 29, 2026): 152 story ids FROZEN below, so progress is counted against a
-- fixed list even after a re-rate changes a story's rating or category (Codex round 1). Picked on
-- November 29, 2026: active, Claude-agent copy not yet v1.2, first seen October 30 to November 29,
-- 2026, categories democracy_elections / justice_legal / civil_liberties (deportations land in
-- civil_liberties), rated 3, with at least one linked article.
--
-- BATCHES of 20 (runs on November 26-29 used 0-25 of the agent's 40 slots). A batch queues only
-- when no listed story the RPC can still pick is waiting, so batches never pile up, and a story the
-- Judge merged away (or that lost its articles) never blocks the rest (Codex round 2).
--
-- Run on PROD with the Supabase CLI v3 (see CLAUDE.md "Database Migrations"), one statement
-- per call.

-- 1. PROGRESS against the frozen list (re-run any time). One bucket per story; buckets add to 152.
--    rerated       done: a completed v1.2 run is in the agent's log (stays done even if a LATER
--                  attempt fails, Codex round 3)
--    waiting       queued; a coming Stories run picks it up (oldest-enriched first, after new stories)
--    failed_retry  the agent's attempt failed; it retries under the normal 3-attempt cap
--    failed_capped failed 3 times; the RPC retries it only if new evidence arrives
--    gone          merged away, closed, or lost its articles (the RPC will not pick it)
--    not_queued    not queued yet
--    missing       no such row
WITH target(id) AS (SELECT unnest('{19542,19458,19443,19442,19424,19422,19420,19417,19410,19409,19408,19401,19400,19375,19371,19357,19356,19354,19300,19297,19284,19282,19269,19258,19252,19251,19247,19239,19236,19234,19230,19227,19223,19219,19214,19190,19188,19185,19176,19174,19173,19154,19141,19125,19123,19121,19100,19089,19086,19081,19079,19057,19054,19044,19024,19009,19003,18988,18968,18967,18906,18897,18895,18881,18870,18864,18847,18844,18835,18827,18819,18806,18803,18786,18761,18729,18697,18686,18684,18659,18652,18644,18636,18610,18521,18508,18496,18492,18491,18479,18465,18431,18428,18378,18367,18342,18340,18325,18313,18238,18199,18182,18174,18163,18151,18143,18130,18097,18094,18091,18089,18026,18012,18005,17981,17967,17963,17937,17878,17870,17861,17826,17761,17760,17737,17735,17731,17698,17660,17647,17639,17637,17576,17555,17546,17539,17534,17509,17499,17488,17482,17477,17458,17450,17445,17435,17419,17410,17393,17386,17378,17377}'::bigint[])),
classified AS (
  SELECT CASE
           WHEN s.id IS NULL                                                    THEN 'missing'
           WHEN EXISTS (SELECT 1 FROM public.stories_enrichment_log l
                         WHERE l.story_id = s.id AND l.prompt_version = 'claude-v1.2'
                           AND l.status = 'completed')                          THEN 'rerated'
           WHEN s.status <> 'active'
                OR NOT EXISTS (SELECT 1 FROM public.article_story a WHERE a.story_id = s.id) THEN 'gone'
           WHEN s.enrichment_meta ? 'rerate_requested'                          THEN 'waiting'
           WHEN s.enrichment_meta->>'last_attempt_status' = 'failed'
                AND COALESCE(s.enrichment_failure_count, 0) >= 3                THEN 'failed_capped'
           WHEN s.enrichment_meta->>'last_attempt_status' = 'failed'            THEN 'failed_retry'
           ELSE 'not_queued'
         END AS bucket
    FROM target t
    LEFT JOIN public.stories s ON s.id = t.id
)
SELECT bucket, count(*) AS stories FROM classified GROUP BY bucket ORDER BY bucket;

-- 2. BATCH: queue the next 20 of the list, newest first. Returns the queued ids: expect 20 rows,
--    or 0 rows while an earlier batch is still waiting (step 1 shows it; try after the next run).
WITH target(id) AS (SELECT unnest('{19542,19458,19443,19442,19424,19422,19420,19417,19410,19409,19408,19401,19400,19375,19371,19357,19356,19354,19300,19297,19284,19282,19269,19258,19252,19251,19247,19239,19236,19234,19230,19227,19223,19219,19214,19190,19188,19185,19176,19174,19173,19154,19141,19125,19123,19121,19100,19089,19086,19081,19079,19057,19054,19044,19024,19009,19003,18988,18968,18967,18906,18897,18895,18881,18870,18864,18847,18844,18835,18827,18819,18806,18803,18786,18761,18729,18697,18686,18684,18659,18652,18644,18636,18610,18521,18508,18496,18492,18491,18479,18465,18431,18428,18378,18367,18342,18340,18325,18313,18238,18199,18182,18174,18163,18151,18143,18130,18097,18094,18091,18089,18026,18012,18005,17981,17967,17963,17937,17878,17870,17861,17826,17761,17760,17737,17735,17731,17698,17660,17647,17639,17637,17576,17555,17546,17539,17534,17509,17499,17488,17482,17477,17458,17450,17445,17435,17419,17410,17393,17386,17378,17377}'::bigint[])),
batch AS (
  SELECT s.id
    FROM target t
    JOIN public.stories s ON s.id = t.id
   WHERE s.status = 'active'
     AND s.summary_neutral IS NOT NULL
     AND s.last_enriched_at IS NOT NULL
     AND s.enrichment_meta->>'source' = 'claude-agent'
     AND s.enrichment_meta->>'prompt_version' IS DISTINCT FROM 'claude-v1.2'
     AND s.enrichment_meta->>'last_attempt_status' IS DISTINCT FROM 'failed'
     AND COALESCE(s.enrichment_failure_count, 0) < 3
     -- the RPC skips empty clusters
     AND EXISTS (SELECT 1 FROM public.article_story a WHERE a.story_id = s.id)
     -- one batch at a time: no listed story the RPC can still pick is waiting
     AND NOT EXISTS (SELECT 1
                       FROM target t2
                       JOIN public.stories s2 ON s2.id = t2.id
                      WHERE s2.enrichment_meta ? 'rerate_requested'
                        AND s2.status = 'active'
                        AND EXISTS (SELECT 1 FROM public.article_story a2 WHERE a2.story_id = s2.id))
   ORDER BY s.id DESC
   LIMIT 20
   FOR UPDATE OF s SKIP LOCKED
)
UPDATE public.stories s
   SET enrichment_meta = s.enrichment_meta
                         || jsonb_build_object('last_attempt_status', 'failed',
                                               'rerate_requested', 'ADO-556 claude-v1.2')
  FROM batch
 WHERE s.id = batch.id
RETURNING s.id;
