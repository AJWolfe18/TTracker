---
name: start-work
description: Kick off a development session on a task or ADO ticket. Use at session start when the user provides a task prompt — reads memory tiers, reviews the task for gaps, sets up the full workflow TodoList (implementation → `/code-review` → QA → AC verification → ADO update → /end-work), and moves the ADO ticket to Active.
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
Read and analyze the provided prompt:

```
$ARGUMENTS
```

- Identify referenced files/components
- Check for clarity and completeness
- Flag any ambiguities or missing info

### 3. Expert Review
As a senior dev and QA reviewer:
- Verify alignment with project patterns (check `/docs/code-patterns.md`)
- Check for potential issues or anti-patterns
- Ensure scope is clear and achievable in one session

### 4. If Issues Found
- List concerns clearly
- Ask clarifying questions via AskUserQuestion
- Wait for resolution before proceeding

### 5. If No Issues - Set Up the Todo List
- One todo per implementation task from the prompt
- One todo for each of steps 1 to 6 of `CLAUDE.md`, "For TEST", in that order, with the skip rule and Codex round limits
  written there. The card leaves Active only at step 6, after every acceptance criterion is checked as MET against the
  actual code or output. An unmet one is fixed or written on the card, and the card stays where it is.
- A last todo for `/end-work`, which runs whichever of those steps are still open, then saves memory and the handoff

### 6. Update ADO
Use the `ado` skill to move the relevant ticket to Active state.

### 7. Begin Development
Start executing the todolist items sequentially.

---

## Example

```
/start-work ADO-310: Add retry logic to RSS fetcher. See docs/features/rss-enrichment/retry-plan.md for the approach. Should handle 429 and 503 errors with exponential backoff.
```

This will review the task, check the plan file, create todos, update ADO-310 to Active, and begin implementation.
