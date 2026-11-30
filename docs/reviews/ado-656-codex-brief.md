Run `git status` and `git log -3 --oneline` first; stop and say so if you cannot see this repo's working tree.

# Codex review brief: ADO-656, admin Judge tab "Merge selected"

## Goal

Josh (the owner) said on November 29, 2026 that reviewing the Clustering Judge's merge suggestions is too slow. Each pair took: click merge…, wait for a preview popup, click Merge, wait for the call, wait for the whole list to reload. While one merge ran, a tab-wide busy flag (`manualBusy`) disabled every other row's buttons.

This change makes it faster:
- Each un-merged Judge row gets a tick box, and a sticky "Merge selected (N)" bar appears. One confirm lists every pair (kept story, absorbed story, articles moving), with a swap per pair. Then the merges run in the background.
- A running merge locks only its own row ("Queued…", "Merging…", then the result inline). The other rows stay clickable, and the list is not reloaded after a merge or dismiss (the ↻ button still reloads it).
- The merge loop is shared with the Stories tab "Combine" dialog (ADO-60). No new edge function, no bulk RPC: every merge is still its own `admin-judge-merge` call, logged and individually undoable with unmerge. The existing `admin-judge-merge` function gets one small change: `via: 'judge_bulk'` skips the per-merge Tracker refresh (like `via: 'stories_combine'` already does), and the runner sends one `refresh` after the batch.

## Acceptance criteria

1. Josh can tick several Judge rows and merge them with one confirm, with no per-pair popup.
2. While a merge runs, the other rows' merge/dismiss buttons stay usable; only the running row is locked.
3. Each row shows its own result inline (merged with articles moved / already merged / failed with reason); one failure does not stop the rest.
4. Chained pairs (sharing a story) run in order and never race; a test covers A+B then B+C.
5. Each merge still writes its own audit row and can be unmerged from the Judge tab.
6. The bulk runner is shared with the Stories tab Combine dialog (one code path), and the existing Combine tests still pass.
7. Works at phone width (360px): tick boxes and the Merge selected button are reachable.

## What to review

Commit range: `b3230a6..HEAD` on this worktree branch.

Files changed:
- `public/admin.html` (in-browser React/JSX, one big `text/babel` script)
  - Between the `// bulkCombine:start` / `// bulkCombine:end` markers: new `runMergeJobs`, `mergeOneJob`, `createStoryLock`, `buildPairPlan`.
  - Just after the markers: `invokeAdminJudgeMerge` and `loadMergePreviews` (moved out of `CombineStoriesModal`, now shared), and the page-wide `judgeStoryLock`.
  - `CombineStoriesModal`: `runCombine` now calls `runMergeJobs` and `loadInfo` calls `loadMergePreviews` (same behavior: one merge at a time, `via: 'stories_combine'`, lost-reply re-check, one Tracker refresh at the end, now sent by the runner).
- `supabase/functions/admin-judge-merge/index.ts`: `inBatch = via is 'stories_combine' or 'judge_bulk'` skips the per-merge refresh. The judge-log rationale for `judge_bulk` is the normal Judge-tab text. Backward compatible: an old deploy ignores `judge_bulk` (it refreshes per merge, as today) and already supports `action: 'refresh'`.
  - New `JudgeMergeConfirmModal` (just above `JudgeTab`).
  - `JudgeTab`: tick boxes, the "Merge selected" bar, `runPairs`, background `handleDismiss`, per-row status, the per-story lock. Root container switched from grid to flex column so the sticky bar can stick.
- `scripts/tests/admin-judge-bulk-merge.test.mjs` (new) and `scripts/tests/admin-bulk-combine.test.mjs` (one contract assertion moved to follow the loop into the shared runner).
- `package.json`: `qa:admin-bulk-combine` now also runs the new test (it is part of `qa:smoke`).

## Design decisions and why

1. **Shared runner, sequential.** `runMergeJobs` is the Combine loop lifted out: one merge per job, in order, a failure never stops the rest, and (when `via` is set) one Tracker refresh after the batch if anything merged. The Judge tab and Combine both call it.
2. **(Replaced in Round 3 by one serial write queue, see below.) Per-story lock (`createStoryLock`, one page-wide instance `judgeStoryLock`).** A batch runs sequentially, but Josh can also click a single row's merge… or dismiss while a batch runs. The lock makes any two tasks that touch the same story wait for each other; unrelated pairs run side by side. Every `admin-judge-merge` write takes it: Judge row merges and dismisses, the Manual Merge card, unmerge (`callJudgeMerge`, previews excluded) and the Stories tab Combine. Each merge attempt locks the two stories it actually touches, so a redirected attempt (3) re-takes the lock on its new target (released and re-acquired, never nested, so no deadlock). The lock and the rows' in-flight/status store (`judgeRowWork`) live at page level, so leaving and reopening the Judge tab mid-batch still shows queued rows and keeps the ordering. `invokeAdminJudgeMerge` gives up after 90 seconds so a stuck call cannot hold the lock forever (the lost-reply re-check then runs).
3. **(Removed in Round 2, see below.) Redirect when the kept story was already merged.** For A+B then B+C, B is gone by the time B+C runs. The server answers `survivor_is_merged` with `survivor_points_to = A`; `mergeOneJob` retries with A as the kept story (a visited set stops a corrupt loop), so the chain ends as one story. Combine leaves it off: a keeper merged away mid-batch is reported as failed, as before, because Josh picked that keeper. The row says "#B was already merged into #A, so this went there: Merged — n articles moved". If the absorbed story was already merged, the server's own `loser_already_merged` skip is shown as "Already merged into #X — nothing to do" (not an error). If the kept story already sits inside the absorbed one, it is reported as already merged without a second call. The confirm list (`buildPairPlan`) shows the same outcome in advance from fresh previews.
   - This is a judgment call: the card text could also be read as "report B+C as already merged and leave C alone". We chose to follow the chain because the Judge flagged both pairs as the same event, and the confirm shows it before anything runs.
4. **No list reload after a merge or dismiss.** Rows report inline; Home's Judge count is refreshed once per batch (`onReviewChanged`). A later reload (↻, a filter, an unmerge) drops finished row statuses (fresh server data wins) but keeps queued/running ones and failures, and drops ticks on rows that are gone. `judge_bulk` merges are logged with the rationale "Manual merge via admin Judge tab (Merge selected): …".
5. **One Tracker refresh per batch.** `refresh_tracker_derived()` re-applies the main-line rule over all stories; running it after each of up to 100 merges was the main avoidable cost. Judge batches now send `via: 'judge_bulk'` and one `refresh` at the end, the same pattern Combine already used.
6. **The Manual Merge card (merge by typed ids) and the unmerge popup are unchanged** and still use `manualBusy`, which now only disables their own popup buttons.

## What was verified

- `node scripts/tests/admin-judge-bulk-merge.test.mjs`: 18/18. A fake `admin-judge-merge` that behaves like `merge_stories` (migration 102) and fails the test if two calls touching the same story are ever in flight together. Covers A+B then B+C, already-merged cases, failures not stopping the rest, the lost-reply re-check, a redirect loop, Combine not redirecting, the redirected attempt waiting on its new target's lock, one refresh per batch, the lock (row click during a batch waits; unrelated pairs do not), the confirm plan, and the Judge tab wiring (page-wide lock and row store, every write locked, timeout). A mutation check (lock removed) makes the lock test fail.
- `node scripts/tests/admin-bulk-combine.test.mjs`: 17/17.
- `npm run qa:smoke`: passes.
- `@babel/parser` parses the `text/babel` script.
- Local browser run at 360x780 in Chrome (Playwright), every Supabase call mocked (no shared system touched): ticked 3 rows, the sticky bar stays at the top while scrolled, the confirm lists the 3 pairs with the chain note, the merges ran in the background while a dismiss on a 4th row ran and finished; results inline; page width stayed 360px. Call order seen: merge 1<-2, dismiss 6<-7, merge 2<-3 (refused), merge 1<-3, merge 4<-5, then one refresh.
- `/simplify` (4 reviewers) and `/code-review medium` were run and their findings fixed before this brief.

## Risks to probe

- The lock + redirect: can any interleaving of a batch, single-row clicks, the Manual Merge card and unmerge still send two writes touching the same story at once, or merge into a story the user did not expect? Can the lock deadlock?
- The 90-second timeout: the request keeps running on the server after the client gives up. The lost-reply re-check may run before the late merge commits and report "failed" for a merge that then lands. Acceptable?
- `judgeRowWork` is a module-level store with listeners; check the subscribe/unsubscribe and that a reopened tab renders queued rows correctly.
- Two concurrent `admin-judge-merge` calls in the same millisecond get the same `run_id` (`manual-admin-<Date.now()>`); `merge_stories` caps merges per run at 10. Is anything else keyed on `run_id`?
- Concurrent `refresh_tracker_derived()` calls (two batches finishing together). Migration 138 says concurrent refreshes are safe; confirm.
- A batch whose final `refresh` call fails leaves the Tracker stale until the next pipeline run (same as Combine today). Acceptable?
- React state: stale closures in `runPairs` / `handleDismiss` (they run long after the render that created them), the `inFlightRef` double-click guard, and the `[data]` effect that prunes ticks and statuses.
- Combine behavior must be unchanged (results order, skipped rows, one refresh at the end, `onFinished`).
- Phone layout: the tick box cell in the stacked `mobile-stack` table, the sticky bar (`.card` has `overflow: hidden`, so the bar sits outside the card).

Please report findings ranked P1 / P2 / P3 with file:line, and say which are real versus speculative.

## Round 2 (November 29, 2026)

Codex round 1 found one P1 and one P2. Both were reproduced and fixed. Review range for round 2: the round 2 commit (`HEAD~1..HEAD`), on top of round 1 (`b3230a6..HEAD~1`). Design decision 3 above (redirects) no longer applies.

**P1: a redirect could merge into a keeper the confirm never showed.** With a chain B -> A -> X, the confirm said "Keep A" but the runner merged C into X. An unmerge between the refused attempt and the retry also sent the retry to a stale story.
- Fix (a redesign, per the coordinator's decision): chain-following is gone. `mergeOneJob` and `followMergedKeeper` are removed. The runner calls `mergeOnce`: one `merge` call per pair, never retried against another story.
- If the kept story was already merged away, the server's `survivor_is_merged` reply becomes "#B was already merged into #A, so nothing was written" (kind `not_run` after the code-review pass below, so the row stays retryable; `already` only when the kept story sits inside the absorbed one). If the absorbed story was already merged away, it stays the server's `loser_already_merged` skip ("Already merged into #X — nothing to do"). Nothing is ever written to a story the confirm list did not show.
- A+B then B+C: B+C reports "#2 was already merged into #1, so nothing was written", and C is left alone. The confirm list says the same in advance and greys the pair out ("#B will already be merged into #A by then, so nothing is written for this pair. Tick #A and #C together if they belong in one story."). `buildPairPlan` no longer has a `target`; it marks such pairs `nothing`.
- The per-story lock stays: the order still decides which pair writes.
- This also changes Combine: a keeper merged away mid-batch now reports "already merged into #X, nothing was written" instead of "Failed: … (#X)".

**P2: a timeout could leave a merge that landed marked failed, with no Tracker refresh.**
- `invokeAdminJudgeMerge` marks its 90-second timeout error `noReply: true`.
- In the runner, a no-reply merge (after the existing lost-reply re-check) is kind `unknown`: "No reply after 90 seconds, so the result is unknown (the merge may still finish). Reload to check." It shows amber in both tabs, and Combine's summary counts it.
- That pair's two stories stay locked against row clicks until the batch ends (`runExclusive(ids, () => batchDone)`). Later pairs in the same batch that touch them are not run ("Not run: an earlier merge of #X in this batch got no reply. Reload to check, then try again.", kind `not_run`, nothing sent).
- The end-of-batch Tracker refresh is now sent whenever the batch sent any merge call, not only when one was classified merged.

**Verified**
- admin-judge-bulk-merge: 18/18, run 3 times. New tests: timeout gives `unknown`, skips the later pair and still sends the refresh; the refresh is sent when the only result is `unknown`; a row click waits for the batch after a timeout; a Combine keeper merged mid-batch gives `already`; the plan never redirects; no redirect code is left.
- admin-bulk-combine: 17/17. `npm run qa:smoke` passes. The JSX parses.
- 360px browser run: B+C shows "already merged … nothing was written". Call order: merge 1<-2, dismiss 6<-7, merge 2<-3, merge 4<-5, refresh.
- `/code-review medium` on the round 2 diff found 8; all real and fixed: 3 by one pattern change (result kinds), 2 by one change (the hold), 2 by one change (the plan text), and 1 one-off (the test fake). In detail:
  - Result kinds. A new kind `not_run` (amber, retryable) covers "kept story already merged away, nothing was written" and "not run after a no-reply". `already` now means only that the pair is one story already. `MERGE_RETRY_KINDS` = failed, unknown, not_run. Combine keeps those stories ticked, counts them in its summary and toast ("N not done"), and its "k of n done" no longer stalls. On the Judge tab such rows stay tickable and keep their merge…/dismiss buttons. A reload keeps failed and not_run statuses and drops unknown.
  - The hold. On "unknown", the lock task itself now waits for the batch to end, and the row is handed back separately. A click queued during the 90-second wait can no longer run before the hold (tested with a click queued before and after the timeout). The hold lasts only to the end of the batch; after that the row says "reload to check". This is documented in the runner comment.
  - The plan text. A pair made empty by a pair above is described conditionally ("If the pairs above go through, …"); one made empty by an existing merge is stated as fact. The "Tick #X and #Y" tip follows a chain to the live story.
  - The test fake. The no-reply branch now runs after the missing-story guard.

**Round 2 risks to probe**
- Any remaining path that writes to a story other than the pair's two ids.
- The `batchDone` hold. Can it deadlock a batch against itself? Pairs that touch an unsure story are skipped before they take the lock. Can it leave a lock held after the batch? It is released in `finally`.
- A merge that lands after the end-of-batch refresh still leaves the Tracker stale until the next pipeline run. This is accepted: it can't be known without polling.

## Round 3 (November 29, 2026)

Codex round 2 found one P1 (reproduced): the no-reply hold could deadlock through a queued row action. Example: batch A+B, then C+D; a row action on B+C queues while A+B runs; A+B times out. A+B held its lock until the batch ended, B+C reserved C while waiting for B, and the batch waited on C+D. This was the second round in the same lock/hold area, so the scheduling was **redesigned, not patched**, to the coordinator's design.

**Please review the whole card: `b3230a6..HEAD`.** The scheduling now lives in these functions in `public/admin.html`:
- `createWriteQueue` (new, inside the `bulkCombine` markers).
- `runMergeJobs` (rewritten on top of the queue) and `mergeOnce` (unchanged since round 2).
- `mergeWriteQueue` and `refusedReply` (module level, after `loadMergePreviews`).
- In `JudgeTab`: `callJudgeMerge`, `handleDismiss`, `runPairs`, and the `[data]` effect.
- In `CombineStoriesModal`: the `runMergeJobs` call.

**The design**
1. **One page-wide serial FIFO queue** (`mergeWriteQueue = createWriteQueue()`) for every `admin-judge-merge` write: Judge "Merge selected", a row's merge… and dismiss, the Manual Merge card, unmerge (`callJudgeMerge`; previews are not queued), and the Stories tab Combine.
   - Writes run one at a time, in click order. A batch queues all its pairs at once, so it stays together.
   - Each write waits only for the write in front of it. There are no per-story locks, no lock ordering and no holds, so no wait cycle is possible.
   - Rows stay clickable. A click queues its write, and the row shows "Queued…" until it reaches the front, then "Merging…" / "Dismissing…".
2. **No reply (90 s timeout for a write, 15 s for a read-only preview such as the lost-reply re-check, so the re-check can't hold the queue slot long).** The merge row is `unknown`, and its two stories go into the queue's `unsure` map, stamped with the time; the queue moves straight on.
   - A queued or later write that touches an unsure story is **refused when it reaches the front** and never waits. In the runner it becomes `not_run` ("Not run: an earlier merge on #B got no reply. Reload to check, then try again."). For the popups and dismiss it is reason `earlier_no_reply`, which has plain text in `MERGE_REASON_TEXT`.
   - A raw no-reply thrown by a popup write or a dismiss also marks its stories.
   - A mark clears when a Judge list load that **started after it** succeeds (`fetchVerdicts` passes its start time to `clearUnsureBefore`). A load that was already in flight when the timeout hit does not clear it. The Combine "not run" text now says to reload the Judge list.
   - A row's `unknown` status is dropped once its stories are no longer unsure.
3. **Tracker refresh.** One refresh is sent when the queue empties, if any batch merge (`via` set, which skips the server's own refresh) went out since the last one. This covers batches where the only result is `unknown`, back-to-back batches (one refresh after both), and row actions queued behind a batch. The refresh is fired and not waited for, so it never holds the queue.
4. **Kept from round 1:** no redirects, already-merged reporting, the `not_run` kind, and Combine sharing the runner.
5. **Deleted:** `createStoryLock`, `judgeStoryLock`, `runExclusive`, `batchDone` and the hold code.

**Verified**
- admin-judge-bulk-merge 18/18, run 3 times.
- Codex's interleaving, reproduced: batch A+B, C+D; a row merge on B+C and a dismiss on B+C queued while A+B runs; A+B times out. It finishes (guarded by a 2-second "deadlock?" timeout in the test): B+C is `not_run`, the dismiss gets `earlier_no_reply`, C+D is merged, one refresh is sent, and writes never overlap.
- New tests:
  - Serial click order: a row click during a batch waits its turn, even on unrelated stories.
  - The queue: a throw does not stop the next write; a no-reply throw marks its stories unsure until cleared.
  - One refresh after two back-to-back batches.
  - The refresh is sent when the only result is `unknown`.
- Existing cases kept: A+B then B+C, already-merged, failures, lost reply, Combine keeper merged, and the plan.
- admin-bulk-combine 17/17 (two contract assertions now point at the queue). `npm run qa:smoke` passes. The JSX parses.
- 360px browser run, mocked: call order merge 1<-2, merge 2<-3, merge 4<-5, dismiss 6<-7, refresh. The dismiss now waits its turn behind the batch.

**`/code-review medium` on the round 3 change** found 8; 7 fixed, 1 kept on purpose:
- Fixed by one pattern change (nothing but the write itself holds the queue slot): the closing refresh is no longer awaited inside the queue, and the re-check preview times out after 15 s instead of 90 s.
- Fixed by one change (when an unsure mark clears): the start-time rule above, plus the Combine text pointing at the Judge list.
- One-offs:
  - A thrown `onResult` can't stop the rest of the rows being reported (the runner catches and logs it).
  - Dismiss wording: "Dismiss failed" for a real failure, "Dismiss not sent" for a refusal.
  - The unused `whenIdle` was removed.
  - Combine now says "Waiting for other merges on this page… to finish first" while its first write is queued.
- Kept on purpose: unrelated writes wait behind each other (for example, a Combine behind a long Judge batch, or the Manual Merge popup showing "Merging…" while queued). That is the serial-queue trade you chose; the waiting hint softens it.

**Round 3 risks to probe**
- Can anything still wait on anything other than the write in front of it?
- `pending` / `finish` bookkeeping: a write queued right as the queue empties, a task that throws, and two batches back to back.
- After a Judge list load clears a mark, a timed-out request may still be running on the server, and the next write on those stories then runs. This is accepted; the load is the check the row asks for.
- Serial order makes a long batch delay an unrelated action (including Combine and the Manual Merge popup). That is the intended trade for no deadlocks.

## Round 4 (November 29, 2026)

Codex round 3 found one P1 and one P2 on the full card. Both shared one root cause: whether the server gave a definitive answer was decided in more than one place. That cause is now fixed in one place. **Please review the whole card: `b3230a6..HEAD`.**

- **P1: transport errors bypassed the unsure-story protection.** Fetch, network and relay errors became ordinary errors, so the re-check could call them failed and let B+C run.
- **P2: a stalled HTTP error body could hold the queue forever.** The timeout was cleared before `fnError.context.json()` was awaited.

**The fix (one function decides):** `exchangeAdminJudgeMerge`, inside the `bulkCombine` markers, is now the only `supabase.functions.invoke('admin-judge-merge')` call site on the page.
- It runs the **whole exchange (request + any error-body decoding) inside one deadline**: 90 s for a write, 15 s for a read-only preview.
- It returns exactly one of:
  - `{ definitive: true, data }`: a decoded 2xx object.
  - `{ definitive: true, error }`: a decoded 4xx the server sent on purpose, from a `FunctionsHttpError`.
  - `{ definitive: false, reason }`: timeout, a thrown invoke, a `FunctionsFetchError` or `FunctionsRelayError` (anything that is not a `FunctionsHttpError`), any 5xx (the body is not read), an unreadable error body, or an empty or non-object 2xx.
- `invokeAdminJudgeMerge` wraps it for the existing callers. A non-definitive result throws an error marked `indeterminate: true`; a definitive 4xx throws a plain error.
- The write queue marks a task's stories unsure on an `indeterminate` throw. `mergeOnce` maps `indeterminate` to `unknown` (stories marked unsure, so later writes on them are refused) and anything else to `failed`.
- The **lost-reply re-check is removed.** Nothing re-classifies a non-definitive outcome; the old `noReply` flag is gone. A dismiss with no definitive answer shows `unknown` too.

**Verified**
- admin-judge-bulk-merge 22/22, run 3 times. New tests run the real `invokeAdminJudgeMerge` / `exchangeAdminJudgeMerge` against a fake Supabase client shaped like functions-js errors:
  - Transport error before the commit (the server commits later): `unknown`, B+C refused and never sent, and C stays untouched after the late commit.
  - A 400 whose body never completes: `unknown` at the deadline. A stalled 504: `unknown` at once ("Server error 504"), body not read. A call that never answers: `unknown` at the deadline. In every case the queue moves on, and a later pair on those stories is refused.
  - A decoded 400: `failed` with the server's message, nothing unsure. Also covered: relay error, thrown invoke, unreadable 409 body and empty 2xx are all indeterminate; a 2xx object is returned as data.
  - A lost reply is now `unknown`, with no re-check call.
  - Contracts: one call site, the deadline wraps the whole exchange, no `noReply` or re-check left.
- admin-bulk-combine 17/17 (one contract assertion now points at `exchangeAdminJudgeMerge`). `npm run qa:smoke` passes. The JSX parses. The 360px mocked browser run is unchanged.

**Round 4 risks to probe**
- Is there any status or error shape that is classified definitive but could hide a committed write? For example, a 4xx from a gateway in front of the function.
- A 500 from the function's own `rpcError` path ("Merge failed") is now `unknown`, not `failed`, even though the RPC rolled back. This is the safe side: the user reloads to check.
- The `seconds` override parameter exists for the tests; app callers use the default.
