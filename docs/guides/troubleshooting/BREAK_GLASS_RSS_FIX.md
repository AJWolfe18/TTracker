# BREAK GLASS - RSS Pipeline Emergency Fixes

**Updated:** November 28, 2026 (ADO-649)

The old job-queue fixes that used to be here are retired and do nothing now. History: [docs/archive/rss-deployment-historical/](../../archive/rss-deployment-historical/) and this file's git history.

How the current pipeline runs and how to debug it: [features/rss-pipeline-operations.md](../features/rss-pipeline-operations.md).

## Emergency actions

| Situation | Do this |
|---|---|
| PROD runs must stop now | Set the GitHub repository variable `ENABLE_PROD_SCHEDULES` to `false`: [rss-prod-external-trigger.md](../rss-prod-external-trigger.md), "Turning it off". |
| No PROD runs for hours | Discord **"RSS PROD trigger (Netlify) failed"** and the Troubleshooting table in [rss-prod-external-trigger.md](../rss-prod-external-trigger.md). To run once by hand: GitHub → Actions → RSS Tracker - PROD → Run workflow on `main`. |
| Runs fail every time | `gh run view <run-id> --log-failed`, then match the lines in [features/rss-pipeline-operations.md](../features/rss-pipeline-operations.md), section 1. |
| Homepage main line or counters are stale | The refresh lines in that same table (ADO-638). |
| One feed keeps failing | [operations-runbook-rss-v2.md](../operations-runbook-rss-v2.md). |

Before any RSS change: test on TEST first (`gh workflow run "RSS Tracker - TEST" --ref test`) and read that run's log.
