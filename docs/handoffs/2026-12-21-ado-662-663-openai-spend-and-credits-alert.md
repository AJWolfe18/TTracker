# December 21, 2026: OpenAI spend and out-of-credits alert (ADO-662, 663), in-flight cards checked

## State
| Card | State | What is left |
|---|---|---|
| ADO-662 record OpenAI spend | Active, on test | PROD: a run writes today's `budgets` row; one full day is close to the OpenAI usage page |
| ADO-663 out-of-credits alert | Active, see its card | Same PR as 662 |
| ADO-664 stop re-tagging | New, not started | Full design on the card; no migration |
| ADO-551 SCOTUS labels | Testing, PR #218 open | Deploy `admin-update-scotus` to PROD first, then merge |
| ADO-556 re-rate | Active | 120 of 152 done; run step 2 of the runbook twice (20, then 12) once the outage stories have summaries |

Closed after an acceptance check: ADO-644, 645, 647, 648, 649, 657. Every other card in Testing has a December 21 comment
saying exactly what is missing. ADO-642 stays open: in 300 PROD runs no refresh changed 10 rows (the biggest changed 4).

## What changed in the news job
- Every OpenAI call is counted from its token counts (`scripts/lib/openai-spend.js`) and saved with `increment_budget`. At $5 a
  day embeddings and tags stop until midnight UTC. That shows in the Failures tab, not in Discord.
- A failed save is reported, never retried: a lost database reply would count twice (Codex).
- Out of credits posts one Discord alert a day through `daily_check_claims`; the general failure alert stays quiet only then.
- Not solved: after a long outage a run embeds 100 articles but tags 50, so the rest is grouped untagged. The alert says to tag a
  backlog over 50 before topping up. Holding articles back was tried and removed: it is only safe with ADO-664's new selection.

## Gotchas
- `articles.entities` defaults to `[]`, so only `topic_slug IS NULL` means "not tagged yet". Use the CORRECTION comment on ADO-664, not the first design.
- `scripts/tests/fixtures/news-job.mjs` runs the real job on a fake database and OpenAI. Use it for ADO-664.
- Auto mode blocked a direct `codex.exe` run on the ADO-551 deploy branch. Its code had Codex in August (PR #115).
- Josh decided on November 29 to switch the Stories daily flag digest off once ADO-645 closed. It closed; the change is not made (ADO-602).

## Next
1. Merge the open PRs (each lists its PROD step), then prove ADO-662 and 663 on PROD.
2. Build ADO-664.
