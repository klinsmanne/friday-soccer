# Midwest FC sign-up app

Live app for a weekly pickup soccer game: real members and, once Stripe is live, real money.
What the app must do is in `docs/game-rules.md`. If code and that file disagree, ask the owner which is right.
What makes it good to use is in `docs/product-principles.md`, how it looks and sounds in `docs/design.md`, and what security protects
against, and what it doesn't, in `docs/security.md`. Read the one your change touches.

## Commands
- All checks: `bash scripts/check.sh` (starts its own local Postgres 16; takes about 80 seconds)
- Local preview with fake sign-in and payments: `bash scripts/preview.sh [port]`

## Things the code doesn't tell you
- A push or merge to `main` deploys the live site at once. There is no staging site.
- Pushing does not update the live database. `supabase/schema.sql` is applied by hand, and it goes first
  when code depends on it. Follow the `db-change` skill.
- `schema.sql` is written to be re-run on a database with data in it: add what is missing, replace functions,
  never drop a table or column that holds data.
- In `schema.sql` use `now()`, not `current_timestamp`. The tests swap `now()` for a clock they can move.
- Every table is locked with row-level security and the site can only call functions. A new `security definer`
  function must check who is calling, because it skips those locks.
- `settings.admin_email` in the repo is a placeholder. The live value is set in the database; don't overwrite it.
- Supabase keys that start with `sb_secret` go in the `apikey` header only, never as Bearer.
- The Worker has no npm dependencies, on purpose. Keep it that way unless the owner agrees.
- The repo name, the Worker name `signup` and the site address are fixed: public links and auto-deploy use them.
- The live site's status page is `https://signup.midwestfc.workers.dev/api/health`.

## This repository is public
Don't commit secrets, members' names, personal email addresses, live data, or details of an unfixed security hole.

## Working here
- Run the tests for what you changed, then `scripts/check.sh` once at the end. Don't re-run checks that passed.
- A bug fix comes with a test that fails without it.
- If the same approach fails three times, stop and rethink it.
- Tests decide what passes. Don't loosen one to get a change through; if a test looks wrong, say so.

## The expert team
The owner is hands-off and has asked for experts to handle each area, so use these agents without being asked. Pick by what the
change touches, and run them at the same time. A small change needs one; wording or a comment needs none.

| Agent | Use it for |
|---|---|
| `security-expert` | sign-in, invitations, permissions, personal data, payments, `schema.sql`, `src/`, workflows |
| `payments-expert` | anything that can charge, hold or refund money |
| `product-manager` | new feature ideas, what to build next, anything bigger than a fix before it is built |
| `product-designer` | anything people see or read: look, wording, accessibility, emails, notifications |
| `privacy-advisor` | new details about people, new kinds of messages, the waiver, refund and payment wording |
| `qa-tester` | a finished feature, and reproducing a reported problem |
| `reliability-engineer` | the server, the every-minute job, messages sent, limits, backups |
| `reviewer` | the final read of every change to the app before it merges |

- Tell them the goal and where the change is, not what you expect them to find.
- They advise and you decide. Check a finding against the code before acting on it, and stop after three rounds.
- Being an expert doesn't widen what is allowed: the live database, real payments, messages to players and service settings still
  need the owner's approval.
- When something slips through, use the `learn` skill.
