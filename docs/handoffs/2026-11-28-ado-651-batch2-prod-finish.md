# November 28-29, 2026: batch 2 finished on PROD, verify:prod shipped, Stories alarm calibration (ADO-556)

## FIRST-UP for next session
1. **ADO-556, Josh's OK needed:** open the PR to `main` for prompt `claude-v1.2` (commit `6a8d461` on `test`:
   `docs/features/stories-claude-agent/prompt-v1.md` + `scripts/tests/agent-prompt-contracts.test.mjs`). Codex clean
   on round 3. No DB change. The Stories routine reads the prompt from `main`, so nothing changes on PROD until it merges.
   After the merge, watch the alarm spread of the first v1.2 stories (`enrichment_meta->>prompt_version = 'claude-v1.2'`).
2. **ADO-556 re-rate, Josh to decide:** re-queue only the last 30 days' high-stakes stories (elections, courts,
   deportations, prosecutions; about 100-200) once v1.2 is live, or leave old stories as they are. About $0 cash.
3. **`npm run verify:prod`** to close cards when their windows pass:
   - **ADO-646 AC 6:** 6 PROD runs after the change, about 9 AM CT on November 29.
   - **ADO-645:** the verdict is ready at 6 AM CT on November 30.
   - **ADO-644:** days 2 and 3 are the dispatches near 1:47 PM CT on November 29 and 30.
   - **ADO-642:** the 0-row refresh needs 5 more runs under 2 s, plus one refresh of 10+ rows (flip a few
     stories' main-line flags if none comes naturally).
4. **Josh's admin clicks:** EO 14433 (pests, rated 1; its findings fit 3) and 14439 (November 25, rated 4) are the only
   flagged EOs. Reviewing them stops the repeating EO Discord alerts. 14433 is also the last open item on ADO-616.
5. **Discord noise:** if Josh's alerts are the daily stories digest (`scripts/monitoring/alert-needs-review.js`,
   `--domain stories`), he may want it off or weekly. He was asked which alert; no answer yet.
6. **Josh is reviewing the card list** given this session (PROD fixes only, no TEST-only work). Quick: 633 (PROD
   compliance-rules table), 263 (pardons data). Medium: 632, 636, 652, 579, 536. Older cards to check first: 492, 94,
   314, 229, 276, 74.

## What was done
- **ADO-651 closed:**
  - Codex round 4 found 3 real P2s. Two had one cause: a re-run attempt is its own event, at its own start time.
    That part was redesigned as attempt records (`attemptRecords`, `attemptsOf`). The third was a one-off: the
    story-maintenance check WAITs until each step was really called.
  - Round 5 was clean. Committed as `e0bceb0`.
- **Batch 2 on PROD:**
  - Migration 145 on TEST, then a green TEST run, then 145 on PROD, then a green 12:47 AM CT PROD run.
  - rss-enqueue and queue-stats undeployed on TEST and PROD. ADO-653 closed.
- **ADO-646 catch-up:**
  - The first retirement pass was finished by hand: 24,736 embeddings across 16,766 stories.
  - The aging backlog was drained by hand (the slow case): 18,850 stories aged, 0 timeouts. Stories now: 18,635 stale,
    163 stable, 51 growing, 813 emerging.
  - VACUUM FULL articles took 26 s. Database 791 to 555 MB (1,009 MB at the start of this cleanup); articles 313 to 77 MB.
- **PROD hold-back check:**
  - 289/289 EOs, 176/176 pardons and 244/244 SCOTUS cases are public. Only 2 EOs are flagged, and both are public.
  - 64 stories carry `needs_review`, which the site ignores (ADO-632 is the admin queue).
- **ADO-556:**
  - The inflation is fixed, but the ratings overcorrected (30 days: 0 at 5, 11 of 2,214 at 4; ballot-blocking suits,
    a deported citizen and a defied order were rated 3-4).
  - Josh's rule: judge the act, not whether it succeeded; a story about the act being stopped is a win.
  - Implemented as prompt v1.2 (above).
- **New rule (Josh), in CLAUDE.md and memory:** read-only tooling gets at most 2 Codex rounds, provided every major
  finding is fixed. Anything touching PROD data, migrations or the pipeline still runs until clean.

## Gotchas
- Supabase CLI v3 `db query` runs a multi-statement string as one transaction, so `SET lock_timeout; VACUUM` fails with
  25001. Check `pg_locks` first, then run the VACUUM as a statement of its own.
- Edit with `replace_all` on a version string also rewrites changelog history. Restore the old rows afterwards.
- `.claude/worktrees/deploy-642` is another empty, unregistered leftover folder. Josh was asked; it is not deleted.
