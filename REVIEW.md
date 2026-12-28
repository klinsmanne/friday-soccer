# Review instructions

The worst failures here, always Important:
- someone is charged the wrong amount, charged twice, or not refunded when the rules say they are
- a game ends up with more players than spots, or the waitlist order is broken
- a player can see or do something only an organizer, or another player, should
- a test is removed, skipped or made easier to pass, unless the pull request says why, and either the rule changed or the test was wrong
- a change to `schema.sql` loses data when it is run on the live database

How to review:
- A claim about behavior needs a file and a line as evidence.
- Compare the change with `docs/game-rules.md`. A rule that changed without that file changing is Important.
- For anything that can run twice (Stripe webhooks, the every-minute job, a double tap), check the second run.
- For time rules, check the US Central daylight saving changes and the quiet hours (10 PM to 9 AM).
- A skill, agent or doc that still describes the old command, screen or rule is a problem in the same change.
- If code needs a database change, the pull request must say so, because deploying doesn't apply it.
- If a bug is part of a pattern, name every place it occurs.
- Style is a nit. Report three at most.
- In a second round, read the fix and what it touches, not everything again. Say when a problem is older than the change.
- Stop after three rounds. If problems are still turning up, the approach needs rethinking.
