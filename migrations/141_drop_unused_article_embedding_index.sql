-- ============================================================================
-- 141: drop the unused article embedding search index (ADO-646)
-- WHY: ix_articles_emb_v1_hnsw is 219 MB of a 1,018 MB PROD database and has
--   never been used. Evidence (read-only, November 28, 2026):
--   - pg_stat_user_indexes.idx_scan = 0 on PROD (stats began August 4, 2025)
--     and 0 on TEST.
--   - Only 4 PROD functions read articles.embedding_v1: get_unclustered_articles,
--     merge_stories, recompute_story_from_members, recompute_story_centroids.
--     All fetch it by story membership (article_story join) or IS NOT NULL;
--     none has a distance operator (pg_proc.prosrc checked for <=> <-> <#>).
--   - The distance operator appears only on stories.centroid_embedding_v1
--     (find_similar_stories, get_clustering_judge_candidates,
--     get_embedding_similarities) and the same in a repo-wide grep (scripts,
--     edge functions, site, docs, agent prompts).
--   Every article insert and embedding write still pays to maintain it, and it
--   blocks HOT updates of articles.embedding_v1 (migration 143 nulls old ones).
-- FIX: DROP INDEX IF EXISTS. The story centroid index
--   (ix_stories_centroid_emb_v1_hnsw) is NOT touched.
-- APPLY: paste the whole file into the Supabase SQL Editor (TEST, then PROD).
--   The DROP triggers a "destructive operation" prompt: confirm Run.
--   Just before the PROD apply, re-check it is still unused (must be 0):
--     SELECT idx_scan FROM pg_stat_user_indexes WHERE indexrelname = 'ix_articles_emb_v1_hnsw';
--   and record the size before and after on ADO-646:
--     SELECT pg_size_pretty(pg_database_size(current_database()));
--   lock_timeout: if a long query holds articles, the DROP gives up after 5
--   seconds instead of queueing every other articles query behind it. Then
--   run ROLLBACK; and try again a minute later.
--   Idempotent. Any order with 142/143, but apply it before 143 so nulling old
--   embeddings does not write index entries for an index about to go.
-- EXPECT: last result, one row: article_hnsw_index = 0, centroid_hnsw_index = 1.
-- ROLLBACK (a few minutes; writes to articles wait while it builds):
--   CREATE INDEX IF NOT EXISTS ix_articles_emb_v1_hnsw ON public.articles
--     USING hnsw (embedding_v1 vector_cosine_ops) WITH (m = 16, ef_construction = 64);
-- ============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP INDEX IF EXISTS public.ix_articles_emb_v1_hnsw;

COMMIT;

-- Verify: the article index is gone, the story centroid index is still there.
SELECT
  (SELECT COUNT(*) FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'ix_articles_emb_v1_hnsw')::int AS article_hnsw_index,
  (SELECT COUNT(*) FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'ix_stories_centroid_emb_v1_hnsw')::int AS centroid_hnsw_index;
