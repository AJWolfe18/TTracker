-- ============================================================================
-- 145: drop the retired job queue (ADO-653)
-- WHY: TTRC-266 replaced the job-queue pipeline with the inline RSS run
--   (scripts/rss-tracker-supabase.js), and ADO-643 deleted the worker. Nothing
--   has processed public.job_queue since: on November 28, 2026 PROD held 28,434
--   rows (11 MB), all 'story.cluster' / 'pending', none ever processed; TEST
--   held 9,637 rows (8 MB), last one processed November 3, 2025. The table
--   still grew because the article upsert, and on TEST an articles trigger,
--   wrote a job for every new article that nobody would ever read.
-- EVIDENCE (read-only, TEST and PROD, November 28, 2026):
--   - Writers: upsert_article_and_enqueue_jobs (10 args, the RPC
--     scripts/rss/fetch_feed.js calls; PROD has the migration-130 body, TEST
--     the migration-032 body), TEST's 14-arg overload of it (migration 031,
--     called by nothing), and TEST's trigger_enqueue_clustering on articles
--     (migration 006).
--   - Readers: only the dead RPCs listed in PART C and the TEST view
--     admin.feed_activity_hints (nothing in the repo reads it).
--   - No pg_cron (the extension is not installed on either). No other
--     function, view or foreign key refers to job_queue.
--   - Code: the only callers left were dead scripts, the health-check steps
--     and the rss-enqueue / queue-stats edge functions, all removed in the
--     same change (ADO-653).
-- FIX, one transaction:
--   A) upsert_article_and_enqueue_jobs keeps its name, signature, grants and
--      article writes, and stops writing jobs. It returns
--      {article_id, is_new}; the job_* keys are gone (fetch_feed.js no longer
--      reads them). Each environment keeps its own body (PROD 130, TEST 032):
--      this migration does not change what either one writes to articles.
--   B) TEST: the 14-arg overload and the articles trigger are dropped.
--   C) A guard stops the migration if any function still mentions job_queue,
--      then the view, the dead RPCs, the table and its trigger functions are
--      dropped. No CASCADE: anything else that depends on them makes the
--      migration fail instead of disappearing with it.
-- APPLY: ONLY AFTER this change's rss-health-check.yml is on main. Until then
--   the scheduled health check on main runs scripts/preflight-check.js against
--   TEST and goes red every 6 hours once the RPCs are gone. Then paste the
--   whole file into the Supabase SQL Editor (TEST, then PROD), between RSS
--   runs. Confirm the "destructive operation" prompt. Idempotent.
--   On any error run ROLLBACK; alone, read the message (it names what still
--   uses the queue) and stop. Undeploy the rss-enqueue and queue-stats edge
--   functions afterwards (their code was removed from the repo; they only
--   wrote to or read this table).
-- EXPECT: last result, one row: job_queue_exists = false,
--   feed_activity_hints_exists = false, dead_functions_left = 0,
--   functions_mentioning_job_queue = 0, articles_enqueue_trigger = false,
--   upsert_overloads = 1.
-- ROLLBACK: the rows are not restored (inert jobs nothing read). Structure:
--   job_queue as in docs/database/prod_base_schema_REFERENCE.sql; the RPCs
--   from migrations 002, 009, 012-017, 018c, 029, 039; TEST's articles
--   trigger from 006 and the view from
--   docs/archive/rss-deployment-historical/RSS v2/05_migration_029_views.sql;
--   the upsert: PROD = the inner CREATE of migration 130 (between its $fn$
--   markers), TEST = migrations 031 and 032. TEST's job_queue trigger helpers
--   (_job_queue_sync_feed_id, job_queue_sync_legacy_type,
--   enqueue_clustering_job) were never in a migration and only served the
--   table.
-- ============================================================================

SET lock_timeout = '5s';

BEGIN;

-- ----------------------------------------------------------------------------
-- PART A: the article upsert stops writing jobs
-- ----------------------------------------------------------------------------
DO $migration$
DECLARE
  v_fn  regprocedure := to_regprocedure(
    'public.upsert_article_and_enqueue_jobs(text,text,text,timestamp with time zone,text,text,text,text,boolean,jsonb)');
  v_src text;
BEGIN
  IF v_fn IS NULL THEN
    RAISE EXCEPTION 'upsert_article_and_enqueue_jobs(10 args) not found - nothing changed';
  END IF;
  SELECT prosrc INTO v_src FROM pg_proc WHERE oid = v_fn;

  IF v_src !~* 'job_queue' THEN
    RAISE NOTICE 'upsert_article_and_enqueue_jobs already writes no jobs - skipped';

  -- PROD: the migration-130 body, minus the story.cluster job
  ELSIF v_src ~ 'IS NOT DISTINCT FROM articles\.feed_id' THEN
    EXECUTE $prod$
CREATE OR REPLACE FUNCTION public.upsert_article_and_enqueue_jobs(p_url text, p_title text, p_content text, p_published_at timestamp with time zone, p_feed_id text, p_source_name text, p_source_domain text, p_content_type text DEFAULT 'news_report'::text, p_is_opinion boolean DEFAULT false, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'extensions'
AS $function$
DECLARE
  v_url_hash text;
  v_article_id text;
  v_is_new boolean;
  v_published_date date;
BEGIN
  -- Validate required fields
  IF p_url IS NULL OR p_title IS NULL THEN
    RAISE EXCEPTION 'URL and title are required';
  END IF;

  -- Generate URL hash (since JS doesn't pass it)
  v_url_hash := encode(digest(p_url, 'sha256'), 'hex');

  -- Calculate published date for constraint
  v_published_date := (p_published_at AT TIME ZONE 'UTC')::date;

  -- Upsert article (ADO-597: content is stored, capped at 5,000 chars; excerpt stays its first 500)
  -- (ADO-600: feed_id and metadata are stored; opinion_flag deliberately not written yet)
  -- (ADO-653: no clustering job any more; the inline RSS run clusters new articles itself)
  INSERT INTO public.articles (
    id,
    url,
    url_hash,
    title,
    source_name,
    source_domain,
    published_at,
    published_date,
    excerpt,
    content,
    content_type,
    feed_id,
    metadata,
    created_at,
    updated_at
  )
  VALUES (
    'art-' || gen_random_uuid()::text,
    p_url,
    v_url_hash,
    p_title,
    p_source_name,
    p_source_domain,
    p_published_at,
    v_published_date,
    left(p_content, 500),
    left(p_content, 5000),
    p_content_type,
    CASE WHEN p_feed_id ~ '^[0-9]+$' THEN p_feed_id END,
    COALESCE(p_metadata, '{}'::jsonb),
    now(),
    now()
  )
  ON CONFLICT (url_hash, published_date)
  DO UPDATE SET
    title = EXCLUDED.title,
    source_name = COALESCE(EXCLUDED.source_name, articles.source_name),
    source_domain = COALESCE(EXCLUDED.source_domain, articles.source_domain),
    excerpt = COALESCE(EXCLUDED.excerpt, articles.excerpt),
    content = COALESCE(EXCLUDED.content, articles.content),
    -- First feed to store the article keeps it (ADO-600). feed_id and metadata move together: when the
    -- stored row has no feed_id and this upsert brings one, both come from this feed; empty metadata is
    -- filled only by the feed that owns the row, never by another feed. (SET expressions read the stored
    -- row, so articles.feed_id is the old value.)
    feed_id = COALESCE(articles.feed_id, EXCLUDED.feed_id),
    metadata = CASE WHEN articles.feed_id IS NULL AND EXCLUDED.feed_id IS NOT NULL THEN EXCLUDED.metadata
                    WHEN (articles.metadata IS NULL OR articles.metadata = '{}'::jsonb)
                         AND EXCLUDED.feed_id IS NOT DISTINCT FROM articles.feed_id THEN EXCLUDED.metadata
                    ELSE articles.metadata END,
    updated_at = now()
  RETURNING
    id,
    (created_at = updated_at)
  INTO v_article_id, v_is_new;

  RETURN jsonb_build_object('article_id', v_article_id, 'is_new', v_is_new);

EXCEPTION WHEN OTHERS THEN
  RAISE LOG 'upsert_article_and_enqueue_jobs failed: %', SQLERRM;
  RAISE;
END;
$function$
$prod$;
    RAISE NOTICE 'upsert_article_and_enqueue_jobs (PROD, migration 130 body) no longer writes jobs';

  -- TEST: the migration-032 body, minus the article.enrich and process_article jobs
  ELSIF v_src ~ 'opinion_flag = EXCLUDED\.opinion_flag' THEN
    EXECUTE $test$
CREATE OR REPLACE FUNCTION public.upsert_article_and_enqueue_jobs(p_url text, p_title text, p_content text, p_published_at timestamp with time zone, p_feed_id text, p_source_name text, p_source_domain text, p_content_type text DEFAULT 'news_report'::text, p_is_opinion boolean DEFAULT false, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'extensions'
AS $function$
DECLARE
  v_article_id text;
  v_url_hash text;
  v_is_new boolean;
BEGIN
  -- Lock search_path to prevent SECURITY DEFINER hijack
  PERFORM set_config('search_path', 'public', true);

  -- Guard against NULL/blank URLs (fail fast)
  IF coalesce(trim(p_url), '') = '' THEN
    RAISE EXCEPTION 'p_url is required';
  END IF;

  -- Generate URL hash for deduplication
  v_url_hash := encode(extensions.digest(convert_to(p_url, 'UTF8'), 'sha256'), 'hex');

  -- Insert or update article (NO published_date in INSERT - it's GENERATED)
  -- (ADO-653: no jobs any more; the inline RSS run clusters new articles itself)
  INSERT INTO public.articles (
    id,
    url,
    url_hash,
    title,
    excerpt,
    content,
    source_name,
    source_domain,
    published_at,
    content_type,
    opinion_flag,
    feed_id,
    metadata,
    created_at,
    updated_at
  ) VALUES (
    'art-' || extensions.gen_random_uuid()::text,
    p_url,
    v_url_hash,
    p_title,
    LEFT(p_content, 500),
    p_content,
    p_source_name,
    p_source_domain,
    p_published_at,
    p_content_type,
    p_is_opinion,
    p_feed_id::bigint,
    p_metadata,
    NOW(),
    NOW()
  )
  ON CONFLICT (url_hash, published_date) DO UPDATE SET
    title = EXCLUDED.title,
    excerpt = EXCLUDED.excerpt,
    content = EXCLUDED.content,
    source_name = EXCLUDED.source_name,
    source_domain = EXCLUDED.source_domain,
    content_type = EXCLUDED.content_type,
    opinion_flag = EXCLUDED.opinion_flag,
    feed_id = EXCLUDED.feed_id,
    metadata = EXCLUDED.metadata,
    updated_at = NOW()
  RETURNING id, (created_at = updated_at) INTO v_article_id, v_is_new;

  RETURN jsonb_build_object('article_id', v_article_id, 'is_new', v_is_new);
END;
$function$
$test$;
    RAISE NOTICE 'upsert_article_and_enqueue_jobs (TEST, migration 032 body) no longer writes jobs';

  ELSE
    RAISE EXCEPTION 'upsert_article_and_enqueue_jobs is an unknown version that still writes jobs - nothing changed';
  END IF;
END
$migration$;

-- ----------------------------------------------------------------------------
-- PART B: TEST's other two job writers (neither exists on PROD)
-- ----------------------------------------------------------------------------
-- The migration-031 overload: nothing calls it (fetch_feed.js uses the 10-arg one).
DROP FUNCTION IF EXISTS public.upsert_article_and_enqueue_jobs(
  text, text, text, text, timestamp with time zone, text, text, text, bigint, text, text, text[], jsonb, boolean);
-- Wrote a story.cluster job for every new article (migration 006).
DROP TRIGGER IF EXISTS trigger_enqueue_clustering ON public.articles;

-- ----------------------------------------------------------------------------
-- PART C: prove nothing else uses the queue, then drop it
-- ----------------------------------------------------------------------------
DO $migration$
DECLARE
  -- Every job-queue RPC on TEST or PROD (November 28, 2026). Overloads differ per environment, so
  -- they are dropped by name.
  v_rpcs text[] := ARRAY[
    'claim_and_start_job', 'claim_next_job', 'cleanup_old_jobs', 'count_runnable_fetch_jobs',
    'diagnose_job_queue', 'enqueue_fetch_job', 'enqueue_job', 'finish_job', 'list_runnable_fetch_jobs',
    'reset_failed_jobs', 'reset_stuck_jobs'];
  v_users text;
  v_fn    regprocedure;
BEGIN
  -- TEST's two job-writing trigger functions are dropped below too.
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_users
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
     AND position('job_queue' IN lower(p.prosrc)) > 0
     AND NOT (n.nspname = 'public'
              AND p.proname = ANY (v_rpcs || ARRAY['trigger_enqueue_clustering', 'enqueue_clustering_job']));
  IF v_users IS NOT NULL THEN
    RAISE EXCEPTION 'still mention job_queue: % - nothing dropped', v_users;
  END IF;

  DROP VIEW IF EXISTS admin.feed_activity_hints;

  -- The RPCs go before the table: claim_next_job and claim_and_start_job return a job_queue row.
  FOR v_fn IN
    SELECT p.oid::regprocedure FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY (v_rpcs)
  LOOP
    EXECUTE format('DROP FUNCTION %s', v_fn);
  END LOOP;
END
$migration$;

DROP TABLE IF EXISTS public.job_queue;

-- The trigger functions go after it: job_queue's own two triggers used the first two.
DROP FUNCTION IF EXISTS public._job_queue_sync_feed_id(), public.job_queue_sync_legacy_type(),
  public.trigger_enqueue_clustering(), public.enqueue_clustering_job();

COMMIT;

RESET lock_timeout;

NOTIFY pgrst, 'reload schema';

-- Verify (read-only).
SELECT
  (to_regclass('public.job_queue') IS NOT NULL)                                          AS job_queue_exists,
  (to_regclass('admin.feed_activity_hints') IS NOT NULL)                                 AS feed_activity_hints_exists,
  (SELECT count(*) FROM pg_proc
    WHERE pronamespace = 'public'::regnamespace
      AND proname IN ('claim_and_start_job', 'claim_next_job', 'cleanup_old_jobs', 'count_runnable_fetch_jobs',
                      'diagnose_job_queue', 'enqueue_fetch_job', 'enqueue_job', 'finish_job',
                      'list_runnable_fetch_jobs', 'reset_failed_jobs', 'reset_stuck_jobs', '_job_queue_sync_feed_id',
                      'job_queue_sync_legacy_type', 'trigger_enqueue_clustering', 'enqueue_clustering_job'))::int
                                                                                         AS dead_functions_left,
  (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND position('job_queue' IN lower(p.prosrc)) > 0)::int
                                                                                         AS functions_mentioning_job_queue,
  EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trigger_enqueue_clustering')          AS articles_enqueue_trigger,
  (SELECT count(*) FROM pg_proc
    WHERE pronamespace = 'public'::regnamespace AND proname = 'upsert_article_and_enqueue_jobs')::int
                                                                                         AS upsert_overloads;
