Session: ttracker-code-health

# Code health, session 3: the admin page split (ADO-640)

December 23, 2026. Follows `2026-12-22-ado-671-672-code-health.md`. ADO-672 is live on PROD and closed since then (PR #225).

## What was done
- `public/admin.html` (9,747 lines) is now `admin.html` + `src/admin/`, one file per tab, built by Vite with React 19. Move only.
- On `test` in afaaa78. **PR #228 takes it to `main`.** Check whether it is merged: `gh pr view 228`.
- The Social tab is hidden when the page works against PROD, because its table and function are not there (ADO-572). This keeps the
  admin code the same on both branches without a PROD database change.

## How it was checked
TEST is paused, so a scripted user did the same random clicks, edits, saves, merges and undos on the old and the new page, with every
database request faked. Screens and requests matched over about 2,500 steps. The one difference: both pages crash on a reply the
server cannot send, and React 19 logs it differently. A planted change was caught. Codex: no findings. `/code-review medium`:
nothing in the move, 3 older bugs, written on ADO-641.

## Not checked
A real save after signing in. After the merge: one harmless save and undo on each tab that saves. If a tab misbehaves, revert the
merge commit; there are no database changes.

## Gotchas
- The admin page now uses the installed `@supabase/supabase-js` (2.55.0), not the CDN copy (2.117.2).
- The public site's JavaScript is now 4 files instead of 1, 0.5 KB more in total, because React is shared with the admin page.
- `main` had no `.claude/rules/` and older `CLAUDE.md`, `AGENTS.md`, `docs/ARCHITECTURE.md`, `docs/CONTRIBUTING.md` and
  `docs/code-patterns.md`, so the wording changes in those files are on `test` only.

## Next
1. ADO-641 (session 4): clean up one tab per session. Start with the 3 bugs on the card.
2. Session 5 (repeated function code) needs the TEST project restored.
