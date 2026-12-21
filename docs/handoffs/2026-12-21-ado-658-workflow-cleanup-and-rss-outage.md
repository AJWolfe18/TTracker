# December 21, 2026: workflow cleanup part 1 (ADO-658) and the 5-day news outage

## News outage (resolved)
- **What happened:** the OpenAI account ran out of credits on December 16. The PROD RSS job stops at its first
  embedding call when that happens, so no new stories were created until December 21. Articles were still saved.
- **Alerts:** each failed run did post to Discord. A no-credits failure looks like any other failed run.
- **Fix:** Josh added $10. The RSS job embeds 100 articles a run but tags at most 50, so a big backlog would have been
  grouped partly untagged. With the schedules paused (`ENABLE_PROD_SCHEDULES=false`), the 548 waiting articles were
  tagged first by `scripts/maintenance/2026-12-21-tag-unclustered-backlog.mjs` (Codex clean on round 2), then the RSS
  job was run back to back (8 runs, 45 minutes).
- **Result:** 0 articles waiting, 383 new stories, schedules back on, no scheduled job skipped.

### Check next session
- Summaries: the Stories routine writes 40 every 2 hours, so all 383 should be live by about 8:30 AM CT December 22.
  `SELECT count(*) FROM stories WHERE last_enriched_at IS NULL AND status = 'active'` should be near 0.
- About 8 likely duplicate pairs were left for the Judge, for example 20964/21134, 21017/21048, 21109/21135, 21157/21172.
- Not carded yet, ask Josh: OpenAI spend is not recorded in `budgets`; a no-credits alert should stand out; the tag
  phase asks OpenAI again, every run, about articles that truly have no entities.

## Supabase
Org upgraded to Pro and PROD moved to Micro compute (December 21). The TEST project is paused: restoring it adds about
$10/month. ADO-585 still needs the CLAUDE.md data limit updated (5 GB to 250 GB), which is in ADO-659.

## Workflow cleanup, part 1 (ADO-658)
Source: Josh's Claude Doc "Claude Code workflow review, December 2026".
- **Project memory** had grown to 98,000 characters, too big for a tool result, so no session since October 24 had loaded
  it. Now 29,000. Nothing deleted: 203 notes moved word for word to `archive-<topic>` entities in memory-deep. Backups in
  `~/.claude-memory/_backups/2026-12-21/`. The 40,000 limit is in `docs/memory-policy.md` and `/end-work`.
- **PROD guard:** `~/.claude/hooks/ttracker-prod-guard.mjs`, registered in `.claude/settings.local.json` on Josh's PC
  only, so an unattended cloud job can never wait on its question. It asks before PROD database writes, PROD function
  deploys and scripts aimed at PROD. It passes only clear read-only forms, so put `--read-only` right after `db query`.
- **Removed:** the standing approval for `mcp__supabase-prod__execute_sql`, and both commit reminder hooks.
- **Decided against:** asking before every `git push`, locking `/end-work`, retiring the memory server (Josh).

## PROD deploy, afternoon (PR #215, 62e336f)
ADO-652, 633, 263 and 656 are live: migrations 146, 147 and 148, and the edge functions admin-feeds,
admin-update-pardon, pardons-active and admin-judge-merge. PR #214 (ADO-660) merged first and was folded in.
- The 148 preflight stopped the deploy once: two pardons added December 2 were not covered (a tenth company, and "---" as
  a district). Its final check then found "Middle District of Tennessee _". All are fixed on PROD, main and test.
- Checked afterwards: anon sees 294 published orders, feed rules are closed to anon, Track Pardons is green on the new
  code (238 parsed, 0 errors), 241 pardons, 10 companies, no duplicate keys.
- Pardons 240 (Billie Holiday) and 241 (Joe Louis) wait for the pardons agent, then the review queue if flagged.

## Review
- PROD guard: 5 Codex findings over 4 rounds, 4 fixed, 1 left on purpose (the PROD connector always asks). Clean at the end.
- Release branch: Codex raised a timing point (no order import on old code before migration 146) and one lint fix. Both done.
- `/code-review medium` on 1c92315: 1 known limit and 3 notes on the one-time tagging script (already run, 0 missed; left as is).
  `/simplify` was not run on this work.
- **Known limit:** the PROD guard protects Josh's PC only. Other machines and cloud sessions still allow every shell command.

## Next
1. Josh, on PROD: try Merge selected at phone width (ADO-656), look at the Feeds tab (ADO-633), and check that the Supabase
   dashboard no longer says the org is over its limits (ADO-585). Then close all three.
2. December 22: stories waiting for a summary should be near 0, and the likely duplicate pairs should be merged.
3. ADO-660: close it after a scheduled Track Pardons run passes.
4. From November 29: the ADO-556 re-rate, and `npm run verify:prod`. Run on December 21 it could not judge ADO-642, 644 or 645,
   because the `since` dates in `scripts/qa/verify-prod.mjs` are three weeks old: move them to December 21 after 2 PM CT and
   re-run in a few days. What it could read looked good (ADO-644 started on time 3 of 3 days; ADO-642 had 0 lookup timeouts).
5. Proposed card, waiting on Josh: record OpenAI spend, make a no-credits alert stand out, stop re-tagging empty articles.
