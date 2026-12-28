---
name: db-change
description: Change the database rules or tables safely, from schema.sql to the live Supabase database. Use whenever supabase/schema.sql changes or live data has to be corrected.
---

The live database holds real sign-ups and payment records, and there is no staging copy.

1. Make the change in `supabase/schema.sql` so the whole file can be run again on a database that already has data.
   Add with `if not exists`, replace functions, and don't drop anything that holds data.
2. Add tests to `tests/rules_test.sql` and run `bash scripts/check.sh`.
3. `tests/upgrade.sh`, part of the checks, runs the new file twice over a filled database made by the version on `main` and fails if a value is
   lost. A new table or column needs an example value in `tests/upgrade_rows.sql`; the top of that file says how.
4. Get the owner's approval to apply it. Say in plain words what changes for players and how it would be undone.
5. Apply it in Supabase's SQL editor, in the owner's signed-in Chrome, after the approval in step 4. The owner turned down a Supabase
   connector. If Chrome can't be reached, say so and stop.
6. Check the live result with a read-only query, then merge the code that depends on it and follow the `ship` skill.

If you were interrupted while applying something, check with a read-only query what already took effect before running it again.

Read live data by counts, ids, times and statuses. Look at names, emails or phone numbers only when the problem is about them, and
never copy them into the repo, project files or memory.

For a one-off data correction, show the owner the rows it affects first. Run it in a transaction, and confirm the
row count before committing.
