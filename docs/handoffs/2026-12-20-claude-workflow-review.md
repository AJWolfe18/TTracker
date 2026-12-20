# 2026-12-20: Claude workflow review (research only, no code changes)

## What this session was

Josh asked for a review of how he works with Claude Code, measured against Anthropic's current features and best practices. The follow-up questions covered his day job too: infrastructure software delivery, status reports and PRDs.

The full write-up is the private Claude Doc **"Claude Code workflow review, December 2026"**: https://claude.ai/artifact/L6GiGCn24LkUcYtSMx9uZ8

No product, pipeline, schema or config files were changed. This handoff is the only file committed.

## Environment notes (cloud session)

- The checkout was `main` (6e3409b). The gap analysis uses `test` (397dd7e, November 29) line numbers, fetched separately.
- `main`'s `.claude/settings.json` denies `Agent` and `Task`, so subagents were blocked here. `test` removed that deny.
- There were no memory MCP tools in this cloud session: the memory server lives only on Josh's PC. The memory step of `/end-work` was skipped (see "Memory to add" below).
- The network blocked Reddit, Hacker News, Medium, dev.to, arXiv and other practitioner sites. Practitioner evidence is from search snippets. Anthropic docs and the official changelog were read in full.

## Recommendations (none applied yet; Josh to approve)

Change plan, ranked (details in the doc):

1. Lock `/end-work` and `/start-work` with `disable-model-invocation: true`. Delete the commit memory-reminder hook. Remove the "advisor passes" mention (the advisor turns off January 5, 2027).
2. Add a short deny/ask list to `.claude/settings.json`: ask before `git push` (ask rules prompt even in auto mode). Add a PreToolUse hook that asks before any command naming the PROD project ref (Bash rules can be bypassed by rewording, for example `git -C . push`).
3. Run `/doctor prompt-audit`, then cut CLAUDE.md from 531 lines to under 200 and fix the contradictions:
   - mandatory subagent validation vs "work inline by default"
   - egress 5 GB (free tier) vs Supabase Pro's 250 GB
   - two plugin reviewers vs `/code-review medium`
   - TodoWrite and Task tool names
   - AGENTS.md says "vanilla JS frontend"
4. Add a root `REVIEW.md` from the AGENTS.md P0/P1 list. Replace the two plugin reviewers with `/code-review medium`. Extend the 2-round Codex cap.
5. (Separate session) Memory option C: durable facts go into the repo (CLAUDE.md, `.claude/rules/`, `docs/decisions/`), auto memory holds personal preferences, retire the memory server. Back up the JSONL files first.

Token-spend items (no repo change needed, Josh's local settings):

- Run `/usage` with the 7-day view and act on its recommendations.
- Set `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS=100000` and keep the PC awake while plugged in, so idle compaction catches sessions before the cache goes cold during meetings.
- Before a meeting: `/clear` if the task is done, or `/compact` while the cache is still warm if it isn't.

## Findings that need ADO cards (not created: no ADO access from this session)

Proposed (awaiting Josh's OK):

- **Story: Claude Code setup cleanup (change plan items 1-4).** Covers every finding above except memory. $0 cost; lowers usage per session.
- **Story: Memory option C migration (change plan item 5).** One session.

## Memory to add next local session (filter-tested)

- `convention`: Claude Code cloud sessions can't reach the memory server, and memory-server reads don't survive compaction. The durable-memory plan is option C (handoff 2026-12-20).
- `gotcha`: `main`'s `.claude/settings.json` denies Agent/Task, which blocks subagents in cloud sessions started from `main`. `test` removed the deny.
- `pointer`: workflow review doc https://claude.ai/artifact/L6GiGCn24LkUcYtSMx9uZ8 | change plan items 1-5 | ADO cards pending.

## Next session

Get Josh's decision on the two proposed stories, then execute change plan items 1-4 on `test` with the normal review → Codex → push order.
