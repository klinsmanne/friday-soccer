---
name: ship
description: Take a finished change live and confirm that the live site is healthy. Use when merging to main or deploying.
---

Merging to `main` puts the change in front of players within a minute or two.

1. Run the `verify` skill and keep its output for the pull request.
2. Have the experts that `CLAUDE.md` names for this kind of change look at it, and `reviewer` last. Fix what holds up against the
   code, or say why not.
3. If the code needs a database change, confirm it is already live (`db-change` skill). If not, stop.
4. Avoid Monday 1:30 to 3:00 PM, Thursday 7:30 to 8:30 PM and Friday 7:00 PM to midnight Central when a game is
   scheduled, unless you are fixing something broken.
5. Merge once the checks on the pull request are green and the owner's approval covers it.
6. Follow the `health-check` skill. If the site is worse than before, revert the merge first and investigate second.
7. If anything went wrong on the way, use the `learn` skill.
