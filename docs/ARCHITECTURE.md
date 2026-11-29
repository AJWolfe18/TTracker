# TrumpyTracker Architecture (high-level)

> Living doc. Update only when the system **shape** changes (new pipeline, contract, data flow) — not for bugfixes or UI tweaks. Detail lives in `docs/explanation/` (and `docs/architecture/` until relabeled); decisions in `docs/decisions/`.

## What it is
AI political-accountability tracker. Four content types: **Stories** (clustered news), **Executive Orders**, **SCOTUS** cases, and **Pardons** — each ingested, AI-enriched, reviewed, and published.

## Pipeline flow (current state, 2026-08-24)

```mermaid
flowchart LR
  A[GitHub Actions cron 2h] --> B[rss-tracker-supabase.js]
  B --> C[Fetch active feeds]
  C --> D[Cluster into Stories - inline, GPT-free]
  D --> F[(Supabase: stories / articles)]

  subgraph Claude Cloud Agents - RemoteTrigger crons
    ST[Stories enrichment - 2h] --> F
    J[Clustering Judge - 3x/day, auto-merge capped] --> F
    S[SCOTUS agent - daily] --> F
    EO[EO agent - daily] --> F
    P[Pardons agent - daily] --> F
  end

  FR[Federal Register API] --> EOT[executive-orders-tracker.yml daily]
  EOT --> F
  CL[CourtListener API] --> F

  F --> G[Edge Functions + PostgREST]
  G --> H[Frontend - React app]
  F --> I[admin.html - review / publish / manual merge+unmerge]
```

## Who enriches what (the table to check before "turning something off")

| Domain | Ingestion (new rows) | Enrichment (AI content) | Legacy remnant |
|--------|---------------------|------------------------|----------------|
| Stories | `rss-tracker-supabase.js` (GitHub Actions, 2h) | **Claude Stories agent** (cloud cron, 2h) | GPT path still in repo, gated OFF by `ENABLE_LEGACY_STORY_ENRICHMENT` |
| Story merging | inline Tier A/B clustering | **Clustering Judge agent** (3x/day, prompt `judge-v1.2`) + admin manual merge/unmerge (ADO-537). Since September 19, 2026 (ADO-583) the agent only judges: it pushes `judge-inbox/<run_id>.json` on a `judge-run/<env>/<run_id>` branch and the **Clustering Judge Executor** GitHub Actions workflow (scheduled from `main`, never push-triggered; `scripts/clustering/process-judge-inbox.js` copies only the JSON file out of the branch, then `scripts/clustering/execute-judge-verdicts.js`) performs `merge_stories` + the log writes with the service key, because the cloud classifier denies the routine's own DB writes. The verdict-branch push itself is allowed on PROD only because the routine carries owner-set `auto_mode_environment` / `auto_mode_allow` entries (set September 19, 2026; see `docs/reference/cloud-agent-runbook.md` section 4). Candidates carry **verdict memory** since migration 106 (ADO-539): a pair with a live verdict newer than either side's latest `article_story.matched_at` is skipped until a new article attaches — so a quiet Judge run is expected, not a fault. | — |
| Executive Orders | `executive-orders-tracker.yml` (daily 16:00 UTC) — raw-only since PR #110 (2026-08-05), zero GPT calls | **Claude EO agent** (cloud cron, daily) | None — legacy GPT enrichment removed (ADO-540). Do NOT kill the workflow — it's the only EO ingestion. |
| SCOTUS | `scotus-tracker.yml` (daily 19:47 UTC, started by the Netlify scheduled function `scotus-trigger`, ADO-644; GitHub's late cron is a guarded backup) running `scripts/scotus/fetch-cases.js` (CourtListener) — re-fetches refresh only fetch-owned columns (PRs #139/#140) | **Claude SCOTUS agent** (cloud cron, weekdays 16:00 UTC) | — |
| Social posts (ADO-572, TEST) | `scripts/social/draft-posts.js` drafts one `social_posts` row per new alarm-5 story / EO / pardon (templated copy, $0) | none — Josh approves in the admin Social tab; poster is ADO-573 | — |
| Pardons | `pardons-tracker.yml` (daily 18:00 UTC) — raw-only since ADO-553 (2026-08-22), zero Perplexity/GPT calls | **Claude Pardons agent** (cloud cron, daily) | None — legacy Perplexity/GPT phases removed (ADO-553); standalone `research-pardons.yml` / `enrich-pardons.yml` deleted. Do NOT kill the workflow — it's the only pardons ingestion. |

## What each secret actually powers (before rolling a key)

| Secret | Active consumers | Rolling it breaks |
|--------|-----------------|-------------------|
| `OPENAI_API_KEY` | GPT-4o-mini article entity extraction + embeddings inside `rss-tracker-supabase.js` (PROD every 2h). The GPT PR-review workflow was removed August 24, 2026 — Codex reviews run on the ChatGPT subscription, not this key | RSS entity extraction / clustering embeddings |
| Anthropic (subscription) | All 5 Claude cloud agents via RemoteTrigger | All enrichment + Judge |
| `EDGE_CRON_TOKEN(_PROD)` | Edge function auth | Edge function calls |
| `COURTLISTENER_API_TOKEN` | SCOTUS case fetch | New SCOTUS cases |
| `ADMIN_DASHBOARD_PASSWORD` (Supabase secret) | admin edge functions (judge-log, judge-merge, etc.) | Admin dashboard actions |

## Analytics vendors (client-side only, $0/month)

| Vendor | Loads when | What it captures | Where configured |
|--------|-----------|------------------|------------------|
| GA4 | PROD hostname only (`public/analytics-gate.js`, ADO-558) | Pageviews | GA4 property (unchanged) |
| PostHog (project 572949, US cloud, Free plan, **no payment method on file = hard $0 cap**) | PROD hostname only, same gate (ADO-559) | `$pageview`, autocapture, sampled + masked session replay, named KPI events `card_open` / `source_click` / `share_click` / `filter_apply` / `search` / `pagination` (ADO-560) | `src/lib/analytics.ts` (typed wrapper), `public/shared.js` (legacy pages); dashboards live in PostHog |

Neither vendor runs on TEST or localhost, so analytics are only observable on trumpytracker.com. Feedback + newsletter events ship in Phase 5b (ADO-561/562).

## Kill switches (repo variables unless noted)

| Switch | Governs | Default |
|--------|---------|---------|
| `ENABLE_PROD_SCHEDULES` | ALL scheduled PROD GitHub Actions (RSS **and** EO tracker) | `true` |
| `ENABLE_LEGACY_STORY_ENRICHMENT` | Retired GPT story enrichment path | unset/off |
| `ENABLE_TIERB_MARGIN_BYPASS` | Tier B clustering margin bypass | `true` |
| `JUDGE_DRY_RUN` (cloud agent env) | Judge live-merge vs dry-run (`'false'` = live) | `false` (live) |
| Disable a RemoteTrigger cron | Any single Claude agent | — |
| `rap_sheet` in `public/shared/flags-prod.json` | The Tracker homepage (main line, fronts) — ON since August 24, 2026 (ADO-554) | `true` |
| `did_said` in `public/shared/flags-prod.json` | Did / Said / Analysis markers and chips on the Tracker (ADO-594 S6) | `false` (TEST `true`) |

## Components (what each owns)
- **RSS pipeline** (`rss-tracker-supabase.js`): fetch → cluster, inline. The clustering ANN block calls `find_similar_stories`, which walks the stories centroid HNSW index (migration 140). Each run then does story maintenance (`scripts/rss/story-maintenance.js`, ADO-646): batched lifecycle aging, plus a weekly pass that clears embeddings for whole stories with no new article in 30+ days. Budget-capped ($5/day), runs every 2h on PROD via GitHub Actions, started by the Netlify scheduled function `rss-prod-trigger` (GitHub's own cron has fired only 4-6 times a day since August 27, 2026 and stays as a backup; see `docs/guides/rss-prod-external-trigger.md`).
- **Claude cloud scheduled agents**: Stories, Judge, SCOTUS, EO, Pardons — all LIVE. Single-pass fact+editorial. $0 marginal (Anthropic subscription).
- **Tracker main line + fronts**: `refresh_tracker_derived()` applies the one rule view `v_tracker_main_line_rule` to `stories.main_line` after every pipeline run. Stories join fronts by a keyword sweep (`events.sweep_*`, data) and a daily Claude front agent (14:00 UTC). Built on test October 4, 2026, not yet applied: every story gets an action label (did / said / coverage + actor) from the Stories agent and a one-time backfill (ADO-594), rule v2 keeps coverage off the main line (migration 126), and the front agent judges every front against its stored `events.agent_definition` (ADO-592, migration 127). Design: `docs/features/events-tracker/prd.md` section 14, `docs/features/fronts-claude-agent/plan.md`.
- **Supabase**: Postgres + Edge Functions + RLS. Separate TEST and PROD projects.
- **Frontend**: Vite/React app; PostgREST direct reads + edge functions; deployed on Netlify. Homepage load (ADO-605): on `/`, `main.tsx` starts the Tracker's first page, pins and tally (`src/lib/tracker-boot.ts`) at the same moment as the flag file, and TrackerSpine takes those in-flight requests once. The build writes `dist/_headers` with a one-year immutable cache for each hashed file in `assets/` (exact paths, never a wildcard, so a missing chunk that falls through to the SPA rewrite never caches HTML); `index.html` and the flag files keep Netlify's must-revalidate default. Measure with `scripts/perf/phone-load.mjs`.
- **Admin dashboard** (`admin.html`): review / publish / re-enrich across all four content types; Judge tab with manual merge + unmerge (ADO-537); Social tab (ADO-572) approves / rejects / edits social drafts through the `admin-social` edge function.
- **Discord alerts** (ADO-577, `scripts/lib/discord.js`, secret `DISCORD_WEBHOOK_URL`): workflow failures (existing), new rows landed by the SCOTUS / pardons / EO fetchers, flagged enrichments (`scripts/monitoring/alert-needs-review.js`, last step of the three fetch workflows; Stories agent flags as a once-a-day digest in the RSS Pipeline Health Check, ADO-602, on the run the Netlify scheduled function `health-check-trigger` starts at 13:23 UTC, ADO-639; each daily check claims its day in `daily_check_claims` first, so it posts once a day whichever run starts it, ADO-645), social drafts waiting. Quiet runs post nothing. Full catalog and the decided rules (a lost alert is never silent; unreviewed flags never age out, older ones remind weekly): [reference/discord-alerts.md](reference/discord-alerts.md).
- **Editorial dash guard** (ADO-580, migration 120): the prompts ban em dashes (`tone-system.json` bannedPatterns.emDash) but did not hold, so the database enforces it. A `strip_editorial_dashes` BEFORE INSERT/UPDATE trigger on stories, scotus_cases, executive_orders and pardons runs `public.strip_dashes` over every agent-written prose column (the list is in the migration): em dash → ` - `, en dash between digits → `-` (vote splits like 6-3), other en dash → ` - `. Verbatim quote fields (`evidence_quotes`, `evidence_anchors`) are left alone. Anything that writes those columns, admin edits included, gets the rewrite. Two older, narrower backstops follow their own rules and are not editorial storage: Facebook copy (`scripts/social/lib/copy.mjs` stripDashes: spaced dash → `, `) and Discord alert text (dash → `-`).

## Environments
- `test` branch → Supabase TEST → Netlify test site
- `main` (protected, PR-only) → Supabase PROD → trumpytracker.com
- Promotion: cherry-pick tested commits → PR to main. Never merge test→main.

## See also
- Why Claude agents replaced GPT/Perplexity pipelines → [decisions/0001-claude-agents-over-gpt-pipelines.md](decisions/0001-claude-agents-over-gpt-pipelines.md)
- Judge deploy tally → `docs/features/clustering-judge/prod-deployment-manifest.md`
- How clustering works → `docs/architecture/clustering-scoring.md`
- Running and debugging the RSS pipeline → `docs/guides/features/rss-pipeline-operations.md`
- Database schema → `docs/database/database-schema.md`
- Cloud agent mechanics → `docs/reference/cloud-agent-runbook.md`
