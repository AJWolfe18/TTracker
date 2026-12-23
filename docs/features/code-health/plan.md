# Code health and faster sessions: execution plan

Written December 22, 2026. Written so that Sonnet can execute it. Status lives in ADO, not here.

**Goal:** ship more per session, with better quality and fewer tokens, and remove the dead and repeated code.
**Service cost:** $0. No AI calls, no new services. The only possible cost is restoring the paused TEST project (about
$10 a month), which session 5 needs.

## Open decisions (Josh)

- [ ] **Cards.** OK to create the three new cards below (A, B, E)? Blocks: nothing, but sessions 1, 2 and 5 have no card until then.
- [ ] **Restore TEST.** It was unreachable on December 22, 2026. Blocks session 5, and `/verify` with real data. Sessions 3 and 4
      can use the no-TEST check in 3.4 instead.
- [ ] **`public/shared.js`** (899 lines). No page loads it; only its own test does. Default: keep it. Blocks nothing.

## The sessions

One session per row. Run `/clear` between them.

| # | Card | What | Model and effort | Needs |
|---|---|---|---|---|
| 1 | New card A | Lighter review path, quiet tests, "done" checks, `/verify` | Sonnet, medium | nothing |
| 2 | New card B | Delete 112 dead files (22,224 lines), stop tracking `node_modules` | Sonnet, medium | nothing |
| 3 | ADO-640 | Split `admin.html` into one file per tab | Sonnet, high | open PRs merged |
| 4 | ADO-641 | Clean up each tab, one tab per session | Sonnet, high | session 3 on PROD |
| 5 | New card E | Share the repeated admin function code | Opus, high | TEST |

Sessions 1 and 2 can run now. Do them in that order: 2 uses the quiet test command from 1.

## Rules for whoever executes this

1. Do only what the session lists. If you notice other work, write it in the final report and leave it alone.
2. Before editing, run `git branch --show-current` (must print `test`) and `git status --short`. These two were already
   there and are not yours, never stage them: `supabase/.temp/cli-latest` and `exec brief for blueprint.png`.
3. Stage files by name. Never `git add -A`.
4. **Stop and ask Josh** when: a command's result differs from the "Expect" line and one look does not explain it; a file
   or line named here no longer exists; the same check fails twice after a fix; or a step would write to PROD.
5. Text to replace is quoted exactly. If the quoted text is not in the file, stop. Do not guess an equivalent.
6. PROD: nothing here is merged to `main` without Josh's OK. The steps are in `CLAUDE.md`, "For PROD".
7. Never edit `scripts/rss/hybrid-clustering.js`. Josh's standing rule: it stays as it is.

---

## Session 1: workflow (new card A)

**Done when:**
- [ ] `npm run qa:smoke:quiet` prints one summary line when all suites pass, and exits 1 when a suite fails
- [ ] `CLAUDE.md` has the light path, runs the full suite once, and is still under 200 lines
- [ ] `/start-work` writes a "Done when" list before any code
- [ ] `/verify` exists and was run once on a real page

### 1.1 Quiet test command

1. `git mv` does not work on an untracked file, so check first: `git ls-files docs/features/code-health/smoke-quiet.mjs`.
   If it prints nothing, use `mv docs/features/code-health/smoke-quiet.mjs scripts/qa/smoke-quiet.mjs`. Otherwise `git mv`.
2. In `package.json`, add this line directly above the `"qa:smoke":` line:
   ```json
   "qa:smoke:quiet": "node scripts/qa/smoke-quiet.mjs",
   ```
3. Run `npm run qa:smoke:quiet`. Expect: `37 of 37 smoke suites passed` (about 25 seconds).
4. Prove that it can fail. In `scripts/tests/og-image-card.test.mjs`, add `throw new Error('on purpose');` as the last line.
   Run it again. Expect: `FAILED qa:og-card`, then `36 of 37`, exit code 1. Remove the line, and confirm with
   `git diff --stat scripts/tests` (expect no output).

Leave `qa:smoke` itself alone: CI uses it.

### 1.2 CLAUDE.md

**Edit 1.** In "For TEST", replace steps 1 and 2:

> 1. Change the code and run the tests: the relevant `qa:*` suite, then `npm run qa:smoke` and `npm run lint`. Try 2-3
>    edge cases. `npm run qa:smoke:db` writes test rows

with:

> 1. Change the code and run only the tests for what you changed. Try 2-3 edge cases. Run the full set once, after the last
>    review fix and before step 5: `npm run qa:smoke:quiet` and `npm run lint`, plus `npm run test:ui` and `npm run build` if
>    `src/` changed. Repeat it only if code changed after it. `npm run qa:smoke:db` writes test rows

and replace

> 2. Run `/simplify` (Josh wants human-readable code), then re-run the tests.

with

> 2. Run `/simplify` (Josh wants human-readable code), then re-run the tests for what you changed.

**Edit 2.** Directly after the paragraph that starts with `**Skip steps 2 to 4** only for`, add:

> **Light path: what breaks if it is wrong?** When a change only affects how a page looks or reads (layout, styling, wording),
> replace steps 2 to 4 with one `/code-review medium` and `/verify`. Anything that fetches, saves, sorts, filters, counts or
> dates data takes the full path. So do sign-in, database, pipeline, edge function, agent prompt and workflow changes, and
> bugs whose cause was not obvious. If unsure, take the full path.

**Edit 3.** In "Always", add as the first bullet:

> - **Do what was asked.** If you notice other work worth doing, list it at the end and leave it alone.

**Edit 4.** In "Commands", add below the `npm run qa:smoke ` line:

> `npm run qa:smoke:quiet                              # same suites side by side (25 s), prints only failures`

Check: `wc -l CLAUDE.md`. Expect: under 200.

### 1.3 Skills that point to those rules

The rules live only in `CLAUDE.md`. Do not copy them into the skills.

- `.claude/skills/end-work/SKILL.md` and `.claude/skills/validate/SKILL.md`: replace `with the skip rule and the Codex round limits`
  with `with the skip rule, the light path and the Codex round limits` (once in each file).
- `.claude/skills/validate/SKILL.md`: in the report block, replace `Tests:       qa:smoke passed` with
  `Tests:       qa:smoke:quiet passed`, and replace `Codex:       passed after N rounds | skipped: trivial` with
  `Codex:       passed after N rounds | skipped: trivial | light path`.
- `.claude/skills/start-work/SKILL.md`: replace `with the skip rule and Codex round limits` with
  `with the skip rule, the light path and the Codex round limits`.
- `.claude/skills/start-work/SKILL.md`: add this at the end of "### 2. Review the Task":

> Then write a **Done when** list of 3 to 6 checks and show it to Josh before writing code. Each check names something you can
> run or look at, with the expected result. Cover every acceptance criterion on the card. For a bug, the first check is a test
> that fails today. Say which review path applies (full or light) and why, in one line. Do not wait for an answer unless a check
> depends on a choice only Josh can make. The work is finished when every check passes, not before.

### 1.4 The `/verify` skill

Create `.claude/skills/verify/SKILL.md` with exactly this content:

````markdown
---
name: verify
description: Look at a changed page in a real browser before calling it done. Use after any change to src/ or the admin page, when the light path in CLAUDE.md asks for it, or when Josh asks whether something looks right. Checks only what changed, at desktop and phone width.
---

# Verify a page

Find the visible bugs before Josh does. Check only what changed: this is not a tour of the site.

## Which database you will see
- Public site on localhost: **TEST**. If TEST is paused, the page loads without data.
- Admin on localhost: **PROD**, unless the address ends in `?env=test`. Always add it, and confirm the red TEST badge is
  showing before clicking anything. Never save, merge, publish or delete while the badge is missing.

If TEST does not answer, check what you can without data, then say plainly in the report what could not be checked. Do not
point the page at PROD to get around it.

## Steps
1. Start the site in the background: `BROWSER=none npm run dev` (Bash; it keeps
   your own browser from opening). Read the address from its output (normally
   http://localhost:3000).
2. Open the changed page with the Playwright browser tools. For admin, ask Josh to type the password in that window.
3. At 1280 px wide, then 360 px wide: use the changed part the way a reader would, and take one screenshot at each width.
4. Try to break it once: an empty result, a very long title, the back button, or a double click. Pick what fits the change.
5. Read the browser console for errors.
6. Fix what you find and repeat only the check that failed. Two rounds at most, then report what is left.
7. Stop the dev server you started.

## Report
Three lines: what you checked, what you fixed, and what you could not check. Give Josh the screenshots as file:/// links.
````

Then run it once on the homepage.

### 1.5 Finish

Docs, skills and one read-only script: run `npm run lint` and `/code-review medium`; Codex is not needed. Commit, including the
`docs/features/code-health/` folder:

```
Workflow: light review path, quiet smoke tests, done checks and /verify
```

**Effort setting (Josh decides, do not change it):** the default stays on high. Try `/effort medium` on two or three light-path
cards and compare `/usage`. If quality holds, make medium the default and use high for the full path.

---

## Session 2: dead code (new card B)

**Done when:**
- [ ] The files in `delete-list.txt` are gone and all checks pass
- [ ] `git ls-files node_modules` prints nothing, and the site still builds
- [ ] No live code or current guide points to a deleted file

**Rehearsed December 22, 2026** in a throwaway copy of commit `06d22e6`: 112 files, 22,224 lines. Lint, UI tests, build and all
37 smoke suites passed. How the list was made: start from everything live (package.json, workflows, Netlify, Supabase, `src/`,
the admin page, agent prompts, skills, guides), follow each file name mentioned, and list what is never reached.

### 2.1 Check that nothing changed since the list was made

Run in Git Bash:

```bash
LIST=docs/features/code-health/delete-list.txt
echo "missing:"; while read -r f; do [ -e "$f" ] || echo "$f"; done < "$LIST"
echo "changed since:"; git diff --name-only 06d22e6 HEAD | grep -xFf "$LIST"
echo "used by live code:"
skip=(); while read -r f; do skip+=(":!$f"); done < "$LIST"
while read -r f; do
  hits=$(git grep -lF "$(basename "$f")" -- .github package.json netlify netlify.toml supabase src scripts public index.html .claude \
    "${skip[@]}" | tr '\n' ' ')
  [ -n "$hits" ] && echo "$f <- $hits"
done < "$LIST"
```

Expect nothing under "missing" and "changed since". Under "used by live code", expect only these, which were checked:

| Mention | Why it is safe |
|---|---|
| `backfill-eo-signing-dates.js` | Same name, different file. The workflow uses `scripts/maintenance/`, which stays |
| `backfill-executive-spicy-v2.js`, `backfill-political-spicy.js` in `data-health-monitor.js` | A suggested command with a path that already does not exist |
| `backfill-article-entities-inline.js` in `extract-article-entities-inline.js` | A comment |
| `apply-057-migration.js`, `backfill-dissent-authors.js` in `.claude/test-only-paths.md` | A list entry, removed in 2.3 |
| `oyez-client.js`, `syllabus-extractor.js` in `scout-crosscheck-fixtures.mjs` | See 2.2 |

Anything else: take that file off the list, keep it, and mention it in the report.

### 2.2 Delete

1. `tr '\n' '\0' < docs/features/code-health/delete-list.txt | xargs -0 git rm -q --`
2. `git rm -q scripts/tests/scout-crosscheck-fixtures.mjs`. It imports two of the deleted files, tests the abandoned Scout tool,
   and no command runs it. This was not part of the rehearsal.
3. `npx eslint scripts netlify src --prune-suppressions` (removes entries for deleted files; expect only removed lines in
   `git diff eslint-suppressions.json`).

**Kept on purpose, do not delete:** all other files in `scripts/tests/` and `scripts/evals/`, `render-og-card.mjs`,
`generate-og-default.js`, `2026-12-21-tag-unclustered-backlog.mjs`, `preflight-test-env.js`, the shadow-policy and
labelling tools, `analytics-gate.js`, `supabase-browser-config.js`, the `flags-*.json` files and `tone-system.json`.

### 2.3 Fix what pointed to them

- `.claude/test-only-paths.md`: remove the entries for `apply-057-migration.js` and `backfill-dissent-authors.js`.
- `scripts/data-health-monitor.js` (near lines 112 and 123): remove the two suggested commands. If removing them would change
  what the script does, leave them and report it.
- `docs/guides/feature-flags.md`: remove the `<script src="shared/feature-flags.js">` example and the
  `feature-flags.js` rows. Flags are read by `src/hooks/useFeatureFlag.ts`; say that instead.
- `docs/guides/ui-patterns.md` line 18: remove `themes.css`. Colors live in `src/tokens/themes.ts`.
- `CLAUDE.md` and `docs/guides/`, `docs/reference/`: `git grep -nF "scripts/archive"` and remove current instructions that send
  a reader there. Leave `docs/archive/`, `docs/handoffs/`, old plans and migrations alone: they are history.

### 2.4 Stop tracking node_modules

126 third-party files are in git although `node_modules/` is ignored. They cause false "deleted" files and block worktree cleanup.

1. `git rm -r -q --cached node_modules` (`--cached` keeps the files on disk).
2. `git ls-files node_modules | wc -l` (expect 0), and `ls node_modules | wc -l` (expect more than 600).
3. In `.gitignore`, keep `node_modules/` and remove the now redundant `node_modules/.package-lock.json` line.

Later, switching to a branch that still tracks them and back can remove those files from disk. The fix is `npm ci`.

### 2.5 Check, review, ship

1. Run side by side: `npm run lint`, `npm run qa:smoke:quiet`, and `npm run test:ui && npm run build`. Expect all to pass.
2. `/code-review medium`, then Codex, at most 2 rounds. Ask Codex one question: "Is any deleted file still loaded, run or
   imported by something that stays, including the workflows and the agent prompts?" `/simplify` is not needed for deletions.
3. Two commits, so that either can be undone alone: `Remove 112 unused scripts and styles` and `Stop tracking node_modules`.
4. **`main` needs this too**, because the cloud agents read `main`. On the deploy branch, run 2.1 again: `main` has different
   files, and a cherry-pick will conflict where a file is missing. Delete what exists there and passes the check.
   `scripts/compare-jira-ado.cjs` and `scripts/scrapers/ap-news-scraper.js` exist only on `main`: report them, do not delete them.
5. Update `memory-project`, `git-and-deploy`: the "Part of node_modules is tracked" notes are obsolete once `main` has this.

---

## Session 3: split the admin page (ADO-640)

Read the card first: its acceptance criteria are the "Done when" list. This section adds the how. **Move only: no renames, no
cleanup, no fixes.** Cleanup is session 4.

**Before starting, all must be true. Otherwise stop:**
- No open PR changes `public/admin.html`:
  `gh pr list --json number,files --jq '.[] | select(any(.files[]; .path=="public/admin.html")) | .number'` prints nothing.
  On December 22, 2026 it printed 222 and 218.
- The Social tab (ADO-572) is on `main`, or Josh said how to carry it.

### 3.1 Target layout

```
admin.html                    page shell, moved from public/ to the repo root
src/admin/main.jsx            the createRoot call
src/admin/admin.css           everything between <style> and </style>
src/admin/AdminDashboard.jsx  AdminDashboard, plus Home parts used only there
src/admin/shared/             environment.js, toast.jsx, storyOptions.js, contentOptions.js, combine.js, CombineStoriesModal.jsx
src/admin/tabs/               StoriesTab, JudgeTab, PardonsTab, ScotusTab, ExecutiveOrdersTab, SocialTab, SkipsTab, FeedsTab, FrontsTab
```

An `Edit...Modal` goes in the same file as its tab. Everything from `FRONT_TIER_LABELS` to `FrontsPins` goes with `FrontsTab`
(split into `FrontEditor.jsx` and so on if it passes 500 lines). `COMBINE_MAX_STORIES` through `judgeRowWork` goes in
`combine.js`. Use `.jsx`, not `.tsx`: typing 9,000 lines is not part of this card.

### 3.2 Steps

1. Save the original for the comparison: `cp public/admin.html <scratchpad>/old-admin.html`.
2. Move the code with a script that cuts by line range. Do not retype it: retyping is slow, and it is where mistakes come in.
   Find the ranges with `grep -nE '^        (async )?(function|const) [A-Za-z_]+' public/admin.html`.
3. Add imports and exports. Replace the line `const { useState, ... } = React;` with
   `import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';` in each file that needs it.
4. Create one shared copy of module-level state. `mergeWriteQueue`, `judgeRowWork` and `ToastContext` must be exported from one
   file and imported elsewhere. Two copies would let two merges run at once.
5. `window.supabase.createClient(` becomes `createClient(` with `import { createClient } from '@supabase/supabase-js';`.
6. `ReactDOM.render(<App/>, root)` no longer exists in React 19. Use `createRoot(document.getElementById('root')).render(...)`.
   **This is the one real behavior risk:** the page moves from React 18.3 in legacy mode to React 19, which groups state updates.
   Do not add `StrictMode`: it runs effects twice.
7. `admin.html`: remove the four CDN scripts and the inline style and script. Keep
   `<script src="/supabase-browser-config.js"></script>` first, then `<script type="module" src="/src/admin/main.jsx"></script>`.
8. `vite.config.ts`, inside `build`: add
   `rollupOptions: { input: { main: resolve(__dirname, 'index.html'), admin: resolve(__dirname, 'admin.html') } },`.
9. `eslint.config.js`: add a block for `src/**/*.jsx` with the same `keepItSmall`, browser globals and hooks rules as the
   `.tsx` block, using `js.configs.recommended`. New errors in moved code go in the suppressions file **once**, with
   `npx eslint src/admin --suppress-all`: moving code must not fix it.
10. Tests that read the page as text: `admin-bulk-combine`, `admin-eo-unit`, `admin-fronts-updates-pins`,
    `admin-judge-bulk-merge`, `admin-scotus-reason` and `discord-alerts` in `scripts/tests/`. Point them to the new files. Keep
    the marker comments. Do not weaken or remove an assertion.
11. Update the other mentions: `git grep -n 'public/admin.html'`, including `lint-prod-refs.yml`, `scripts/simple-server.js`,
    `CLAUDE.md` ("a standalone page with no build step") and `docs/ARCHITECTURE.md`. Then delete `public/admin.html`.

### 3.3 Prove that it is only a move

```bash
node docs/features/code-health/check-admin-move.mjs <scratchpad>/old-admin.html $(git ls-files -co --exclude-standard src/admin)
```

It lists every line that was lost or added, ignoring order and indentation. Tested on the real page: a clean split shows 0 and 0,
and one changed number shows up. **Expect only** the hooks line, `createClient`, the `render` call, and lines from steps 3 to 7.
Explain each remaining line in the report. It does not check order, so step 3.4 still matters.

Also check that the public site did not grow: compare the size of the main JS file in `dist/assets/` before and after. Expect the
same size within 1 KB. If it grew, admin code leaked into it: stop.

### 3.4 Click through, then ship

1. Full path from `CLAUDE.md`, "For TEST". Codex runs until clean. Give it the output of 3.3.
2. **If TEST answers** (`curl -s -o /dev/null -w '%{http_code}' https://wnrjrywpcadwutfykflu.supabase.co/rest/v1/` prints 401 or
   200): after the push, open the TEST site's `/admin.html`. Josh types the password. On all 9 tabs: load, filter, next page, open
   one edit window, save one harmless change, undo it. On Judge and Stories: preview a merge, then cancel. Check at 360 px too.

   **If TEST is paused (it prints 000):** compare the old and new page on localhost, which reads PROD. **No write may reach PROD.**
   1. Before splitting, list every request the page makes (`grep -nE 'functions.invoke|fetch\(|\.(insert|update|upsert|delete|rpc)\(' `
      on the old page) and mark each as read or write, by reading the function it calls. Reads can be POST too, so the method
      does not tell you. If unsure, it is a write. Show Josh the list and wait for the OK.
   2. In Playwright, before opening the page, add a `page.route` for `**/*.supabase.co/**` that lets only the listed reads through.
      Everything else is recorded (address and body) and answered with a fake success, never sent.
   3. Prove the block first, without a real save: from the page, send a POST to a function name that does not exist on the
      PROD host, and confirm that it was recorded and got the fake success (a 404 means that it reached PROD: stop). Then, on
      the old page, save one change, confirm that it was recorded, reload, and confirm that the old value is still there.
   4. Do the same clicks on the old page and the new page: all 9 tabs, filter, next page, edit and save, merge preview and
      confirm, bulk actions. Josh types the password in that window.
   5. The recorded writes must match exactly, and so must what is on screen. Any difference is a bug in the split.
   6. What this cannot prove: how the page reacts to a real reply after a save. So after the PROD deploy, Josh saves one harmless
      change on each tab that saves, and undoes it. Say this in the report.
3. Confirm that `/admin.html` opens the admin page and not the homepage. The site sends unknown addresses to the homepage, so a
   missing file looks like a working page.
4. PROD after Josh's OK. Undo: revert the merge commit. There are no database changes.

---

## Session 4: clean up the tabs (ADO-641)

One tab per session, in the card's order. The repeats in the old page (about 990 lines) are mostly between the edit windows and
between the list tabs of Stories, Pardons, SCOTUS and EO, so the first session makes the shared pieces and later ones use them.

1. **First session:** make at most four shared pieces in `src/admin/shared/`: the edit window's load, save and "changed by someone
   else" handling; the list with its paging; the form field row; and the filter bar. Use them in Stories and one other tab. A piece
   that needs more than about 6 options is the wrong piece: leave that repeat alone.
2. **Each later session:** use the shared pieces in that tab, then run `/simplify` on that file.
3. Behavior stays identical. Buttons, wording, order and requests do not change.
4. Full path, Codex at most 2 rounds, and click through that tab as in 3.4.
5. Report the line count before and after. If a tab does not get shorter or clearly easier to read, undo it and say so.

**Then stop it growing back (last session of this card).** Add a check to `ci.yml`:

1. `npm install -D jscpd@4`, and add this script to `package.json`:
   `"lint:copies": "jscpd src scripts supabase/functions netlify --min-lines 6 --min-tokens 50 --max-lines 20000 --max-size 2mb --gitignore --ignore \"**/node_modules/**,**/archive/**,**/tests/**,**/__tests__/**,**/*.json,**/*.md,**/*.sql\" --reporters console --threshold N"`
2. Measure first, then set N to the measured percentage plus 0.3. For reference, it was 2.54% on December 22, 2026, with
   `public` included.
3. Add `{ name: Copy-paste check, run: npm run lint:copies }` to the matrix. Copy a 40-line block to prove that it fails, then
   remove it.

File size needs no new rule: ESLint already warns above 500 lines, and it covers the admin page once that is in `src/`. Josh's rule
is to block only real problems and warn about the rest.

---

## Session 5: repeated admin function code (new card E)

These functions are live and sign-in protected, so this is the riskiest session for the smallest gain (about 500 lines). Do it last.

**Done when:** every changed function gives the same status codes and bodies as before, on TEST and then PROD.

1. Before changing anything, look for functions nobody calls. These have no caller in the site, scripts, workflows or prompts:
   `qa-batch`, `qa-history`, `qa-override`, `qa-run`, `queue-stats`, `rss-enqueue`, `articles-manual`. Check the PROD call logs for
   the last 30 days. **List them for Josh and delete nothing without an OK.** Deleting an unused one beats cleaning it up.
2. Add `supabase/functions/_shared/http.ts` with `jsonResponse(body, status = 200)` and
   `rejectAdminPost(req): Response | null`, which handles OPTIONS, the password (401) and non-POST (405), in that order.
3. Move the row-by-row cursor filter shared by `admin-pardons` and `admin-scotus` into `_shared/pagination.ts`, and the "keep only
   allowed fields" loop shared by `admin-update-pardon` and `admin-update-scotus` into `_shared/http.ts`.
4. **Error texts differ** ("POST only", "Method not allowed"). Search `src/admin` for each text before changing it. If something
   reads it, keep it as a parameter.
5. Convert two functions, deploy them to TEST, and compare four requests before and after: no password, wrong password, GET, and a
   valid read. Then do the rest in groups of three.
6. Full path, Codex until clean. PROD deploys wait for Josh, one group at a time. Undo: deploy the previous commit's version.

---

## Left out on purpose

| Idea | Why not |
|---|---|
| `/simplify` on the whole repo | Costs many tokens and changes working code. Copy-paste is only about 2.5% |
| Untangling `hybrid-clustering.js` | Josh's standing rule, and a mistake would quietly change how stories are grouped |
| Extending the PROD guard to the claude.ai Supabase connector | That connector only sees WhiskeyPal, so it cannot reach this project |
| Asking before every `gh pr merge` | Josh authorizes some merges in advance, and extra prompts get in the way |
| Requiring green CI to merge to `main` | Worth doing, but only after ADO-612 puts the CI file on `main`. Until then it would block every PR. Add it to that card |
| A second card in the cloud, "first draft" review rounds | More tokens. Use them for single jobs that are worth it |

## Orchestrator prompt

Run on Opus. Change the session numbers for each run: `1 and 2` first, then `3` on its own.

> You are the orchestrator and reviewer for docs/features/code-health/plan.md. Run sessions 1 and 2, in order. Read the plan first
> and do not write a new one. I approve using agents, and creating the plan's new cards for these sessions with /ado.
>
> For each session:
> 1. Check its prerequisites yourself. If one is not met, stop and tell me.
> 2. Start one agent on Sonnet (model: sonnet) to do the edits. Never run two at once: they share this folder. Tell it to read
>    "Rules for whoever executes this" and its own session, and to return under 300 words: files changed, each check with its real
>    result, and anything it was unsure about. It must not commit, push, deploy, change ADO or start other agents.
> 3. Review the result yourself. Do not trust the report: read the diff (for deletions, the file list), compare it with the session's
>    "Done when" list, and run the final checks again.
> 4. Do the reviews the session asks for (/code-review, Codex) in this main session. Group findings by cause, then send the fixes
>    to the same agent with SendMessage. After two failed attempts at the same problem, fix it yourself.
> 5. When every "Done when" item is proven, commit, push to test and update the card. Then start the next session.
>
> Stop for me before anything that touches PROD or main, before deleting anything not on the delete list, and wherever the plan says
> to ask. Keep my updates to one or two lines.
>
> At the end, tell me: what shipped, each "Done when" item with its proof, what the reviews found (N real and fixed, M not real), what
> you could not check, and what needs my OK. Then run /end-work.
