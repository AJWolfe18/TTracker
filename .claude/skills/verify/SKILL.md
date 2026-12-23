---
name: verify
description: Look at a changed page in a real browser before calling it done. Use after any change to src/ or the admin page, when the light path in CLAUDE.md asks for it, or when Josh asks whether something looks right. Checks only what changed, at desktop and phone width.
---

# Verify a page

Find the visible bugs before Josh does. Check only what changed: this is not a tour of the site.

## Which database you will see
- Public site on localhost: **TEST**. If TEST is paused, the page loads without data.
- Admin on localhost: **PROD**, unless the address ends in `?env=test`. Always add it, and confirm the red TEST badge is
  showing before clicking anything. Never save, merge, publish or delete while the badge is missing.

If TEST does not answer, check what you can without data, then say plainly in the report what could not be checked. Do not
point the page at PROD to get around it.

## Steps
1. Start the site in the background: `BROWSER=none npm run dev` (Bash; it keeps
   your own browser from opening). Read the address from its output (normally
   http://localhost:3000).
2. Open the changed page with the Playwright browser tools. For admin, ask Josh to type the password in that window.
3. At 1280 px wide, then 360 px wide: use the changed part the way a reader would, and take one screenshot at each width.
4. Try to break it once: an empty result, a very long title, the back button, or a double click. Pick what fits the change.
5. Read the browser console for errors.
6. Fix what you find and repeat only the check that failed. Two rounds at most, then report what is left.
7. Stop the dev server you started.

## Report
Three lines: what you checked, what you fixed, and what you could not check. Give Josh the screenshots as file:/// links.
