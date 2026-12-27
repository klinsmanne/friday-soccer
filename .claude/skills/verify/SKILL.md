---
name: verify
description: Check a change to the app before calling it done. Runs every test, then uses the changed screen or rule in a local copy of the app. Use after any change to code, database rules or styles, but not for documents alone.
---

1. Run `bash scripts/check.sh`. It must end with `ALL CHECKS PASSED`.
2. If the change affects what a person sees or does, start `bash scripts/preview.sh` in the background and use
   the changed part in a browser at phone width (390 px), signed in as `player@example.com` or
   `organizer@example.com` with code `123456`. The preview fakes Stripe, email and push, so for changes to
   `src/`, the server checks are the evidence instead.
3. Try to break it: double tap, refresh halfway, go back, use a second player, cross a deadline, type something odd or very long,
   lose the signal.
   `/__time?t=2026-10-16T20:00:00-05:00` on the preview moves its clock; an empty `t` puts it back.
4. Report what you ran and what it showed, with a screenshot for visual changes. If something could not be checked,
   say which part. That is not a pass.
