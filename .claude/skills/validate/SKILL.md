---
name: validate
description: Pre-commit validation gatekeeper. Use when the user is ready to commit, push, or open a PR, or asks to validate/verify changes ("ready to commit", "let's push this", "is this good?"). Checks that steps 1 to 4 of CLAUDE.md "For TEST" (tests, /simplify, /code-review, local Codex) are done, runs the pattern, security and cost checklist, and reports whether the change is ready to commit.
---

# Pre-commit validation

The gate before a commit. Run it in the main session.

**Do NOT trigger when:** the user explicitly wants a quick commit ("just commit it"), is only discussing validation, or is
still coding.

## 1. Run the standard steps
Do steps 1 to 4 of `CLAUDE.md`, "For TEST", with the skip rule, the light path and the Codex round limits written there.
Skip any step already done on this same code. Nothing shared is touched here: the push, TEST migrations, TEST deploys,
the acceptance check and the card's move to Testing are steps 5 and 6, after this gate.

## 2. Go through the checklist
**Code**
- [ ] No `console.log` in committed code (scripts use `process.stdout.write`) and no commented-out blocks
- [ ] Async calls handle their errors, and error messages say what failed
- [ ] Skipped work writes a `pipeline_skips` row

**Patterns** (`docs/code-patterns.md`)
- [ ] Cursor-based pagination, `timestamptz`, CORS headers in edge functions

**Database** (if the schema changed)
- [ ] `IF NOT EXISTS` and explicit `ON DELETE`; SQL is parameterized
- [ ] Table and function access checked: private unless the public site reads it
- [ ] Indexes exist for new query patterns
- [ ] Migration tested locally with PGlite

**Security**
- [ ] No secrets or keys in code; user input is validated

**Cost** (if AI calls, scheduled jobs or bulk reads changed)
- [ ] $ impact stated, and today's `spent_usd` in `budgets` is under $5

## 3. Stop and ask Josh if
- you don't know which ADO card this belongs to,
- the change now needs something the card did not mention: a migration, an edge function deploy, a new paid AI call or
  scheduled job, a new dependency, or deleting data,
- a review finding can't be resolved, or
- it is unclear whether this should go to PROD.

## Report

```
PRE-COMMIT VALIDATION (ADO-XXX)

Tests:       qa:smoke:quiet passed (list any failure and its cause)
Code review: /code-review medium, N real (fixed), M not real | skipped: trivial
Codex:       passed after N rounds | skipped: trivial | light path
Checklist:   OK | list the misses
Cost:        $X | none

READY TO COMMIT: YES / NO (reason)
```
