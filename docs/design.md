# How it looks and sounds

What to keep the same on every screen. The goals behind it are in `docs/product-principles.md`. The exact values are the variables at the
top of `public/styles.css`; use those and don't write a color or a font into a screen.

## The look
- A football pitch at night: dark green for the game, bright lime for "you're in", taken spots and the one thing to tap. Don't use lime for
  decoration.
- The game card is the only loud thing on a screen. Everything else is a plain white (or dark) card, so the game stands out.
- Barlow Condensed in capitals for short, big things: titles, buttons, the status of your spot. Inter for everything people read.
- Shirts show spots: solid is taken, paler is held, faint is open. Don't add a second way to show the same thing.
- Color never carries meaning alone. Say it in words too.
- Light and dark follow the phone. Check both.
- `--line` is for dividers. A box to type in uses `--field`, which is dark enough to see.

## Parts to reuse
| Need | Use |
|---|---|
| The one main action | `.btn` (lime on the game card, one per screen) |
| Another action | `.btn.secondary`, or `.linkbtn` for the quiet way out |
| Something that can't be undone | `.btn.danger`, inside a pop-up that says what will happen |
| Where you stand | `.status` with `in`, `wait`, `off` or `reserved` |
| A message on the page | `.notice` with `ok`, `warn` or `info` |
| A list of people | `.row-item` |

Before you make a new part, change one of these so it fits everywhere. The owner's rule is "simple, no complications": a new thing on a
screen should replace something.

## Words
- Short sentences a player would say. "Your card is charged Thursday at 8:00 PM", not "Payment will be captured at the deadline".
- One word for one thing: *spot*, *waitlist*, *drop out*, *organizer*, *sign up* for a game and *sign in* to the app.
- A button says what happens and what it costs: "Sign up & pay $8.05".
- An error says what to do next and never blames the player.
- Days with times, always Central: "Thursday, 8:00 PM". A deadline gives the time first and the countdown after it.
- Where only the organizer can help, show `ASK` ("Questions? Email the organizer").

## Emails and notifications
One subject, one or two sentences, one button that opens the right place. Send one only when someone has to act or their spot changed.
