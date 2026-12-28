---
name: health-check
description: Check that the live site and its services are working. Use after a deploy, on a scheduled check, or when someone reports a problem.
---

This only reads. It never signs in, signs up or changes anything.

1. WebFetch `https://signup.midwestfc.workers.dev/api/health` and ask for the exact JSON. Healthy means `database`,
   `push_keys` and `stripe` are all `"ok"` and `email_configured` is `true`. `stripe_mode` is `"test"` until the owner
   goes live; report it if it has changed without a decision. If `every_minute_job`, `payments` and `messages` are there, they
   should be `"ok"` too. The page answers 503 instead of 200 when
   something players need isn't working, so a fetch that fails with 503 is itself the finding.
2. WebFetch `https://signup.midwestfc.workers.dev` and confirm that the page loads.
3. Look at the latest checks on `main`: `gh api repos/klinsmanne/friday-soccer/commits/main/check-runs`.
   This includes the Cloudflare build. Then look for outages since the last check:
   `gh api 'repos/klinsmanne/friday-soccer/actions/workflows/site-health.yml/runs?status=failure&per_page=5'`.
4. If something is wrong, fetch it again a minute later before calling it broken. Then find the likely cause:
   what changed last, which service the message names, and what players can't do right now.

The status page can't show whether emails are arriving or whether games are scheduled. Say so if that matters.
