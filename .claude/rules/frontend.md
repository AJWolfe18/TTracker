---
paths:
  - "src/**"
  - "public/**"
  - "index.html"
---

# Frontend rules

This repo is public: no keys, personal details or open security gaps in this file.

- The site is a Vite + React + TypeScript app in `src/`. `public/admin.html` is separate: plain page, no build step.
- `useEffect` dependencies are primitive values, not objects. An object in the list causes an endless loop.
- Tight selects only: name the columns, set a `limit`, never `*`.
- New reader-facing features go behind a flag in `public/shared/flags-prod.json` (`docs/guides/feature-flags.md`).
- `track()` in `src/lib/analytics.ts` drops any property that is not in `EVENT_PROP_KEYS`.
- Assigning anything to `window.posthog` before its script loads stops PostHog completely.
- The word "front" is internal. Readers never see it.
- New admin tabs go in their own file, not in `admin.html`, which is already too big.
- No build covers `admin.html`: parse its `text/babel` script with `@babel/parser` (jsx) before pushing.
- Check phone widths (360px and up) for layout changes.
