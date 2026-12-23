# CLAUDE.md

Guidance for Claude Code in this repository. Keep this file under 200 lines: detail belongs in `.claude/rules/`
(loads when you open a matching file) or `docs/`.

## The project

**TrumpyTracker** is an AI-powered political accountability tracker: news feeds become clustered Stories with AI
summaries, next to Executive Orders, SCOTUS cases and Pardons.

- **Owner:** Josh, a product manager, not a developer. Lead with business impact, give one recommendation, state the cost.
- **Budget:** $100/month hard limit across all services. State the $ impact of every new feature or AI call.
- **Status lives in ADO.** Plans in `docs/features/<feature>/` hold implementation detail only, never status.
- **Stack:** Node.js (ESM), Supabase (Postgres + Edge Functions), Vite + React + TypeScript frontend on Netlify, GitHub
  Actions for jobs. The admin page is `admin.html` + `src/admin/`, one file per tab, in the same Vite build.
- **AI:** Claude cloud agents write all editorial copy (Stories, SCOTUS, EO, Pardons) and judge clustering. OpenAI does
  article tags (GPT-4o-mini) and embeddings only. Why: `docs/decisions/0001-claude-agents-over-gpt-pipelines.md`.
- **No Python in this repo.** Use Node or SQL.

## Start of a session

1. Read `memory-global` and `memory-project` (HOT). Search `memory-deep` only when the task touches old work; never load
   it whole. Rules: `docs/memory-policy.md`. Built-in auto-memory is off.
2. `git branch --show-current` must say `test`.
3. If memory or ADO points to an existing plan, execute it. Do not write a new one.
4. Before implementing, check `docs/code-patterns.md` and `docs/common-issues.md` for the area you are touching.

**Plan or just do it?** Write a plan in `docs/features/<feature>/` for a new feature, an architecture change or 3+ files
across phases. A bug with a known cause or a 1-2 file change needs no plan. One story = one session.

## Branches and environments

| | TEST | PROD |
|---|---|---|
| Branch | `test` | `main` (protected, PR only) |
| Site | Netlify branch deploy | trumpytracker.com |
| Supabase ref | `wnrjrywpcadwutfykflu` | `osjbulmltfpcoldydexg` |

- Always work on `test`. **Never `git push origin main`.**
- Never merge `test` into `main`. Cherry-pick tested commits onto a deploy branch cut from `main`.
- `.env` points at TEST. Check which database you are on before any data operation.
- PROD database writes, PROD migrations, PROD function deploys and merges to `main` wait for Josh's OK.

### For TEST (normal work)

The order and the round limits are defined here only; skills and guides point to this section. Nothing shared is touched
until step 5, because TEST's site, database and functions are shared.

1. Change the code and run only the tests for what you changed. Try 2-3 edge cases. Run the full set once, after the
   last review fix and before step 5: `npm run qa:smoke:quiet` and `npm run lint`, plus `npm run test:ui` and
   `npm run build` if `src/` changed. Repeat it only if code changed after it. `npm run qa:smoke:db` writes test rows to the
   shared TEST database, so run it after step 5, and only when the change alters what it calls. It fails while TEST is
   paused.
2. Run `/simplify` (Josh wants human-readable code), then re-run the tests for what you changed.
3. Run `/code-review medium` or higher. Fix the real findings and tell Josh the level you ran.
4. Run local Codex yourself: write a brief that opens with "run git status first and stop if you cannot see the working
   tree", then `npm run codex:review -- <brief.md>`. Fix findings, re-run (see the round limits below), report to Josh.
5. Commit and push to `test`, then apply TEST migrations and deploy TEST edge functions.
6. Check every acceptance criterion, then move the card to Testing. `/end-work` runs whichever of steps 1 to 6 are still
   open, then saves memory and writes the handoff.

**Skip steps 2 to 4** only for typo fixes, single-line changes, config tweaks and docs-only changes.

**Light path: what breaks if it is wrong?** When a change only affects how a page looks or reads (layout, styling, wording),
replace steps 2 to 4 with one `/code-review medium` and `/verify`. Anything that fetches, saves, sorts, filters, counts or
dates data takes the full path. So do sign-in, database, pipeline, edge function, agent prompt and workflow changes, and
bugs whose cause was not obvious. If unsure, take the full path.

**Codex round limits:**
- **Default, and always for PROD data, migrations, edge functions and the pipeline:** run until clean.
- **Read-only tooling and reader-facing pages:** at most 2 rounds, as long as every major finding (P1, or a P2 that can
  realistically happen) is fixed. Log the leftover edge cases on the card; the review then counts as passed.

**Pattern over patches:** before fixing review findings, group them by root cause. When two or more share a cause, fix
the cause once. If a second round finds issues in the same area, redesign that part. Report as "N fixed by one pattern
change, M one-off".

All review is local. Nothing reviews PRs on GitHub: never post `@codex review`. Full guide: `docs/guides/pr-workflow.md`.

### For PROD (deployments)

1. Go through `docs/guides/prod-deployment-checklist.md` and `docs/guides/security-checklist.md`.
2. Check `.claude/test-only-paths.md` and leave those files out. Add new one-time scripts and debug tools to it.
3. Cut a deploy branch from `main`, cherry-pick the reviewed commits, open a PR with `gh pr create`.
4. Merge with `gh pr merge --squash` after Josh's OK. It deploys to trumpytracker.com.
5. Run `npm run verify:prod` for cards whose criteria can only be proven on PROD.

New reader-facing features ship with their flag OFF in `public/shared/flags-prod.json`, are checked with
`?ff_<name>=true`, then switched on. Guide: `docs/guides/feature-flags.md`.

## Agents and tools

- **Work inline by default.** Use agents only for autonomous multi-lane sessions, advisor passes (our own critique
  agents) and truly parallel independent work. Tests, reviews and ADO work stay in the main session.
- Check the available MCP tools before saying "I can't".
- **ADO:** use the `/ado` skill (REST + jq). Never call the ADO MCP tools for a single item: they return 20-30K tokens.
  States and types: `docs/guides/ado-workflow.md`. When something needs an ADO update, do it, don't just say it.
- **ADO MCP says "PAT expired" on a new PAT:** read `docs/guides/mcp-pat-troubleshooting.md` first. The token lives in
  `~/.claude.json`, not in a settings file.
- **TEST data:** `mcp__supabase-test__postgrestRequest`. It can write rows but cannot run DDL.

## Always

- **Do what was asked.** If you notice other work worth doing, list it at the end and leave it alone.
- **Never skip work silently.** Every `continue` or early `return` that skips work first writes a `pipeline_skips` row
  with `recordSkip()` from `scripts/lib/skip-reasons.js` (ADO-466).
- **Pagination** is cursor-based (`lt('id', cursor)` + `order` + `limit`), never OFFSET or `range()`.
- **Timestamps** are UTC `timestamptz`.
- **Migrations** use `IF NOT EXISTS` and state `ON DELETE` behavior. **SQL** is parameterized.
- **Edge functions** return CORS headers. **Async code** handles its errors.
- **No `console.log`** in committed code; scripts use `process.stdout.write`.
- **Comments** say why, not what. No planning notes, no commented-out code. Ticket numbers go in commits, and in a comment
  only when the reader needs the history.
- **Small files and functions.** Split a big file when you are changing it anyway, never as a project of its own.
- Read existing files before creating new ones, and prefer editing.
- Never ignore a red CI badge. "Lint PROD References" fails when a script hardcodes the PROD ref: remove it, or add a
  legitimate file to the allowlist in `.github/workflows/lint-prod-refs.yml`.

## Data transfer and AI spend

- Supabase is on Pro: **250 GB a month** of data transfer is included, then $0.09/GB. PROD is still a small server, so
  keep reads tight: name the columns (never `select=*`), always set a `limit` (10 when exploring), and never fetch
  `embedding` or `content` unless the task needs them.
- Before a bulk or re-cluster script, state how much data it moves. 1,800 articles with embeddings is about 5-7 GB.
- Before any OpenAI call, check today's `spent_usd` in the `budgets` table. Over $5.00, stop.
  Details: `docs/guides/budget-enforcement.md`.

## Commands

```bash
npm run qa:smoke                                    # smoke suite, no database; other qa:* scripts are in package.json
npm run qa:smoke:quiet                              # same suites side by side (25 s), prints only failures
npm run lint                                        # ESLint + type check; CI runs both and qa:smoke
npm run codex:review -- <brief.md>                  # local Codex review
gh workflow run "RSS Tracker - TEST" --ref test     # run the TEST news job (PROD runs every 2 hours)
```

### Database Migrations

Files in `migrations/` are applied by hand: TEST first, then PROD after Josh's go. A bare `supabase` on this PC is an old
v2 without `db query`, so call the v3 binary by path (the Supabase SQL Editor also works):

```bash
SB="$LOCALAPPDATA/npm-cache/_npx/b96a6bd565c470ce/node_modules/@supabase/cli-windows-x64/bin/supabase.exe"
"$SB" db query --remote=<ref> --yes -f migrations/<NNN>_<name>.sql   # writes (hosted targets need --yes)
"$SB" db query --remote=<ref> --read-only "SELECT ..."               # read-only checks
"$SB" functions deploy <function-name> --remote=<ref> --yes          # edge functions (names = supabase/functions/)
```

Check that the last result matches the file's EXPECT line.

## Where things are

| Need | Go to |
|---|---|
| System map, who enriches what, secrets, kill switches | `docs/ARCHITECTURE.md` |
| Tables, enums, lifecycle, RSS feed SQL | `docs/database/database-schema.md` |
| Running and debugging the news pipeline | `docs/guides/features/rss-pipeline-operations.md`, `docs/common-issues.md` |
| Cloud agents, and what to do when one is denied | `docs/reference/cloud-agent-runbook.md`, `docs/reference/cloud-classifier-playbook.md` |
| Discord alerts | `docs/reference/discord-alerts.md` |
| Voice and tone | `docs/PRODUCT_VISION.md`, `public/shared/tone-system.json` |
| GitHub secret names | `docs/guides/prod-deployment-checklist.md` |
| Everything else | `docs/README.md` |

## End of a session

Run `/end-work`. It saves memory, reviews, tests, pushes, updates ADO and writes the handoff in `docs/handoffs/`
(`YYYY-MM-DD-ado-NNN-short-description.md`). If schema, architecture or a pattern changed, update its doc too.
