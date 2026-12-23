---
name: start-work
description: Kick off a development session on a task or ADO ticket. Use at session start when the user provides a task prompt — reads memory tiers, reviews the task for gaps, sets up a todo list that follows CLAUDE.md "For TEST", and moves the ADO ticket to Active.
---

# Start Work

Kickstart development on a task with built-in review and workflow setup.

## Usage

```
/start-work <paste your task prompt here>
```

## What This Does

When invoked, follow these steps in order:

### 1. Read Memories (tiered — do NOT bulk-read everything)
Read only the always-loaded tiers:
- `memory-global` — user profile, preferences, cross-project context
- `memory-project` (HOT) — active work, conventions, pointers, reusable gotchas

Do NOT `read_graph` the `memory-deep` (archive) server. Only `search_nodes` / `open_nodes`
against it on demand, when the task touches old/closed work.

Rules for what lives where: `docs/memory-policy.md`.
Use this context to understand the current state before reviewing the task.

### 2. Review the Task
The task:

```
$ARGUMENTS
```

Before starting, make sure the task is clear, fits one session, and matches the project's patterns
(`docs/code-patterns.md`). Read the files and components it names. If something is unclear and the answer would change
what gets built, ask Josh with AskUserQuestion and wait for the answer. Otherwise state the assumption and continue.

Then write a **Done when** list of 3 to 6 checks and show it to Josh before writing code. Each check names something you can
run or look at, with the expected result. Cover every acceptance criterion on the card. For a bug, the first check is a test
that fails today. Say which review path applies (full or light) and why, in one line. Do not wait for an answer unless a check
depends on a choice only Josh can make. The work is finished when every check passes, not before.

### 3. Set Up the Todo List
- One todo per implementation task from the prompt
- One todo for each of steps 1 to 6 of `CLAUDE.md`, "For TEST", in that order, with the skip rule, the light path and
  the Codex round limits written there. The card leaves Active only at step 6, after every acceptance criterion is
  checked as MET against the actual code or output. An unmet one is fixed or written on the card, and the card stays
  where it is.
- A last todo for `/end-work`, which runs whichever of those steps are still open, then saves memory and the handoff

### 4. Update ADO
Use the `ado` skill to move the relevant ticket to Active state.

### 5. Begin Development
Start executing the todolist items sequentially.

---

## Example

```
/start-work ADO-310: Add retry logic to RSS fetcher. See docs/features/rss-enrichment/retry-plan.md for the approach. Should handle 429 and 503 errors with exponential backoff.
```

This will review the task, check the plan file, create todos, update ADO-310 to Active, and begin implementation.
