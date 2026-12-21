---
name: end-work
description: Wrap up a development session. Use when the user says they're done, wants to wrap up/close out, or invokes /end-work — reviews and tests the change, runs local Codex, verifies acceptance criteria, commits and pushes to test, updates the ADO ticket, appends+curates memory per docs/memory-policy.md, and writes the handoff.
---

# End Work

Close out a session. Do the steps in order. If a step was already done this session on the same code, say so and move on
instead of repeating it.

## 1. Test and review
Do steps 1 to 4 of `CLAUDE.md`, "For TEST", with the skip rule and the Codex round limits written there. Then tell Josh the
review level, what was real and fixed, and the Codex result.

## 2. Update living docs (only if the system changed shape)
For a changed schema, pipeline, API or structure: update `docs/ARCHITECTURE.md` and the affected reference doc. A real
architecture decision gets an ADR in `docs/decisions/`. Skip for bug fixes, UI tweaks and copy.

## 3. Commit, push, deploy to TEST ("For TEST", step 5)
Stage files by name, never `git add -A`. PROD changes are not part of `/end-work`.

## 4. Check the acceptance criteria ("For TEST", step 6)
Fetch the card with the `ado` skill and mark every criterion MET or NOT MET against the actual code or output. Do not
advance a card with an unmet criterion: close the gap, or write it on the card and leave the state alone.

## 5. Update ADO
- Move the card to the right state and add a comment if there is something to know.
- A problem this session noticed but did not fix needs a card, or a comment on the card that already owns it. A finding
  that lives only in a handoff gets lost (ADO-597 sat three months that way). Search the open cards first, list the
  proposed cards for Josh, and create them once he agrees.

## 6. Update memory
Rules: `docs/memory-policy.md`. Store a note only if the next session would lose 5+ minutes without it and it is not
already in ADO, git, code or a doc.
- **Append** at most 3-5 one-sentence notes: decisions and why, new gotchas, new preferences (global).
- **Update** `active-work`: what is live and what comes next.
- **Curate**: fix or remove notes this session made stale, and move closed work to `memory-deep`. Live production systems
  stay in HOT.
- **Back up** the one file you are about to change to `~/.claude-memory/_backups/<YYYY-MM-DD>/` before deleting or
  overwriting anything. Appends need no backup.
- **Check the size:** `wc -c < ~/.claude-memory/ttracker/memory.jsonl` must be under 40,000, or the next session cannot
  load it.

## 7. Write the handoff
For every non-trivial session: `docs/handoffs/YYYY-MM-DD-ado-NNN-short-description.md`. What was done and why, what was
reviewed, gotchas, how to verify, what is next. Commit and push it.

## 8. Tell Josh
What shipped and where, what is waiting on Josh, proposed cards, and what the next session picks up.
