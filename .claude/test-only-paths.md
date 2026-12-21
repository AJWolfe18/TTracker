# Test-Only Paths

Files/folders in this list should NOT be cherry-picked to main/prod.
Check this file before creating deployment PRs.

## Migration Scripts (deleted after JIRA→ADO migration complete)
Migration scripts were deleted 2026-01-10. If similar one-time scripts are created, delete after use.

## Data Files (never commit)
- `scripts/*.json` - Temporary data exports

## Test Seed Scripts (test-only data)
- `scripts/seed-pardons-test.sql` - Pardons test data (ADO-241)

## One-Time Migration Helpers (delete after use)
- `scripts/apply-057-migration.js` - Migration check helper (ADO-253)
- `scripts/scotus/backfill-dissent-authors.js` - Dissent metadata backfill (ADO-394, one-time)
- `scripts/tests/ado-539-verdict-memory-fixture.sql` - TEST-only fixture proving migration 106's
  verdict memory (suppress / dry-run / reopen / unmerge-safety / heartbeat). Runs in a transaction
  that ROLLBACKs; never run against PROD.

## Manual Maintenance SQL (run by hand in SQL Editor, never deployed)
- `scripts/maintenance/2026-08-19-db-size-cleanup.sql` - DB size reclaim (embeddings/content on
  dead stories, log retention, VACUUM FULL). Josh runs it manually per environment; not code that ships.
- `scripts/maintenance/2026-08-22-ado-553-pardons-legacy-reset.sql` - one-time PROD reset of the
  25 backfilled pardons that legacy GPT enriched (null-fields-first so the Claude agent re-enriches).
  Josh runs it manually in the PROD SQL Editor; skip when cherry-picking ADO-553 to main.
- `scripts/maintenance/2026-08-23-ado-553-v1-rows-reset.sql` - one-time PROD reset of pardons
  119-123 (re-enriched under the stale v1.0 prompt before PR #126 synced v1.1 to main).
  Josh runs it manually in the PROD SQL Editor AFTER #126 merges; never deployed.
- `scripts/maintenance/2026-09-23-ado-590-2025-mixed-section-types.sql` - one-time PROD fix of the
  17 May 28-29, 2025 pardons the scraper stored as commutations (ADO-590 bug, older sections).
  Josh runs it manually in the PROD SQL Editor; skip when cherry-picking ADO-590 to main.
- `scripts/maintenance/2026-10-01-ado-493-delete-2020-bulk-import.sql` - one-time PROD delete of the
  1,220 flagged 2020 SCOTUS rows from the February 23, 2026 bulk import (guarded count; the 8 public
  2020 merits cases are left alone). Josh runs it manually in the PROD SQL Editor; never deployed.
- `scripts/maintenance/2026-10-01-ado-580-trump-v-california-dissenters.sql` - one-time PROD fix of
  case 26A124's dissenters (adds Kagan) and impact level 3 to 4 (keyed on the docket, guarded to 1 row). Josh runs it
  manually in the PROD SQL Editor; never deployed.
- `scripts/maintenance/2026-11-25-prod-refresh-tracker-catchup.sql` - one-time PROD catch-up of the
  ~2,760 main_line flags the label backfill left pending (refresh_tracker_derived with a 120 s
  statement timeout). Josh runs it manually in the PROD SQL Editor; never deployed.
- `scripts/maintenance/2026-10-01-ado-580-scotus-2399-2099-reset.sql` - one-time PROD re-queue of
  SCOTUS 2099 and 2399 for the full-opinion re-run (ADO-580 AC 2). Josh runs it manually in the PROD
  SQL Editor AFTER PR #165 merges and migration 120 is applied; never deployed.
- `scripts/maintenance/2026-10-03-ado-603-scotus-review-flags.sql` - one-time PROD work-off of the 38
  open SCOTUS review flags: clears 18 verified rows, re-queues 18 with wrong facts (incl. the stale
  Louisiana v. Callais write-up). Josh runs it manually in the PROD SQL Editor (STEP 3 only after the
  ADO-603 prompt fix is on main); never deployed.
- `scripts/maintenance/2026-10-01-ado-592-agent-patterns.sql` - DRAFT `events.agent_pattern` for the
  7 non-election fronts, with a self-checking per-front UPDATE (a front is skipped with a NOTICE if a
  current member falls outside its pattern) and rollback. Not applied anywhere; run by hand on TEST, then PROD, as part of
  the ADO-592 build. If that build adds a test that reads this file, move this entry to "What DOES
  go to prod" (same reason as the ADO-582 file).
- `scripts/maintenance/2026-10-01-ado-592-hegseth-pentagon-front.sql` - new front "Hegseth's Pentagon"
  (events row with sweep and agent patterns, targeted sweep, refresh, rollback). Applied on TEST
  October 1, 2026; Josh pastes it in the PROD SQL Editor. Never deployed by code.
- `scripts/maintenance/2026-10-02-ado-595-new-fronts.sql` - ADO-595: Kushner's Deals widened to
  "The Envoys' Deals", new "Israel & Gaza" and "RFK Jr.'s HHS" fronts (guarded writes, targeted
  sweep, refresh, result, rollback). Applied on TEST October 2, 2026; Josh pastes it in the PROD SQL
  Editor BEFORE the Hegseth file. Never deployed by code.
- `scripts/maintenance/2026-10-02-ado-597-fix-three-stories.sql` - ADO-597: one-time PROD correction
  of stories 16294, 16291, 16287 (guarded: only runs while the bad text is still there; writes
  admin.content_history rows). Josh pastes it in the PROD SQL Editor. Never deployed by code.
- `scripts/maintenance/2026-10-02-ado-597-thin-source-diagnostics.sql` - ADO-597: read-only PROD
  aggregates (stored text length by feed, thin-story share by month, agent review-flag rate).
- `scripts/maintenance/2026-10-02-ado-597-prod-content-null-check.sql` - ADO-597: read-only PROD
  check of the upsert RPC definition, articles triggers and pg_cron jobs (found the 005a drift).
- `scripts/maintenance/2026-10-03-ado-608-ice-front.sql` - ADO-608: new "ICE & Deportations" front
  (guarded write, targeted sweep, refresh, result, rollback). Applied on TEST October 3, 2026; Josh
  pastes it in the PROD SQL Editor. Never deployed by code. (Migration 122 from the same commit DOES ship.)
- `scripts/tests/ice-front-sql-pglite.test.mjs` - PGlite test of migration 122 + the ICE file. Reads a
  test-only file and needs the undeclared @electric-sql/pglite; not in qa:smoke, does not ship.
- `scripts/maintenance/2026-10-04-ado-610-trump-corruption-front.sql` - ADO-610: merges Trump Crypto,
  The Qatar Jet, Selling the White House and The Envoys' Deals into "Trump Corruption" (backup tables,
  guarded write, move, retire, targeted sweep, refresh, result, rollback). Josh pastes it in the TEST
  then PROD SQL Editor. Never deployed by code.
- `scripts/tests/corruption-front-sql-pglite.test.mjs` - PGlite test of the ADO-610 file; same reasons
  as the ICE test, does not ship.
- `scripts/tests/fronts-sql-pglite.test.mjs` - PGlite end-to-end test of the two fronts SQL files above
  (placement, idempotency, all-or-nothing apply, priority guards, rollback). Reads test-only
  maintenance files and needs the undeclared @electric-sql/pglite (skips when missing), so it is not
  in qa:smoke and does not ship.
- `scripts/maintenance/2026-10-04-ado-592-front-definitions.sql` - ADO-592: agent definitions, agent
  patterns and keyword fixes for the nine published fronts (needs migration 127). Josh pastes it in the
  TEST then PROD SQL Editor, outside the daily fronts run. Never deployed by code.
- `scripts/tests/front-definitions-sql-pglite.test.mjs` - PGlite test of that file; reads a test-only
  file, does not ship.
- The PGlite tests of migrations 123-127 (`action-labels-`, `stories-queue-label-source-`,
  `label-backfill-sql-`, `main-line-v2-sql-`, `all-fronts-agent-sql-pglite.test.mjs`) read only
  shipping migrations and skip without pglite: harmless if cherry-picked, not needed on main.

## What DOES go to prod
- `.claude/skills/` - All skills work in both environments (commands were consolidated into skills 2026-08)
- `docs/handoffs/` - Documentation is fine everywhere
- `scripts/maintenance/2026-08-24-ado-554-prod-fronts-seed.sql` - record of the PROD fronts seed
  (8 fronts + keyword sweep) Josh ran by hand on August 24, 2026 (ADO-554/563). Already applied;
  never deployed. Keep for ADO-557 to reuse the sweep regexes.
- `scripts/maintenance/2026-11-29-ado-556-rerate-v1.2.sql` - ADO-556 PROD runbook: re-queues 152
  frozen stories for the Stories agent to re-rate under prompt claude-v1.2, in batches of 20, plus a
  progress query. Run by hand with the Supabase CLI against PROD; never deployed.
- `scripts/maintenance/2026-09-08-ado-581-prod-fronts-backfill.sql` - ADO-581 PROD runbook (migration
  115 order, dry-run count, backfill sweep, three hand assignments, refresh). Run by hand in the PROD
  SQL Editor; never deployed. Migration 115 itself DOES ship.
- `scripts/maintenance/2026-09-30-ado-582-tighten-agent-pattern.sql` - the current election
  `events.agent_pattern` + the self-checking PROD UPDATE and rollback (ADO-582). Run by hand; it
  MUST ship because `scripts/tests/front-agent-prompt.test.mjs` reads the pattern from it.
- `scripts/perf/phone-load.mjs` - local phone load-time measurement (ADO-605). Dev tool only; nothing deploys
  or runs it. Never needed on main.
- `scripts/maintenance/2026-10-06-held-back-rows.sql` - one-time PROD fix: republishes the 2 EOs the old
  flag trigger hid and re-queues the 49 pre-agent `v2-ado280-flagged` SCOTUS rows (ADO-603 AC 4). Guarded
  exact counts, stops unless migration 128 is applied. Josh runs it manually in the PROD SQL Editor; never deployed.
  Step 3 (added October 10, 2026) resets the 27 pre-v1.3 flagged pardons for a v1.3 re-run; run only after v1.3 is on main.
- `scripts/maintenance/2026-10-10-ado-601-silent-feeds.sql` - one-time PROD fix for the five silent feeds (CSM, Newsweek
  failure_count reset; new URLs for Time, Politico Top, Reason). Guarded exact-row block. Run by hand on PROD; never deployed.
- `scripts/maintenance/2026-12-21-tag-unclustered-backlog.mjs` - one-time PROD catch-up after the December 16-21
  OpenAI outage: tagged 548 waiting articles before the RSS job grouped them. Already run; never deployed.
- `scripts/maintenance/2026-12-21-ado-660-ames-dashes.sql` - one-time PROD fix: cleared the "---" district and sentence on
  pardon 178 (Stephen Michael Ames). Already run December 21, 2026; never deployed.
- `scripts/maintenance/2026-12-21-ado-661-pardon-218-link.sql` - one-time PROD fix: warrant link for pardon 218 (Power
  Performance Enterprises, renamed by DOJ). Already run December 21, 2026; never deployed.
