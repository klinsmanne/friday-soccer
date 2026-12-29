---
name: ship
description: Take a finished change live and confirm that the live site is healthy. Use when merging to main or deploying.
---

Merging to `main` puts the change in front of players within a minute or two.

1. Run the `verify` skill and keep its output for the pull request.
2. Get the review this change needs. What the change touches decides, not how small it is:

   | Risk | Changes | Before merging |
   |---|---|---|
   | Low | notes and guides that nobody is held to, tests that only get stricter | tests pass |
   | Medium | screens, wording, emails, `docs/design.md`, `src/` outside payments | the expert for that area, then `reviewer` |
   | High | payments, sign-in, invitations, permissions, personal data, `schema.sql`, `wrangler.jsonc`, `public/_headers`, workflows, `scripts/check.sh`, a test that gets looser, `CLAUDE.md`, `REVIEW.md`, `.claude/`, `docs/game-rules.md`, `docs/security.md`, and the privacy, waiver, refund or payment wording | `security-expert`, `payments-expert` or `privacy-advisor`, whichever fits, then `reviewer`. The live database and any change to a game rule or a promise to players need the owner's yes |

   If a change fits two rows, use the higher one. Fix what holds up against the code, or say why not. A Claude review never counts as the owner's yes.
3. If the code needs a database change, confirm it is already live (`db-change` skill). If not, stop.
4. Avoid Monday 1:30 to 3:00 PM, Thursday 7:30 to 8:30 PM and Friday 7:00 PM to midnight Central when a game is
   scheduled, unless you are fixing something broken.
5. Look at `/api/health` just before merging, so that you can tell afterwards what the change did.
   Then merge once the checks on the pull request are green and the owner's approval covers it.
6. Follow the `health-check` skill. If the site is worse than before, undo first and investigate second.
   If the release contained a security or payment fix, undoing it either way brings the old problem back, so ask that expert first.
   - On a new branch from `main`, `git revert <merge commit>`, open a pull request and merge it when the checks
     pass. Say what broke, unless it is a security problem: then write only "undoing" and the number until the site is safe.
     That takes about five minutes. An exact revert needs no review. Unless the owner already said that you may undo this
     release, ask them right away on a card, and prepare it while you wait.
   - If players can't use the app right now, tell the owner the faster way too: Cloudflare dashboard, the `signup` Worker,
     Deployments, roll back to the version before. `main` still holds the bad version, so revert it too before anything else merges.
   - Neither one changes the database back. If the older code can't work with the newer database, fix forward instead.
     If `supabase/schema.sql` was already applied, keep the applied version of that file in the revert. Otherwise the next database
     change would quietly put the old rules back.
7. If anything went wrong on the way, use the `learn` skill.
8. If the release changed something the owner's case-study page shows or says, follow the `case-study` skill once the site is healthy.
