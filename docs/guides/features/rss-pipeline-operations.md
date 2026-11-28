# RSS Pipeline Operations

How the news pipeline runs today, and where to look when it misbehaves. For the big picture (the other pipelines, who enriches what, kill switches) see [docs/ARCHITECTURE.md](../../ARCHITECTURE.md). The old job-queue docs are in [docs/archive/rss-deployment-historical/](../../archive/rss-deployment-historical/).

**Updated:** November 28, 2026 (ADO-649)

## What one run does

One GitHub Actions job: `.github/workflows/rss-tracker-prod.yml` on `main` (PROD), `.github/workflows/rss-tracker-test.yml` on `test` (TEST). It has three steps.

**1. `node scripts/rss-tracker-supabase.js`** (TTRC-266). It wraps up after 4 minutes; GitHub kills the step at 5.
- **Fetch.** Up to 30 active feeds, oldest fetch first, plus up to 5 broken feeds that are due their once-a-day retry (`scripts/rss/feed-health.js`). `scripts/rss/fetch_feed.js` stores the new articles.
- **Embed.** Up to 100 articles that have no embedding yet, newest first (OpenAI).
- **Entity extraction.** Entities and a topic slug for up to 50 articles (GPT-4o-mini). Skipped for the rest of the day once today's `budgets.spent_usd` reaches $5.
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
- **Retired, do not use:** the `rss-enqueue` edge function and `scripts/seed-fetch-jobs.js` put jobs in `job_queue`, and nothing processes that table any more. The RSS Pipeline Health Check workflow still runs `scripts/preflight-check.js` and `scripts/diagnose-job-queue.js`; they mostly test that retired queue and say nothing about this run.

## When something is wrong

### 1. Read the run log

```bash
gh run list --workflow rss-tracker-prod.yml --limit 5   # TEST: rss-tracker-test.yml
gh run view <run-id> --log-failed                        # only the failed step
gh run view <run-id> --log | grep -E '❌|🚨|💥|⏱|⚠️|🛑|WARNING|Runtime limit|budget exceeded|timed out|BEHIND|FAILED|ANN block error'   # problem lines from any run
```

A failed run also posts **"Pipeline Failed: RSS Tracker - PROD"** to Discord with a link to the log. All Discord alerts: [docs/reference/discord-alerts.md](../../reference/discord-alerts.md).

**Lines that mean trouble:**

| Log line | What it means |
|---|---|
| `❌ Feed N failed: ...` | One feed failed and its `failure_count` went up. The rest of the run goes on. |
| `⏱ Runtime limit reached (4 min), stopping feed processing` | The run stopped early (`partial_success`). The next run picks up the rest. |
| `🚨 FATAL: OpenAI auth/payment error (...)` | The OpenAI key or billing is broken and the run fails. Check the `OPENAI_API_KEY` secret and the OpenAI account. |
| `[candidate-gen] ANN block error: ...` | The similarity search failed (often a timeout). The article still clusters on its other checks, and a `clustering` / `ann_lookup_failed` skip row is written. |
| `assign-fronts: FAILED (no assignments made): ...` | The front sweep failed. The next run tries again. |
| `refresh-tracker: batch timed out, retrying with N rows` | One batch hit the database time limit and was halved. Fine once in a while. |
| `refresh-tracker: BEHIND ...` | Out of time with rows still waiting. Discord gets **"Homepage refresh fell behind"**; the next run continues. If it repeats every run, see ADO-638. |
| `refresh-tracker: FAILED (previous flags remain): ...` | The refresh stopped on an error. Discord gets **"Homepage refresh failed"**. Batches finished before the error are kept; the rest of the homepage main line and counters stay as they were until a run succeeds. |
| `🛑 RSS Tracker disabled via RSS_TRACKER_RUN_ENABLED` | The kill switch in the workflow file is off, so step 1 did nothing. |

**Normal lines, useful for checking a run:**
- `📋 Selected N feeds for processing`: how many feeds this run took.
- `[candidate-gen] ANN block: N stories in Xms`: one per article. With migration 140 (ADO-635) the search takes a few ms. The time includes the network, so one slow line means little; hundreds of ms on most articles is worth checking against ADO-635.
- `{"type":"CLUSTERING_SUMMARY", ...}`: the run's totals, stories created and articles attached.
- `refresh_tracker_derived rows_changed=N took_ms=N calls=N`: the homepage refresh finished (`took_ms` is the database time of all batches added up). `PENDING` at the end means it fell behind.

### 2. Check what was skipped

Most work the pipeline skips leaves a row in `pipeline_skips` (written by `recordSkip()` in `scripts/lib/skip-reasons.js`). Not all: work cut off by the 4-minute limit, and articles the feed filters drop, show only in the run log. An empty Skips tab does not mean a clean run. Read them in the admin dashboard → **Skips** tab. The RSS run's rows use the pipelines `rss_fetch`, `embeddings`, `entity_extraction`, `clustering`, `front_assignment` and `tracker_refresh` (plus `story_enrichment`, only when the legacy GPT enrichment is switched on). Many `rss_fetch` / `freshness_filter` rows are normal: they are old articles dropped at fetch.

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

When today's `spent_usd` reaches $5, entity extraction is skipped (`entity_extraction` / `budget_exceeded` in Skips). This run's embedding and entity calls are not counted in `budgets`, so the table understates RSS spend. Cost rules: [budget-enforcement.md](../budget-enforcement.md).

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
