---
name: db-change
description: Change the database rules or tables safely, from schema.sql to the live Supabase database. Use whenever supabase/schema.sql changes or live data has to be corrected.
---

The live database holds real sign-ups and payment records, and there is no staging copy.

1. Make the change in `supabase/schema.sql` so the whole file can be run again on a database that already has data.
   Add with `if not exists`, replace functions, and don't drop anything that holds data.
2. Add tests to `tests/rules_test.sql` and run `bash scripts/check.sh`.
3. Prove the upgrade on old data: load the version from `main` into a local database, add some sample rows, run the new
   file over it twice, and confirm that the rows are still there and both runs succeed.
4. Get the owner's approval to apply it. Say in plain words what changes for players and how it would be undone.
5. Apply it through Supabase's SQL editor or a Supabase connector. If neither can be reached, say so and stop.
6. Check the live result with a read-only query, then merge the code that depends on it and follow the `ship` skill.

For a one-off data correction, show the owner the rows it affects first. Run it in a transaction, and confirm the
row count before committing.
