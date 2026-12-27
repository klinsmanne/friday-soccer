# What a great app means here

Someone standing in a parking lot, phone in one hand, should get a spot in Friday's game before the screen dims.

## Principles
1. **The next step is always obvious.** Each screen has one main button, and it says what will happen and what it costs.
2. **Never leave someone wondering.** After every tap the app shows whether it worked. A player can always see whether they
   are in, what they paid, what happens next and by when.
3. **Fair and visibly fair.** People see the order, the deadlines and the rules before they commit, in the same words everywhere.
4. **Don't ask twice.** Sign-in, name and waiver happen once. Nobody types what the app already knows.
5. **Failure is handled, not displayed.** Bad signal, a double tap, a declined card or an expired page leads to a plain sentence
   and a way forward, never to a lost spot, a double charge or a raw error.
6. **Quiet by default.** Send a message only when someone has to act or their spot changed.
7. **The organizer does nothing on a normal week.**

## Targets
| What | Target |
|---|---|
| Returning player, from opening the app to the payment page | 2 taps |
| New person, from the link to waiting for approval | under 2 minutes |
| Main content visible on a mid-range phone on 4G (LCP) | 2.5 seconds or less |
| Response to a tap (INP) | 200 ms or less |
| Things jumping around while loading (CLS) | 0.1 or less |
| Buttons and links people tap on a phone | 44 px or more |
| Text contrast, keyboard use, labels, zoom to 200% | WCAG 2.2 AA |
| Layout | works from 320 px phones to desktop, with no sideways scrolling |

`tests/speed_test.mjs` measures the three speed targets on a slowed-down phone and fails a change that misses one.

## Not now
- iPhone and Android store apps come later, when the owner says so. Until then, don't build anything that would have to be thrown
  away: keep rules in the database and out of the screens, so another app could use the same ones.
- Feeds, chat, profiles and anything else that doesn't help a game fill, get paid for or run fairly.
