# Security rules

How the app is protected, and what every change must keep true. This file is public: describe rules that are
live, never a weakness that is still open.

## Who can do what
| Who | How they are recognized | What they can reach |
|---|---|---|
| Visitor | nobody signed in | the sign-in page, `/privacy`, `/api/config`, `/api/health`, `/api/calendar` (only turns two times into a calendar file), `public_config()`, `invite_status()` for a link they hold |
| Signed in, not in the club | an account started with an open invitation, or a removed member | using an invitation; their own history |
| Invited, not approved | used an invitation with the number it was sent to | their own profile and membership requests |
| Approved member | organizer approval, per group | that group's games and player names; their own sign-ups |
| Organizer | `profiles.is_admin`, not blocked | everything under Organizer |
| Server (Cloudflare Worker) | Supabase secret key | database functions that move money or send messages |

## What we protect, and from whom
Use this to decide how much protection something deserves. It is a weekly game for a few dozen people who mostly know each other, with small payments.

What matters, in this order:
1. **Money:** nobody is charged wrongly, and nobody gets a spot or a refund they shouldn't.
2. **Members' details:** phone numbers, emails and names stay with the people named under "Who can do what".
3. **Fairness:** the order of sign-ups, the waitlist and the votes can't be bent.
4. **The app being up,** above all on Monday at 2:00 PM.

Who we plan for:
- A member who has read this code and calls the database directly, to get a spot, a refund or a vote they shouldn't. This is the likeliest one.
- Someone outside who finds the address, gets a forwarded invitation, or runs a tool that tries every page.
- Someone holding a member's unlocked phone or email. They can act as that member, and nothing more.
- Someone who gets into an organizer's email. That opens everyone's details, so organizers should use two-step verification for that mailbox.
- Someone who gets into an account that runs the app (GitHub, Cloudflare, Supabase, Stripe, the game's Gmail). Those need two-step verification or a passkey too.
- Our own mistakes: a bad release, a leaked key, a request that arrives twice.

What we accept, so don't add steps for players because of it:
- An organizer can see members' details and is trusted. We keep the list of organizers short.
- Someone who takes over an email account can sign in as its owner. Email codes are the only sign-in, by choice.
- A member can see who else is in their game. That is the point of the list.
- Someone can photograph a screen or tell a friend the time of a game.
- We don't defend against a government, or against Cloudflare, Supabase, Stripe, Google or GitHub themselves.

A protection that costs every player a step needs a likely attacker and real harm from the list above. Otherwise fix it where players don't
see it, or leave it out.

## Rules for every change
1. **No direct table access.** Row level security is on for every table and players have no table rights. New tables need the same.
2. **Functions are private by default.** Grant a function to `authenticated` only if players need it, and add it to the list in `tests/security_test.sql`.
3. **Every `admin_` function starts with `require_admin()`.** Every player function gets the person from `me()`, never from an argument.
4. **Only emailed-code sign-ins count.** Password and anonymous sessions are refused by the database and the Worker.
5. **No account without an invitation.** The database refuses new accounts that don't carry an open invitation (or an organizer email), so strangers can't make the app send email.
   An invitation works for one person, with the number it was sent to; five wrong numbers lock it.
   The number is typed, not proven, so the organizer's approval is the last check.
6. **Money follows Stripe, not the browser.** Spots are confirmed only by a signed Stripe webhook. One sign-up keeps one payment; any extra payment is returned.
7. **Anything that sends email or calls a service has a limit.** The Gmail account also sends sign-in codes, so running out of email locks people out.
8. **The server only calls known addresses:** Supabase, Stripe, Gmail and the browser push services in `src/push.js`.
9. **Escape everything on screen** with `esc()`. The page policy in `public/_headers` blocks inline scripts, so use `addEventListener` or `.onclick`, never `onclick="…"`. A new outside service must be added to that policy.
10. **Errors shown to visitors are generic.** Details go to the Cloudflare log.
11. **No secrets, member names or personal emails in the repo.** Keys live in Cloudflare only, never in a chat, a file or a preview.
12. **A phone keeps the last home screen** (`fs_home`), so the app opens without signal. Signing out, or in as someone else, must clear it. The service worker never saves anything under `/api`.
13. **Delete a person only with `admin_delete_person()`,** never by hand in Supabase. It waits until their money is settled and keeps the
   waiver they accepted. A new table that holds something about a person must be emptied by it too (a foreign key with `on delete cascade`).

## Checks
`node tests/guardrails_test.mjs` looks through every file for keys, real email addresses and phone numbers, and live values in previews.
`bash tests/security.sh` runs the database and server security checks. It needs the local Postgres used by `tests/run.sh`.
`bash tests/attacks.sh` attacks a local copy: a stranger calls every function, requests race each other, and scripts are hidden in typed text.
When you find a new way in, add it there or to `tests/security_test.sql`.

After a database update, check on the live database that visitors can execute only `public_config()` and `invite_status()`. Always run the whole `schema.sql`:
the permissions block at its end is what keeps new functions private.

## Reporting a problem
See `SECURITY.md`.
