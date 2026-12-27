# Midwest FC sign-up app

Live app for a weekly pickup soccer game: real members and, once Stripe is live, real money.
What the app must do is in `docs/game-rules.md`. If code and that file disagree, ask the owner which is right.

## Commands
- All checks: `bash scripts/check.sh` (starts its own local Postgres 16; takes about 30 seconds)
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
- Cloud sessions can't `curl` the live site. Use WebFetch on `https://signup.midwestfc.workers.dev/api/health`.

## This repository is public
Don't commit secrets, members' names, personal email addresses, live data, or details of an unfixed security hole.

## Working here
- Run the tests for what you changed, then `scripts/check.sh` once at the end. Don't re-run checks that passed.
- A bug fix comes with a test that fails without it.
- If the same approach fails three times, stop and rethink it.
- Tests decide what passes. Don't loosen one to get a change through; if a test looks wrong, say so.
