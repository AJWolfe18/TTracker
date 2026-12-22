# RSS Pipeline Operations

How the news pipeline runs today, and where to look when it misbehaves. For the big picture (the other pipelines, who enriches what, kill switches) see [docs/ARCHITECTURE.md](../../ARCHITECTURE.md). The old job-queue docs are in [docs/archive/rss-deployment-historical/](../../archive/rss-deployment-historical/).

**Updated:** November 28, 2026 (ADO-649)

## What one run does

One GitHub Actions job: `.github/workflows/rss-tracker-prod.yml` on `main` (PROD), `.github/workflows/rss-tracker-test.yml` on `test` (TEST). It has three steps.

**1. `node scripts/rss-tracker-supabase.js`** (TTRC-266). It wraps up after 4 minutes; GitHub kills the step at 5.
- **Fetch.** Up to 30 active feeds, oldest fetch first, plus up to 5 broken feeds that are due their once-a-day retry (`scripts/rss/feed-health.js`). `scripts/rss/fetch_feed.js` stores the new articles.
- **Embed.** Up to 100 articles that have no embedding yet, newest first (OpenAI). Skipped for the rest of the day once today's `budgets.spent_usd` reaches $5.
- **Entity extraction.** Entities and a topic slug for up to 50 articles (GPT-4o-mini) that have no `topic_slug` yet, from the last 31 days. An article with an unusable answer is tried 5 times (`tagging_failed` rows in `pipeline_skips`). Articles not tried yet wait before they are grouped (`waiting_for_tags`; ADO-664, `scripts/rss/tagging-queue.js`). Skipped for the rest of the day once today's `budgets.spent_usd` reaches $5.
- **Cluster.** Each new article joins a matching story or starts one (`scripts/rss/hybrid-clustering.js`). How matching works: [docs/architecture/clustering-scoring.md](../../architecture/clustering-scoring.md).
- **Run stats.** One row in `admin.run_stats`.

Story summaries are not written here. The Claude Stories agent enriches new stories on its own schedule; the old GPT path only runs when the repository variable `ENABLE_LEGACY_STORY_ENRICHMENT` is `true`.

**2. `node scripts/maintenance/assign-fronts.js`.** Sweeps new stories into fronts.

**3. `node scripts/maintenance/refresh-tracker.js`.** Updates the homepage main line and counters through `refresh_tracker_derived`, in small batches that stay under the database's time limit (ADO-638). It stops after 4 minutes and the next run continues.

Steps 2 and 3 run even if step 1 failed, and never fail the job.

## How it is started

- **PROD:** the Netlify scheduled function `rss-prod-trigger` (`netlify/functions/rss-prod-trigger.mjs`) every 2 hours, with GitHub's own cron as a late backup. Details, pausing and trigger troubleshooting: [rss-prod-external-trigger.md](../rss-prod-external-trigger.md).
- **TEST:** manual only, `gh workflow run "RSS Tracker - TEST" --ref test`. Details: [triggering-rss-tracker-test.md](../triggering-rss-tracker-test.md).
- Two PROD runs never overlap. If one is still going, the next waits; at most one waits, and a newer trigger replaces it, so a **cancelled** run in the Actions list is expected.
- **Removed:** the old job queue (`job_queue`, the `rss-enqueue` and `queue-stats` edge functions, the seed and preflight scripts) was deleted in ADO-653 (migration 145). Nothing else starts or feeds this run.

## When something is wrong

### 1. Read the run log

```bash
gh run list --workflow rss-tracker-prod.yml --limit 5   # TEST: rss-tracker-test.yml
gh run view <run-id> --log | grep -iE "error|fail|fatal|timed? ?out|behind|limit|budget|disabled|took_ms|ANN block"
```

Use this one search for every run, green or red. The exact wording of log lines changes over time, so search broadly, then open the full log (`gh run view <run-id> --log`) and read the lines around each hit. A failed run also posts **"Pipeline Failed: RSS Tracker - PROD"** to Discord with a link to the log. All Discord alerts: [docs/reference/discord-alerts.md](../../reference/discord-alerts.md).

What the hits usually mean:
- **A feed failed:** its `failure_count` went up; the rest of the run goes on. After 5 failures in a row it is retried once a day (section 4).
- **Runtime limit:** embedding and entity extraction each stop early to leave time for clustering, and the run itself stops starting new work at 4 minutes (then logged as `partial_success`). Either way the next run picks up the rest.
- **Fatal OpenAI error:** the key or billing is broken and the run fails. No credits posts its own Discord alert ("OpenAI is out of credits"): add credits and the next run continues. After a long outage nothing extra is needed: a run tags 50 articles, and the rest waits for its tags before it is grouped. If articles wait because OpenAI is down, or because tagging or grouping itself broke, the run fails and alerts. Anything else posts the general failure alert: check the `OPENAI_API_KEY` secret and the OpenAI account.
- **Budget:** today's `budgets.spent_usd` reached $5, so embeddings and entity extraction were skipped (section 3).
- **Disabled:** the `RSS_TRACKER_RUN_ENABLED` kill switch in the workflow file is off, so step 1 did nothing.
- **ANN block:** one line per article with how long the similarity search took. With migration 140 (ADO-635) that is a few ms. The time includes the network, so one slow line means little; hundreds of ms on most articles is worth checking against ADO-635. An ANN block *error* means the search failed, and the article still clustered on its other checks.
- **took_ms:** the homepage refresh finished (`took_ms` is the database time of all its batches). A batch that timed out is retried at half the size, which is fine once in a while.
- **Refresh behind or failed:** Discord also gets **"Homepage refresh fell behind"** or **"Homepage refresh failed"**. Batches finished before an error are kept; the rest of the homepage stays as it was until a run succeeds. If it repeats every run, see ADO-638.
- **Front sweep failed:** no stories were assigned to fronts this run; the next run tries again.

A single read-only checker, `npm run verify:prod` (ADO-651), will replace this manual search once it is built.

### 2. Check what was skipped

Most work the pipeline skips leaves a row in `pipeline_skips` (written by `recordSkip()` in `scripts/lib/skip-reasons.js`). Not all: work cut off by the 4-minute limit, and articles the feed filters drop, show only in the run log. Read them in the admin dashboard → **Failures** tab (older docs call it the Skips tab). An empty Failures tab does not mean a clean run. The RSS run's rows use the pipelines `rss_fetch`, `embeddings`, `entity_extraction`, `clustering`, `front_assignment` and `tracker_refresh` (plus `story_enrichment`, only when the legacy GPT enrichment is switched on). Many `rss_fetch` / `freshness_filter` rows are normal: they are old articles dropped at fetch.

```sql
SELECT pipeline, reason, count(*)
FROM pipeline_skips
WHERE created_at > now() - interval '24 hours'
GROUP BY 1, 2
ORDER BY 3 DESC;
```

### 3. Check the budget

```sql
SELECT day, spent_usd, openai_calls FROM budgets ORDER BY day DESC LIMIT 7;
```

When today's `spent_usd` reaches $5, embeddings and entity extraction stop until midnight UTC (`budget_exceeded` in the Failures tab), and new articles wait for the next day. Every OpenAI call of the run is counted from the token counts OpenAI returns (`scripts/lib/openai-spend.js`, ADO-662). When a run cannot read, save or price its spend it ends as `partial_success`, shows a warning on the run page and writes `rss_enrichment` / `spend_not_recorded`. The prices live in that file: add a model there before using it. Scripts run by hand (backfills, single-story enrichment) are not counted. Cost rules: [budget-enforcement.md](../budget-enforcement.md).

### 4. Check feed health

- **Daily Discord alert "RSS ingest health: problems found"** (`scripts/monitoring/alert-ingest-health.js`, run once a day by the RSS Pipeline Health Check workflow) lists missing article text, empty excerpts, silent feeds and broken feeds. A healthy day posts nothing.
- A feed with 5 or more failures in a row is retried once a day; the next successful fetch resets its count. To see them:
  ```sql
  SELECT id, source_name, failure_count, last_fetched_at, last_failed_at
  FROM feed_registry
  WHERE is_active AND failure_count >= 5
  ORDER BY failure_count DESC
  LIMIT 50;
  ```
- Fixing a feed (403s, moved URLs, disabling or adding a feed): [operations-runbook-rss-v2.md](../operations-runbook-rss-v2.md).

### 5. Look at recent runs

```sql
SELECT run_started_at, status, feeds_succeeded, feeds_failed, stories_clustered
FROM admin.run_stats
WHERE environment = 'prod'   -- or 'test'
ORDER BY run_started_at DESC
LIMIT 12;
```

On PROD expect at least 12 runs a day (Netlify's 12, plus any late GitHub cron runs). Far fewer: first compare with the Actions run list (`gh run list --workflow rss-tracker-prod.yml --limit 20`), because a run that hit `[WARNING] Failed to log run stats` leaves no row here. Few runs there too means the trigger is not firing: see the Troubleshooting table in [rss-prod-external-trigger.md](../rss-prod-external-trigger.md).
