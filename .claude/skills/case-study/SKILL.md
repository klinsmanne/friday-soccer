---
name: case-study
description: Bring the owner's public case-study page back in line with the live app. Use after a release that changes a screen, a rule, a number or a tool the page mentions, and in the weekly check.
---

The page is on the owner's resume, and anyone can open it: https://claude.ai/artifact/3tDJ1SNFc5f94nrxSLVDVT
The owner asked that it always stays up to date. Update that same page, never a new one.

1. Read the page with the artifact tools and compare each statement with `docs/game-rules.md`, `README.md` and the live app. Only what is live counts.
2. If a screen on it changed, run `bash scripts/case-study-shots.sh <folder>`. It takes every picture on the page from a local copy, with
   made-up players. Look at each one, then save it at 540 x 1169 as WebP under the same name in the page's `img/` folder.
3. Change only what is wrong or missing. Say nothing you haven't checked, and don't suggest more use than there is: no number of players or
   money handled unless the owner gives it, and while Stripe is in test mode the page says so. No real names except the owner's, and no unfixed security hole.
   The section "My role" is the owner's own story, so ask before changing what it claims.
4. Open the new page at phone and computer width before publishing. Then publish it to the same link and set "Updated" to this month.
5. If the page is already right, leave it alone.
