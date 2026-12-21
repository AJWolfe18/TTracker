# December 21, 2026: prompt audit and Claude setup cleanup (created ADO-665)

## What was done and why
Audited the instructions Claude loads in this project (`CLAUDE.md`, `AGENTS.md`, rules, skills) for contradictions and
dated wording, then fixed what Josh approved. Instruction text only: no site, pipeline or database change.

| Commit | What |
|---|---|
| `cd86813` | Contradictions: `/end-work` step range, `/start-work` order, `scotus-fetch` requirements, `ado` organization and trigger, unused Review state, specific "ask Josh" triggers in `/validate` |
| `b8d986d` | Plain-wording cleanup. `/start-work` now asks Josh only when the answer changes what gets built |
| `c9e938d` | Bugs use Testing and Ready for Prod, like stories |
| `e94255a` | Codex flags every hardcoded PROD URL in tests (tests import `PROD_REF` from `lib/env-validation.js`) |

**Outside the repo**
- **ADO:** added Testing and Ready for Prod to the Bug type. WhiskeyPal shares the process, so its Bugs have them too.
  Resolved still exists but is not used.
- **Plugins, this project only:** Superpowers, legal, litigation-legal, law-student, lawdiver, finance and marketing are
  off (local scope). Bring one back with `claude plugin enable <name> --scope local`.
- **Plugins, everywhere:** uninstalled both `feature-dev` copies and 10 installs that were already disabled.
- **Old checkouts:** removed all 15 worktrees in `.claude/worktrees`. Five had uncommitted drafts; they were compared
  with `test` and were superseded by shipped versions. The local branches remain, some never pushed.

## Review
Docs-only, so `/simplify`, `/code-review` and Codex were skipped under the CLAUDE.md skip rule. Checked instead: the ADO
states with a dry-run update on a real Bug, and script claims against the code.

## Cards
- **ADO-665 (New):** retire the GPT copy workflows. The story Re-enrich button in admin calls `trigger-enrichment`, which
  starts `enrich-story.yml`, on PROD too. Change the button and function before deleting workflows. Open decision: does a
  story stay visible while it waits? Recommended: yes.
- **ADO-633:** Resolved to Testing. Live on PROD; Josh still has to look at the PROD Feeds tab.
- **ADO-660:** left in Resolved. Another session owns it and it needs a passing scheduled Track Pardons run.

## Gotchas
- Two old checkouts had `node_modules` linked to the main one. Unlink before removing a worktree. Part of `node_modules`
  is tracked, so restore it in the worktree afterwards or git refuses the removal.

## How to verify
- In a new session, the skill list has no Superpowers, law, finance or marketing skills, and `/ado` and `/start-work` load.
- An ADO Bug offers Testing and Ready for Prod.

## Next
1. Josh checks the PROD Feeds tab, then ADO-633 closes.
2. ADO-660 closes once its scheduled run passes and pardons 240 and 241 are public.
3. ADO-665 when Josh prioritizes it.
