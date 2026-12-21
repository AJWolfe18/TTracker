# December 21, 2026, evening: merged stories keep their front (ADO-636), CI (ADO-612), wrong dates on the site

Worked on while Josh was out, after `2026-12-21-ado-664-retagging-and-digest-off.md`. Nothing was merged, applied or deployed.

## Open PRs to main
| PR | Card | Before merging |
|---|---|---|
| #218 | ADO-551 SCOTUS labels | Deploy `admin-update-scotus` to PROD |
| #219 | ADO-662, 663 | Nothing |
| #220 | ADO-602 digest off | Nothing |
| #221 | ADO-664 tagging | #219 first, then rebase |
| #222 | ADO-636 fronts | Apply migration 149 to PROD (EXPECT 0), deploy `admin-judge-merge`, then merge |
| #223 | none yet, dates | Nothing. Conflicts lightly with #218: rebase whichever is second |

They touch the same `package.json` lines, so expect a small rebase after each merge.

## What was done
- **ADO-636:** `merge_stories` moves the front, `unmerge_story` puts it back, a trigger ignores filing a merged-away story,
  and migration 149 cleans up 113 older ones. TEST needs the migration too once it is restored.
- **ADO-612:** CI on test (lint, types, UI tests, build, `qa:smoke`), ESLint with `eslint-suppressions.json`, Dependabot, Node
  22, security updates. `qa:smoke` needs no database any more; `qa:smoke:db` does. Not on main yet: do it after the PRs
  above, with a suppression list made on main.
- **Dates (#223):** the first CI run failed because GitHub runs on UTC, which showed a real bug: from noon on, today read as
  "yesterday". The review found a second one: SCOTUS decision days are stored as midnight UTC and showed a day early.

## Gotchas
- Court dates: display them with `courtDay()`. Never shorten the value the timeline pages on, or rows disappear.
- Test date code in more than one time zone: `TZ=UTC npx vitest run`.
- Never fix an ESLint error by adding it to `eslint-suppressions.json`. After fixing old ones, prune the list.
- Some PGlite tests skip in a worktree without its own `npm ci`. Look for SKIP before calling a run green.

## Next
1. Josh: the PRs above. Then prove each card on PROD and put ADO-612 on main.
2. Josh: does a story stay visible while it waits for new copy (ADO-665)?
3. ADO-660 closes when a scheduled Track Pardons run passes.
