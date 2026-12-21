# December 21, 2026: workflow cleanup part 2 (ADO-659, closed)

## What changed
- **CLAUDE.md** went from 531 to 155 lines (on `test`, commit f404cdc). `main` still has the old one.
- **One workflow:** the order of steps, the skip rule and the Codex round limits are defined only in CLAUDE.md, "For TEST".
  `/start-work`, `/validate`, `/end-work`, `pr-workflow.md` and `ado-workflow.md` point to its steps by number.
- **`.claude/rules/`**: database, pipeline, edge function and frontend notes. Each loads only when a matching file is opened.
- **One Claude reviewer:** `/code-review medium` replaces the two plugin reviewers.
- **`REVIEW.md`** is on `main` (PR #216, 6dd2894). A real run reported "Followed REVIEW.md from the default branch".
- **Codex limit:** the 2-round cap now covers reader-facing pages. Everything else runs until clean.
- **Stale facts fixed:** React frontend, 250 GB of data transfer, $100 budget (`AGENTS.md`, `llms.txt`, several docs).
- **`/end-work`** gained the handoff step it was missing. The `ado` skill gained search and link examples (the search one
  was run against the live board; the link one was not).
- `.agents/skills/` (untracked copies from August) was deleted. All 5 files matched versions in git history.

Josh saw the list of removed and moved rules before the push. The old file: `git show 1c92315:CLAUDE.md`.

## Review
- `/code-review medium`: 4 real findings, all resolved.
- Codex: 6 real findings over 3 rounds, clean on round 4. The worst was a new rule that told every new table to allow
  public reads. Three rounds found copied workflow steps that contradicted each other, which is why they now live in one place.
- Tests: 33 of 35 smoke tests, 256 UI tests and the type check pass. The other two need the TEST database.

## Gotchas
- Do not give a rules file a pattern that matches `docs/features/*/prompt-*.md`. On `main` it would load into every PROD
  routine as it reads its own prompt.
- No routine config or prompt mentions CLAUDE.md. Whether cloud runs load it on their own is not documented, so treat a
  CLAUDE.md change on `main` as something that could reach them.
- `REVIEW.md` is read from `main`, never from the working tree. Changing it needs a PR.
- TEST is paused, so `qa:integration` and `qa:concurrency` fail with `ENOTFOUND`. Splitting them out is on ADO-612.

## Next
1. ADO-656: Josh tries "Merge selected" on the PROD Judge tab at phone width. ADO-633: look at the PROD Feeds tab.
2. ADO-660: close it once a scheduled Track Pardons run passes. Next pardons work is ADO-661.
3. From November 29: finish the ADO-556 re-rate, and run `npm run verify:prod` for ADO-645, 644 and 642.
4. Outage follow-ups, carded: ADO-662 (OpenAI spend is not recorded, so the $5 daily cap never triggers; `budgets` has had
   no new rows since August 20), ADO-663 (an alert that says when OpenAI is out of credits) and ADO-664 (the news job
   re-tags articles that have nothing to tag). Recommended order: 662, 663, 664.
