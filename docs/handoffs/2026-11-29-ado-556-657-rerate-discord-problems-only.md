# November 29, 2026: Stories rating fix live + re-rate started (ADO-556), Discord "problems only" (ADO-657)

## FIRST-UP for next session
1. **PR #213 (ADO-657) needs Josh's OK to merge.** Reviewed (`/simplify`, `/code-review medium`, Codex 2
   rounds clean), checks green, smoke passes on the deploy branch. After the merge, register ADO-657 in
   `scripts/qa/verify-prod.mjs` CARDS if useful; AC 6 is "a PROD week with no good-news posts and one
   reminder per queue".
2. **ADO-556 re-rate: keep queuing batches.** Runbook `scripts/maintenance/2026-11-29-ado-556-rerate-v1.2.sql`
   (test-only). Step 1 = progress buckets over the 152 frozen ids; step 2 = queue the next 20 (it queues
   nothing while a batch is still waiting). Batch 1 done (20 rerated), batch 2 queued at 9:55 PM CT
   November 29; 112 left = about 6 more Stories runs. Run with the CLI v3 against PROD:
   `"$SB" db query --remote=osjbulmltfpcoldydexg --yes -f <step2 file>` (extract the statement with awk
   as this session did; the CLI runs one statement per call).
3. **`npm run verify:prod`:** ADO-645 verdict at 6 AM CT November 30; ADO-644 day 3 at the 1:47 PM CT
   dispatch November 30; ADO-642 still needs a refresh of 10+ rows (the re-rate can produce one:
   alarm changes move main-line flags).
4. **Josh decisions (on ADO-657):** Stories daily flag digest (recommended: off, after ADO-645 closes,
   because verify:prod's ADO-645 check reads the daily `stories_review` claim); Pardons recheck post
   (recommended: keep, it is the only notice of an unreviewed publish).
5. **Card list** Josh was reviewing (from the November 28 handoff): quick 633, 263; medium 632, 636,
   652, 579, 536; older to check 492, 94, 314, 229, 276, 74. Plus new **ADO-656** (faster Judge merge
   review: bulk select, no blocking).
6. **EO 14433:** Josh to review in admin (rating 1 -> 3 recommended; the Oxitec mention is fine, the
   order itself does not name Oxitec). EO 14439: 4 is right. Both clear the EO review flag (ADO-616).

## What was done
- **ADO-556:** PR #212 merged (`5779ff8`): prompt claude-v1.2 live. First natural v1.2 stories looked
  calibrated (routine at 2; Nvidia/Trump enforcement-assurance story at 4).
- **Re-rate design (Codex 4 rounds):** rounds 1-2 rejected NULLing `last_enriched_at` (the RPC then
  returns `never_enriched` with empty `new_article_ids`, so an article attaching while queued is never
  read; a merged-away queued story blocked every later batch). Final design merges
  `last_attempt_status: 'failed'` + `rerate_requested` into `enrichment_meta`, so the RPC retry branch
  picks the story with its watermark and unread ids intact, and new stories still run first (ordering
  is by `last_enriched_at`). The success write replaces `enrichment_meta`, clearing both keys.
  Batch 1 result: 13 stayed 3, 5 rose to 4 (DHS blinding a protester, prosecuting congressional
  investigators, DOJ voter challenges in 5 states, DOJ bid to erase an Alaska result, Alaska voter
  confusion probe), 2 dropped.
- **ADO-657 (commit `b5d4186` on test, PR #213 for main):** removed new-work posts (EO, pardons,
  SCOTUS, social drafts, Fronts `notify`), the Judge's own `uncertain` digest; SCOTUS posts only held
  cases, Judge only merges that failed twice (via `postDiscordReported`); review queues weekly through
  `runOncePerWeek` / `WEEKLY_CHECKS` in `scripts/lib/daily-check-claim.js` (same table/RPCs as
  migration 139; weeks Monday-Sunday CT; a missed Monday is caught up, a second run skips, an
  undelivered post retries). Guard test in `discord-alerts.test.mjs` fails on an unlisted sender
  (scripts, netlify, supabase/functions, agent prompts; workflow YAML not scanned). Judge workflow
  steps now set `ALERT_ENV`.
- **ADO-646 closed** (AC 6: 0 ANN errors, attach rate 100% before and after, smoke green).
- **ADO-656 created** (Todo): faster Judge merge review.
- Re-offend checks confirmed live: all 176 PROD pardons checked at least once, 22 in the last 7 days;
  174 quiet, 1 re_offended (June 1), 1 under_investigation (October 24).

## Gotchas
- The Bash tool collapses `\\` and mangles `\|` inside heredocs: two node edit scripts failed on
  markdown tables and template strings. Use the Edit tool for those.
- `git cherry-pick ... | tail -1 && next` hides a conflict (the pipe returns tail's exit code). On the
  PR #213 branch the social-draft files do not exist on main (never deployed), and the alerts doc
  conflicted; resolved by dropping the social files and taking test's doc.
- Auto mode blocked `gh pr merge` once; Josh left auto mode to allow it.
