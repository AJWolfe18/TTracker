# AGENTS.md - Codex Review Guidelines

This file configures OpenAI Codex code review for TrumpyTracker. Codex runs locally on Josh's machine (Claude starts it with `npm run codex:review`), before a PR is opened. GitHub `@codex review` comments and automatic PR reviews were retired August 25, 2026.

## Review guidelines

### Project Context
- **Project:** TrumpyTracker - AI-powered political accountability tracker
- **Stack:** Node.js (ESM), Supabase (PostgreSQL), Vite + React + TypeScript frontend in `src/` on Netlify. `public/admin.html` is a standalone page with no build step
- **Budget:** <$100/month - flag any changes that increase API costs

### P0 (Blockers - Must Fix)
- Security vulnerabilities (SQL injection, XSS, exposed secrets)
- Hardcoded API keys or credentials
- Missing error handling on async operations
- Breaking changes to existing functionality
- Hardcoded PROD Supabase URLs in test code (except for detection purposes)

### P1 (Should Fix)
- Missing input validation
- OFFSET-based pagination (must use cursor-based)
- Timestamps without timezone (`timestamp` instead of `timestamptz`)
- Missing CORS headers in Edge Functions
- Missing `IF NOT EXISTS` in migrations
- Missing `ON DELETE` behavior on foreign keys
- `console.log` in committed code (scripts use `process.stdout.write`)
- Unhandled promise rejections

### P2 (Nice to Have)
- Code style inconsistencies
- Missing comments on complex logic
- Opportunities for refactoring
- Performance optimizations

### Patterns to Enforce
- Pagination: Always cursor-based, NEVER use OFFSET
- Timestamps: Always `timestamptz`, never `timestamp`
- Migrations: Must include `IF NOT EXISTS` for idempotency
- Edge Functions: Must include CORS headers
- Async: Must use try-catch for error handling
- SQL: Must be parameterized (no string concatenation)
- Findings by root cause: when several findings share one cause (e.g. brittle exact-string matching, a missing shared helper, a copied list), report them as ONE finding naming the cause and the general fix, not as separate patches (Josh, November 28, 2026)

### What NOT to Flag
- Test files (files with `test` in the name), except for hardcoded PROD Supabase URLs, which are P0
- Documentation files (*.md)
- Handoff files in `/docs/handoffs/`
- Backup files (*-backup*)

### Cost Awareness
Flag any changes that:
- Add new OpenAI API calls (state estimated cost impact)
- Fetch large amounts of data from Supabase (embeddings, content fields)
- Add new scheduled jobs or workflows
