# December 21, 2026: articles are tagged once and grouped after that (ADO-664), Stories digest off (ADO-602)

## State
| PR to main | Card | Note |
|---|---|---|
| #218 | ADO-551 SCOTUS labels | Open. Deploy `admin-update-scotus` to PROD first (needs Josh's OK) |
| #219 | ADO-662, 663 OpenAI spend and credits alert | Open |
| #220 | ADO-602 Stories digest off | Open, independent of the others |
| #221 | ADO-664 tagging | Open, **stacked on #219**: merge #219 first, then rebase `deploy/ado-664-retagging` onto main |

ADO-660: pardons 240 and 241 are public. Close it when a scheduled Track Pardons run passes (about 21:53 UTC daily).
ADO-633: Josh still has to open the PROD Feeds tab. ADO-665: not started, waits for Josh's answer (does a story stay
visible while it waits for new copy? Recommended: yes).

## ADO-664: how it works now
- `scripts/rss/tagging-queue.js` decides what is tagged and what waits. `topic_slug IS NULL` is the only sign.
- One rule for failures: only a problem with the article itself costs one of its 5 tries (a `tagging_failed` row in
  `pipeline_skips`). An OpenAI or database outage costs nothing, three errors in a row stop tagging.
- Articles stuck because of an error make the run fail, so the normal "Pipeline failed" alert goes out.
- `scripts/lib/read-all.js` reads past PostgREST's 1,000 rows, also for the grouping RPC (checked on PROD, read-only).
- Different from the card: the window is 31 days, not 14, because grouping looks back 30. Retry rows are kept 35 days.
- Accepted: an article with an unusable answer is grouped after its first try, without a slug. PROD had 0 in 30 days.

## Reviews
- ADO-664: `/code-review medium` twice, Codex four rounds, the last one clean. Most findings were two patterns: reads cut off at
  1,000 rows, and outages counted against the article.
- ADO-602: `/code-review medium` no important findings, Codex clean.

## Gotchas
- A worktree in the scratchpad has no packages. Link `node_modules` one folder ABOVE the worktree, not inside it: Node
  finds it, and removing the worktree cannot empty the main one.
- `npm run codex:review -- x.md | tail` hides a failure: check that `x.result.md` exists. The usage limit hit once.

## Next
1. After each merge, prove the card on PROD: 551 labels on a denied case; 662 today's `budgets` row with a $5 cap; 663 a
   green news run; 664 no id twice in the "Sent:" lines of two runs in a row; 602 no Stories step in the daily run.
2. ADO-665 once Josh has answered.
3. ADO-556: 32 stories left to re-rate, a PROD write.
