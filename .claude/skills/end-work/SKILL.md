---
name: end-work
description: Wrap up a development session. Use when the user says they're done, wants to wrap up/close out, or invokes /end-work — appends+curates memory per docs/memory-policy.md, updates living docs if system shape changed, runs two-pass code review and QA, verifies acceptance criteria, commits+pushes to test, and updates the ADO ticket.
---

# End Work

Wrap up a development session: save state to memory, review code, commit, push, and update ADO.

## Usage

```
/end-work
```

## What This Does

When invoked, follow these steps in order:

### 1. Update Memory (append + curate — per `docs/memory-policy.md`)

**SAFETY (memory files are gitignored — no version history):**
Appends need NO backup (appending can't lose data). Only before a DESTRUCTIVE op
(deleting/overwriting/trimming an existing observation, or demoting into DEEP) back up
ONLY the file you're about to mutate to `C:\Users\Josh\.claude-memory\_backups\<YYYY-MM-DD>\`
— not all three (curating HOT → back up `ttracker` only; demoting into DEEP → back up
`ttracker-archive` only). Never `delete_entities` by guessing names — read the graph first.

**The filter — store an observation ONLY if:**
> "Would the next session waste 5+ minutes without this, AND is it not already in ADO / git / code / a doc?"
> If it fails either test → don't store it; point to the doc instead.

Do BOTH every session:

**APPEND** (Global + Project HOT):
- New decisions made this session and **WHY** (highest value)
- New durable conventions or gotchas discovered
- Update the `active-work` anchor: what's live + next step (NOT status — that's ADO)
- Update `memory-global` only for new user preferences / cross-project learnings

**CURATE** (mandatory — this is what stops bloat):
- Delete/update observations this session made stale
- Cap each entity at ~6 observations (entityType `gotcha` collections exempt); if a feature
  log is growing, trim it to a pointer
- If WORK CLOSED this session: extract any reusable gotcha to HOT, then move the entity to
  `memory-deep` (archive). **Live production systems stay HOT even if the ticket is closed.**
- Never duplicate across Global / HOT / DEEP
- **Check the size:** `wc -c < ~/.claude-memory/ttracker/memory.jsonl` must be under 40,000, or the next session
  cannot load HOT at all. Over it: follow "HOT size limit" in `docs/memory-policy.md`

**Conventions:** entityType = category (`profile|convention|gotcha|pointer|feature`);
`[YYYY-MM-DD]` prefix on volatile observations; pointer/feature entities lead with a
META line (`tier | updated | ado | docs`).

**Hard limits:** max 3-5 new observations per session; one sentence each.

### 1a. Update living docs (ONLY if system shape changed)
If this session changed schema, a pipeline, an API/contract, or system structure:
- Update `docs/ARCHITECTURE.md` (and the Mermaid flow if data flow changed)
- Update the affected `docs/explanation/` or `docs/reference/` (or `docs/architecture/`, `docs/database/`) file
- If a real architecture DECISION was made, add an ADR to `docs/decisions/`
Skip entirely for bugfixes, UI tweaks, copy changes, or config edits.

### 2. Code Review (Two-Pass)
Run BOTH code reviews on all changes made this session:
1. `Task(feature-dev:code-reviewer)` — pattern compliance, bugs, security
2. `Agent(superpowers:code-reviewer)` — production readiness, architecture, requirements alignment
- Fix any Critical/Important findings before proceeding
- Skip BOTH only for: typo fixes, single-line changes, config tweaks

### 3. QA Tests
Run relevant test suite:
- `npm run qa:smoke` for general changes
- Specific test suite if applicable

### 4. AC Verification (if ADO ticket involved)
Before any state change:
- Fetch acceptance criteria via the `ado` skill
- Verify EVERY AC bullet as MET/NOT MET
- Do NOT advance with unmet AC

### 4b. Codex review, run by Claude (BEFORE the push)
- For any non-trivial code, migration or edge-function change: write a Codex brief (files, what to check, accepted gaps; it must open with "run git status first and stop if you cannot see the working tree") and run it yourself with `npm run codex:review -- <brief.md>` (Josh, November 28, 2026). Fix findings and re-run until clean, and tell Josh the result.
- Pushing to `test` deploys the TEST site, and TEST migrations / edge functions are shared, so none of that happens before Codex (CLAUDE.md "For TEST", November 7, 2026).
- Skip only for docs-only or trivial changes.

### 5. Commit and Push
- Stage relevant files
- Commit with clear message
- Push to test branch (only after 4b)
- Then apply any TEST migrations and deploy any changed TEST edge functions (also only after 4b)

### 6. Update ADO
- Move ticket to appropriate state (only after AC verification)
- Add comment if needed
- **Every finding this session noticed but did not fix gets its own ADO card now** (or a comment on
  an existing card that owns it), and the handoff names the card number. A finding that lives only
  in a handoff is lost: on July 1, 2026 a handoff noted "articles.content = NULL in PROD" and nobody
  acted until ADO-597 three months later. List the findings and proposed cards for Josh in the
  wrap-up message if he has not already approved creating them.

### 7. Confirm Completion
Summarize what was saved to memory and what the next session should pick up.
