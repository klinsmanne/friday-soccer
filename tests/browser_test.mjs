// Uses the app in a real browser, on a phone-sized screen. Run with: bash tests/browser.sh
// Set SHOTS=<folder> to also save a picture of each screen.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

const sql = (q) => execFileSync('psql', ['-h', process.env.PGHOST || '/tmp/pg', '-U', 'postgres', '-X', '-q', '-d', DB, '-c', q]);
const { chromium } = createRequire(import.meta.url)('playwright');
const [, , DB, PORT] = process.argv;
const base = `http://localhost:${PORT}`;
const MONDAY = '2026-10-12T19:05:00Z';           // Mon Oct 12, 2:05 PM Central
let passed = 0;
const ok = (name) => { passed++; console.log('ok -', name); };

const server = spawn('node', ['tests/devserver.mjs', DB, PORT], { env: { ...process.env, FAKE_NOW: '2026-10-11T19:00:00Z' }, stdio: 'ignore' });
process.on('exit', () => server.kill());
for (let i = 0; i < 50; i++) { try { await fetch(base); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }

const browser = await chromium.launch();
const problems = [];
async function person(email, link = base, reloadAtCode = false) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: process.env.SHOTS ? 2 : 1 });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  await page.clock.setSystemTime(new Date('2026-10-11T19:00:00Z'));
  page.on('pageerror', (e) => problems.push(`${email}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/ERR_INTERNET_DISCONNECTED|ERR_FAILED|status of (400|422|500)/.test(m.text())) problems.push(`${email}: ${m.text()} ${m.location().url}`); });
  await page.goto(link);
  await page.fill('#email', email);
  await page.click('text=Send my code');
  await page.locator('#code').waitFor(); await askLink(page); await screen(page, 'code');
  if (reloadAtCode) await codeProblems(page);
  if (reloadAtCode) { await page.reload(); await page.locator('#code').waitFor(); }
  await page.fill('#code', '123456');
  await page.click('button:has-text("Sign in")');
  return page;
}
// Only a real "no" from the sign-in service means the code is wrong. Whatever happens, the code stays in the box.
async function codeProblems(page) {
  const verify = '**/auth/v1/verify', seen = problems.length;
  const says = async (answer, text) => {
    await page.route(verify, answer);
    await page.fill('#code', '123456'); await page.click('button:has-text("Sign in")');
    await page.locator('#f .err', { hasText: text }).waitFor();
    assert.equal(await page.inputValue('#code'), '123456'); assert.ok(await page.locator('button:has-text("Sign in")').isEnabled());
    assert.equal(await page.evaluate(() => localStorage.getItem('fs_session')), null); await page.unroute(verify);
  };
  await says((r) => r.abort('internetdisconnected'), 'Check your internet connection'); await screen(page, 'code-no-signal');
  await says((r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"access_tok' }), 'Check your internet connection');
  await says((r) => r.fulfill({ status: 403, contentType: 'text/html', body: '<h1>Blocked</h1>' }), 'Please try again');
  await says((r) => r.fulfill({ status: 503, json: { msg: 'upstream connect error' } }), 'went wrong on our side');
  await says((r) => r.fulfill({ status: 429, json: { error_code: 'over_request_rate_limit', msg: 'Request rate limit reached' } }), 'Too many tries');
  ok('trouble on the way isn’t reported as a wrong code, and the code stays in the box');
  await says((r) => r.fulfill({ status: 403, json: { error_code: 'otp_expired', msg: 'Token has expired or is invalid' } }), 'That code didn\'t work'); ok('a wrong code is still called wrong');
  // Asking for codes too often
  for (const [status, msg, text] of [[429, 'email rate limit exceeded', 'Too many sign-in emails were sent just now'], [429, 'For security purposes, you can only request this after 51 seconds.', 'Please wait 51 seconds'],
    [500, 'Error sending magic link email', 'We couldn\'t send the email'], [503, 'name resolution failed', 'went wrong on our side']]) {
    await page.route('**/auth/v1/otp', (r) => r.fulfill({ status, json: { error_code: status === 429 ? 'over_email_send_rate_limit' : 'unexpected_failure', msg } }));
    await page.click('text=Send a new code'); await page.locator('#toast.show', { hasText: text }).waitFor(); await page.unroute('**/auth/v1/otp');
  }
  await page.click('text=Send a new code'); await page.locator('#toast.show', { hasText: 'New code sent' }).waitFor(); assert.equal(await page.inputValue('#code'), '');
  ok('when a code can’t be sent, it says why and how long to wait');
  const link = await page.context().newPage(); await link.goto(`${base}/#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid`);
  await link.locator('#toast.show', { hasText: 'That sign-in link didn\'t work' }).waitFor(); await link.close(); ok('an old sign-in link says what to do next');
  const faked = problems.splice(seen); assert.ok(faked.every((x) => /status of (403|429|500|503)/.test(x)), faked.join());   // the answers faked above
}
const see = (page, text) => page.locator(`text=${text}`).first().waitFor();
async function screen(page, name) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(wide <= 0, `${name} is ${wide}px wider than the phone`);
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `${name}.png`), fullPage: true });
}
const askLink = (page) => page.locator('a[href^="mailto:"]:has-text("Email the organizer")').first().waitFor();   // stuck people can reach someone
const goto = async (page, hash) => { await page.evaluate((h) => { location.hash = h; }, hash); };
const setNow = async (iso, ...pages) => { await fetch(`${base}/__time?t=${encodeURIComponent(iso)}`); for (const p of pages) await p.clock.setSystemTime(new Date(iso)); };

try {
  // Inviting and joining
  const boss = await person('organizer@example.com');
  await boss.fill('#n', 'Olly Organizer');
  await boss.check('#w');
  await boss.click('button:has-text("Continue")');
  await see(boss, 'Friday Games');
  await goto(boss, '#/admin/members');
  await boss.fill('#nums', 'Sam Player (312) 555-0142'); await boss.click('text=Make the links'); await see(boss, 'not joined yet (1)');
  await boss.fill('#nums', '312-555-0143, Pat Lee\nnot a number');
  await boss.uncheck('#invite input[value=friday]'); await boss.check('#invite input[value=wednesday]');
  await boss.click('text=Make the links');
  await see(boss, 'Invited, not joined yet (2)'); await see(boss, 'look like a mobile number');
  assert.equal(await boss.inputValue('#nums'), 'not a number');
  assert.deepEqual([await boss.isChecked('#invite input[value=friday]'), await boss.isChecked('#invite input[value=wednesday]')], [false, true]); ok('fixing a wrong line keeps the chosen group');
  await boss.fill('#nums', '312-555-0144, 312-555-0145'); await boss.click('text=Make the links'); await see(boss, 'Put each number on its own line');
  await boss.fill('#nums', ''); ok('two numbers on one line are not half accepted');
  await screen(boss, 'invites'); ok('the organizer invites several numbers and keeps the line that was wrong');
  const card = boss.locator('.invite', { hasText: 'Sam Player' });
  const [wa, sms] = await Promise.all(['WhatsApp', 'Text'].map((t) => card.locator(`a:has-text("${t}")`).getAttribute('href')));
  assert.match(wa, /^https:\/\/wa\.me\/13125550142\?text=Sam/); assert.match(sms, /^sms:\+13125550142\?&body=Sam/);
  const link = /http\S+\/#\/join\/\w+/.exec(decodeURIComponent(wa))[0];
  await card.locator('[data-copy]').evaluate((el) => { navigator.clipboard.writeText = async (t) => { window.copied = t; }; el.click(); });
  await card.locator('text=Sent').first().waitFor(); assert.ok((await boss.evaluate(() => window.copied)).includes(link)); ok('each invitation goes to its own number, with its own link');

  const stranger = await person('stranger@example.com').catch(() => null) || browser.contexts().at(-1).pages()[0];
  await see(stranger, 'We don\'t know that email'); await screen(stranger, 'not-invited'); ok('someone without an invitation can’t sign in');
  await stranger.fill('#email', 'mail-down@example.com'); await stranger.click('text=Send my code');
  await see(stranger, 'couldn\'t send the email'); ok('an email outage isn’t blamed on the player');
  await stranger.route('**/auth/v1/otp', (r) => (r.request().postDataJSON().create_user ? r.fulfill({ status: 503, json: { msg: 'name resolution failed' } }) : r.continue()));
  await stranger.fill('#email', 'new@example.com'); await stranger.click('text=Send my code'); await see(stranger, 'went wrong on our side'); await stranger.unroute('**/auth/v1/otp');
  const busy = problems.findIndex((x) => /status of 503 .*otp/.test(x)); assert.ok(busy >= 0); problems.splice(busy, 1);   // the answer faked just above
  await stranger.route('**/rpc/invite_status', (r) => r.abort('internetdisconnected'));
  await stranger.goto(`${base}/#/join/00000000000000000000`); await stranger.reload();
  await see(stranger, 'Check your internet connection'); await stranger.unroute('**/rpc/invite_status');
  await stranger.route('**/rpc/invite_status', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '"unkno' })); await stranger.reload();
  await see(stranger, 'Check your internet connection'); await stranger.unroute('**/rpc/invite_status'); await stranger.click('#retry');
  await see(stranger, 'This invitation doesn\'t work'); ok('a made-up link is turned away');

  const player = await person('player@example.com', link, true); ok('coming back from the email app carries on at the code');
  await see(player, 'Tell us who you are'); assert.ok(!player.url().includes('join'));
  await player.fill('#n', 'Half typed'); await player.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await player.waitForTimeout(400);
  assert.equal(await player.inputValue('#n'), 'Half typed'); ok('switching apps while joining keeps what was typed');
  await player.fill('#p', '312 555 0143'); await player.fill('#n', 'Sam Player'); await player.check('#w');
  await player.click('button:has-text("Send my request")');
  await see(player, '4 tries left'); assert.equal(await player.evaluate(() => document.activeElement.id), 'p'); await screen(player, 'join'); ok('the link needs the number it was sent to');
  await player.fill('#p', '(312) 555-0142'); await player.click('button:has-text("Send my request")');
  await see(player, 'Almost there');
  await screen(player, 'pending'); ok('the new player sees they are waiting');
  await askLink(player); await goto(player, '#/profile'); await see(player, 'Your profile'); await player.click('.top >> text=Back'); await see(player, 'Almost there');

  await stranger.goto(link); await stranger.reload();
  await see(stranger, 'This link has been used'); await askLink(stranger); await screen(stranger, 'used-link'); ok('a forwarded link is dead once used');

  await goto(boss, '#/'); await boss.reload(); await see(boss, '1 membership request');
  await goto(boss, '#/admin/members');
  await see(boss, '✓ Typed the number you invited'); await see(boss, '(312) 555-0142');
  await screen(boss, 'members');
  await boss.click('button:has-text("Decline")'); await see(boss, 'You can still approve them later'); await boss.click('text=Go back');
  await boss.click('button:has-text("Approve")');
  await see(boss, 'No requests waiting'); ok('the organizer sees the number, checks it is the one they invited, and approves');

  // Changing a name and a number
  await player.reload(); await see(player, 'Coming soon'); await goto(player, '#/profile');
  await player.locator('#p[readonly]').waitFor();
  assert.equal(await player.locator('.top a:not(.brand)').count(), 0); ok('nothing on the profile looks like saving except Save');
  for (const colorScheme of ['light', 'dark']) {        // 3 to 1 is what WCAG asks for the edge of a box to type in
    await player.emulateMedia({ colorScheme });
    const contrast = await player.locator('#n').evaluate((el) => {
      const light = (c) => { const [r, g, b] = c.match(/\d+/g).map((x) => { const v = x / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const s = getComputedStyle(el), [a, b] = [light(s.borderTopColor), light(s.backgroundColor)].sort((x, y) => y - x);
      return (a + 0.05) / (b + 0.05);
    });
    assert.ok(contrast >= 3, `${colorScheme}: the outline of a box is only ${contrast.toFixed(2)} to 1`);
  }
  await player.focus('#n'); assert.equal(await player.locator('#n').evaluate((el) => getComputedStyle(el).outlineStyle), 'solid');
  await player.emulateMedia({ colorScheme: null }); ok('boxes to type in can be seen, in light and dark');
  await player.fill('#n', 'splayer'); await player.click('button:has-text("Save")'); await see(player, 'splayer'); ok('a player changes their name whenever they like');
  await boss.reload(); await see(boss, 'Invited as'); await screen(boss, 'renamed'); ok('the organizer still sees who was invited');
  await boss.locator('.person', { hasText: 'splayer' }).locator('text=Manage').click();
  await boss.click('text=Change mobile number'); await boss.fill('#np', '312 555 0199'); await boss.click('.modal button:has-text("Save")');
  await see(boss, '(312) 555-0199'); ok('the organizer changes a member’s number');
  // A screen saved on the phone before the app was invite-only doesn't say whether they are in the club
  await player.evaluate(() => { const c = JSON.parse(localStorage.fs_home); delete c.home.me.in_club; localStorage.fs_home = JSON.stringify(c); });
  await goto(player, '#/profile'); await player.reload(); await player.locator('#n').waitFor();
  await player.fill('#n', 'Sam Player'); await player.click('button:has-text("Save")'); await see(player, 'Coming soon');
  await boss.reload(); await see(boss, 'Sam Player'); assert.equal(await boss.locator('.person', { hasText: 'splayer' }).count(), 0); ok('a member with an old saved screen can still save their profile');

  // Scheduling: the offer to add the next games, starting from nothing
  const datesOf = async (day) => JSON.parse(execFileSync('psql', ['-h', process.env.PGHOST || '/tmp/pg', '-U', 'postgres', '-X', '-q', '-t', '-A', '-d', DB, '-c',
    `select coalesce(json_agg(to_char(kickoff_at at time zone tz(), 'YYYY-MM-DD HH24:MI') order by kickoff_at), '[]') from games where category_id = '${day}'`]).toString());
  const addWeek = (at, extra = '') => sql(`insert into games (category_id, kickoff_at, ends_at, location, price_cents, max_players, opens_at, closes_at, drop_deadline_at)
    select '${extra || 'friday'}', '${at}', '${at}'::timestamptz + interval '90 minutes', 'x', 805, 18, '2026-10-12', '${at}', '${at}'`);
  const opened = () => boss.waitForTimeout(600);       // taps in the first half second are ignored, see below
  await goto(boss, '#/'); await boss.reload(); await see(boss, 'No Friday games are coming up'); await screen(boss, 'home-no-games');
  assert.equal(await player.locator('text=games are coming up').count(), 0);
  await boss.click('text=No Friday games are coming up');
  await boss.locator('[data-next=friday]').waitFor(); assert.equal(await boss.locator('[data-next=wednesday]').count(), 0); ok('a group that hasn’t started playing gets no offer');
  await boss.locator('[data-next=friday]').dblclick(); await see(boss, 'Fri, Oct 16'); await see(boss, 'Fri, Dec 4'); await opened();
  await see(boss, '8 of 8 chosen'); ok('a double tap on the offer leaves every week checked');
  await see(boss, '10:00 PM · Ackerman Soccer · $8.05 · 18 spots'); await see(boss, 'the Monday before each game'); assert.equal(await boss.locator('text=open right away').count(), 0); await screen(boss, 'add-next');
  await boss.setViewportSize({ width: 320, height: 568 }); await screen(boss, 'add-next-small'); await boss.setViewportSize({ width: 390, height: 844 });
  await boss.click('.modal button:has-text("Cancel")'); assert.deepEqual(await datesOf('friday'), []); ok('the organizer is offered the next games, and nothing is added without a yes');
  await setNow('2026-10-12T19:05:00Z', boss); await boss.click('text=Add 8 Fridays'); await see(boss, 'For Fri, Oct 16 they open right away'); await opened(); await boss.keyboard.press('Escape');
  await setNow('2026-10-11T19:00:00Z', boss); ok('once Monday’s opening time has passed, the offer says the first game opens right away');
  await boss.route('**/rpc/admin_add_games', (r) => r.fulfill({ status: 401, json: { message: 'JWT expired' } }));
  const signedIn = await boss.evaluate(() => localStorage.fs_session);
  await boss.click('text=Add 8 Fridays'); await opened(); await boss.click('.modal button:has-text("Add 8 games")'); await see(boss, 'Send my code'); await boss.waitForTimeout(300);
  assert.equal(await boss.locator('dialog').count(), 0); ok('if the sign-in ran out, the sign-in screen isn’t covered');
  const faked = problems.findIndex((x) => /status of 401 .*admin_add_games/.test(x)); assert.ok(faked >= 0); problems.splice(faked, 1);   // the refusal faked just above
  await boss.unroute('**/rpc/admin_add_games'); await boss.evaluate((x) => { localStorage.fs_session = x; }, signedIn); await boss.reload(); await see(boss, 'Friday Games'); await goto(boss, '#/admin/games');
  await boss.click('text=Add 8 Fridays'); await opened();
  for (const x of await boss.locator('.weeks input').all()) await x.uncheck();
  assert.ok(await boss.locator('.modal button:has-text("Choose at least one date")').isDisabled());
  for (const x of ['Oct 16', 'Oct 23', 'Nov 6']) await boss.check(`text=Fri, ${x}`);
  // The signal drops after the first of the two requests: the same choices come back, and trying again adds only what is missing
  let calls = 0; await boss.route('**/rpc/admin_add_games', (r) => (++calls === 2 ? r.abort('internetdisconnected') : r.continue()));
  await boss.click('.modal button:has-text("Add 3 games")'); await see(boss, 'Some games may be missing'); await see(boss, '3 of 8 chosen'); await screen(boss, 'add-next-retry');
  assert.equal((await datesOf('friday')).length, 2); await opened();
  await boss.locator('.modal button:has-text("Add 3 games")').dblclick(); await see(boss, '3 games are on the schedule'); await boss.unroute('**/rpc/admin_add_games');
  assert.deepEqual(await datesOf('friday'), ['2026-10-16 22:00', '2026-10-23 22:00', '2026-11-06 22:00']); ok('only the chosen weeks are added, at 10 PM on both sides of the clock change, even if the signal drops halfway');
  await boss.locator('[data-next=friday]').waitFor({ state: 'detached' });
  await goto(boss, '#/'); await boss.locator('text=Add games').waitFor({ state: 'detached' }); await see(boss, 'Upcoming'); ok('with enough games left there is no reminder');
  sql(`insert into games (category_id, kickoff_at, ends_at, location, price_cents, max_players, opens_at, closes_at, drop_deadline_at, is_test)
       select 'friday', '2026-10-09T22:00-05', '2027-12-01', 'x', 0, 18, '2026-10-01', '2027-12-01', '2027-12-01', true;
       update games set cancelled_at = '2026-10-11' where kickoff_at::date = '2026-11-07'`);
  addWeek('2027-03-20T18:00-05');                      // a one-off Saturday game, months away
  await boss.reload(); await see(boss, 'Only 2 Friday games left'); await goto(boss, '#/admin/games'); await see(boss, 'Only 2 games left'); await screen(boss, 'games-low');
  await boss.click('text=Add 8 more Fridays'); await see(boss, 'Fri, Nov 13'); await see(boss, 'Fri, Jan 1');
  assert.equal(await boss.locator('.weeks >> text=/Oct|Nov 6/').count(), 0); await boss.keyboard.press('Escape');
  ok('test, cancelled and one-off games don’t count, and weeks left out before aren’t offered again');
  sql('delete from games'); for (const d of ['14', '21', '28']) addWeek(`2026-10-${d}T20:00-05`, 'wednesday');
  await goto(boss, '#/'); await boss.reload(); await see(boss, 'No Friday games are coming up'); ok('the reminder stays when Fridays run out while Wednesdays go on');
  sql('delete from games');

  await goto(boss, '#/'); await goto(boss, '#/admin/games');
  await boss.click('#add-weekly');
  await boss.fill('input[name=first]', '2026-10-16'); await boss.fill('input[name=last]', '2026-10-30');
  await screen(boss, 'add-games');
  await boss.click('.modal button:has-text("Add")');
  await see(boss, 'Fri, Oct 30'); await screen(boss, 'games'); ok('the organizer adds weekly games');

  // The moment sign-ups open: someone watching the screen gets the button without touching anything
  await setNow('2026-10-12T18:59:57Z', player, boss);
  await player.reload();
  await see(player, 'Sign-ups open Mon 2:00 PM'); await screen(player, 'home-opening');
  await fetch(`${base}/__time?t=${encodeURIComponent('2026-10-12T19:00:01Z')}`);
  await see(player, 'Sign up & pay $8.05'); ok('the sign-up button appears by itself when sign-ups open');

  // Signing up and paying
  await setNow(MONDAY, player, boss);
  await player.reload();
  await see(player, 'Sign up & pay $8.05'); await see(player, 'We hold $8.05 on your card now and charge it Thu 8:00 PM'); await screen(player, 'home-open');
  await player.goto(`${base}/?checkout=cancelled`); await player.waitForTimeout(600);
  await see(player, "You didn't finish paying"); ok('"You didn’t finish paying" stays on screen after the page refreshes itself');
  await setNow('2026-10-16T01:30:00Z', player); await player.reload();
  await see(player, "you get it back only if someone takes your spot"); ok('after the drop deadline, signing up says what that means before paying');
  await setNow(MONDAY, player); await player.reload(); await see(player, 'Sign up & pay $8.05');
  await player.click('summary:has-text("Upcoming")');
  await player.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await player.waitForTimeout(400);
  assert.ok(await player.locator('details[open]').count()); ok('the list of upcoming games stays open when the page refreshes itself');
  await player.click('text=Sign up & pay $8.05');
  await see(player, "you're in!"); await see(player, 'Card on hold for $8.05'); await screen(player, 'home-in');
  assert.equal(new URL(player.url()).search, ''); ok('the player signs up, pays and sees they are in');
  const dl = player.waitForEvent('download');
  await player.click('text=Add to calendar'); await screen(player, 'calendar'); await player.click('text=Apple or Outlook');
  const ics = await readFile(await (await dl).path(), 'utf8');
  assert.match(ics, /DTSTART:20261017T030000Z\r\nDTEND:20261017T043000Z/); ok('the calendar file has the right day and time');
  await player.goto(`${base}/?paid=1&game=999`);
  await see(player, 'Confirming your spot'); ok('being in one game doesn’t look like payment for another');
  await player.goto(base);
  const oldLink = await player.context().newPage(); await oldLink.goto(`${base}/#error=access_denied&error_description=Email+link+is+invalid`);
  await see(oldLink, "You're in"); await oldLink.waitForTimeout(500); assert.equal(await oldLink.locator('#toast.show').count(), 0); await oldLink.close(); ok('an old sign-in link doesn’t bother someone who is already signed in');
  await goto(player, '#/history');
  await see(player, 'Signed up'); await see(player, '$8.05 on hold, not charged yet'); await screen(player, 'history'); ok('history says "Signed up" until the game is played');
  await player.click('summary:has-text("All card activity")'); await see(player, 'Card hold'); ok('every hold, charge and refund can still be looked up');
  // One line per game, whatever happened to the money
  const reg = (day, status, pay_state, more = {}) => ({ kickoff_at: `2026-0${day}T03:00:00Z`, category: 'Friday Games', location: 'x', status, cancelled: false, pay_state, amount_cents: 805, ...more });
  await player.route('**/rpc/my_history', (r) => r.fulfill({ json: { games: [
    reg('9-26', 'confirmed', 'captured'), reg('9-26', 'dropped', 'released'),        // dropped in time, then signed up again
    reg('9-19', 'confirmed', 'captured'), reg('9-19', 'dropped', 'captured'),        // dropped late and paid twice
    reg('9-12', 'cancelled', 'released', { cancelled: true }), reg('9-05', 'cancelled', 'refund_pending', { cancelled: true }),
    reg('8-29', 'removed', 'refunded'), reg('8-22', 'dropped', 'refund_failed'), reg('8-15', 'confirmed', 'manual', { amount_cents: 0 }),
    reg('8-08', 'confirmed', 'captured'), reg('8-08', 'dropped', 'refunded'),        // dropped late, signed up again, got the first payment back
    reg('8-01', 'confirmed', 'captured'),                                            // paid twice for one spot, and the bank sent the refund back
    reg('7-25', 'cancelled', 'none'), reg('7-25', 'dropped', 'captured'),            // dropped late, then backed out of paying again
    reg('7-18', 'removed', 'refunded'),                                              // part of it was given back by hand in Stripe
  ], payments: [
    { created_at: '2026-07-17T19:00:00Z', kind: 'refunded', amount_cents: 505, kickoff_at: '2026-07-18T03:00:00Z' }, { created_at: '2026-07-16T19:00:00Z', kind: 'charged', amount_cents: 805, kickoff_at: '2026-07-18T03:00:00Z' },
    ...['refund_failed', 'refunded', 'charged', 'charged'].map((kind) => ({ created_at: '2026-07-30T19:00:00Z', kind, amount_cents: 805, kickoff_at: '2026-08-01T03:00:00Z' })),
    ...['refunded', 'charged', 'charged'].map((kind) => ({ created_at: '2026-08-07T19:00:00Z', kind, amount_cents: 805, kickoff_at: '2026-08-08T03:00:00Z' })),
    { created_at: '2026-09-25T01:00:00Z', kind: 'captured', amount_cents: 805, kickoff_at: '2026-09-26T03:00:00Z' }, { created_at: '2026-09-21T19:00:00Z', kind: 'authorized', amount_cents: 805, kickoff_at: '2026-09-26T03:00:00Z' }] } }));
  await goto(player, '#/'); await goto(player, '#/history'); await see(player, 'Dropped out');
  assert.deepEqual((await player.locator('.row-item').allInnerTexts()).map((x) => x.replace(/\s*\n+\s*/g, ' | ')), [
    'Fri, Sep 25 | Friday Games | Paid $8.05 | Played', 'Fri, Sep 18 | Friday Games | Paid $16.10 in 2 payments | Played',
    'Fri, Sep 11 | Friday Games | Not charged | Game cancelled', 'Fri, Sep 4 | Friday Games | $8.05 is being returned | Game cancelled',
    'Fri, Aug 28 | Friday Games | $8.05 refunded | Removed', 'Fri, Aug 21 | Friday Games | $8.05 refund came back. The organizer will pay you another way. | Dropped out',
    'Fri, Aug 14 | Friday Games | Played',
    'Fri, Aug 7 | Friday Games | Paid $8.05 | Another $8.05 refunded | Played',
    'Fri, Jul 31 | Friday Games | Paid $8.05 | You paid $8.05 extra. It\'s owed back to you. | Played',
    'Fri, Jul 24 | Friday Games | Paid $8.05 | Dropped out',
    'Fri, Jul 17 | Friday Games | $8.05 refunded | Removed']);
  await screen(player, 'history-many'); await player.unroute('**/rpc/my_history'); ok('each game is one line that says what it cost');

  // Losing the connection
  await player.evaluate(() => { const s = JSON.parse(localStorage.fs_session); s.expires_at = 1; localStorage.fs_session = JSON.stringify(s); });
  await player.route('**/auth/v1/token*', (r) => r.abort('internetdisconnected'));
  await player.goto(base); await see(player, 'Check your internet connection'); await screen(player, 'offline');
  assert.ok(await player.evaluate(() => JSON.parse(localStorage.fs_session))); ok('a lost connection doesn’t sign the player out');
  // A work or hotel network answers with its own "blocked" page (often 403; 400 here), which isn't our sign-in service saying no.
  await player.unroute('**/auth/v1/token*');
  await player.route('**/auth/v1/token*', (r) => r.fulfill({ status: 400, contentType: 'text/html', body: '<h1>Blocked</h1>' }));
  await player.goto(base); await see(player, 'Check your internet connection');
  assert.ok(await player.evaluate(() => JSON.parse(localStorage.fs_session))); ok('a network that blocks the page doesn’t sign the player out');
  // A real "no" does sign them out: otherwise they would be told to check their connection for ever.
  const kept = await player.evaluate(() => localStorage.fs_session);
  await player.unroute('**/auth/v1/token*');
  await player.route('**/auth/v1/token*', (r) => r.fulfill({ status: 400, json: { error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' } }));
  await player.goto(base); await see(player, 'Send my code');
  assert.ok(!(await player.evaluate(() => JSON.parse(localStorage.fs_session || 'null')))); ok('a sign-in that really ended leads to the sign-in screen');
  await player.evaluate((s) => { localStorage.fs_session = s; }, kept);
  await player.unroute('**/auth/v1/token*');
  await player.evaluate(() => { const s = JSON.parse(localStorage.fs_session); s.expires_at = 4e9; localStorage.fs_session = JSON.stringify(s); });
  // The same when the network blocks a question to the database
  await player.route('**/rpc/get_home', (r) => r.fulfill({ status: 401, contentType: 'text/html', body: '<h1>Sign in to the Wi-Fi</h1>' }));
  await player.reload(); await see(player, 'Check your internet connection');
  assert.ok(await player.evaluate(() => JSON.parse(localStorage.fs_session))); ok('a network’s own sign-in page doesn’t sign the player out');
  await player.unroute('**/rpc/get_home');
  const wifi = problems.findIndex((x) => /status of 401 .*get_home/.test(x)); assert.ok(wifi >= 0); problems.splice(wifi, 1);   // the answer faked just above
  await player.reload(); await see(player, "You're in");

  // Bad signal: the last screen still shows, at once, and says how old it is
  await player.route('**/rpc/get_home', (r) => r.abort('internetdisconnected'));
  await player.reload();
  await see(player, "You're in"); await see(player, 'This is from'); await screen(player, 'offline-saved');
  await player.evaluate(() => { const c = JSON.parse(localStorage.fs_home); c.at -= 3600e3; localStorage.fs_home = JSON.stringify(c); });
  await player.reload(); await player.click('text=drop out');
  await player.locator('#toast.show:has-text("Couldn\'t connect")').waitFor();
  assert.equal(await player.locator('dialog').count(), 0); ok('with no signal the last screen shows, and old information can’t be acted on');
  await player.unroute('**/rpc/get_home');
  await player.evaluate(() => window.dispatchEvent(new Event('online')));
  await player.locator('#net').waitFor({ state: 'hidden' }); ok('it recovers by itself when the signal is back');

  // A saved copy counts down from the real time, not from when it was saved
  await player.evaluate(() => {
    const c = JSON.parse(localStorage.fs_home), v = c.home.sections[0].views[0];
    c.at = Date.now() - 90 * 60e3; c.home.server_now = new Date(c.at).toISOString();
    v.my = { ...v.my, status: 'offered', reserved_by: 'admin', offer_expires_at: new Date(Date.now() + 30 * 60e3).toISOString() };
    localStorage.fs_home = JSON.stringify(c);
  });
  await player.route('**/rpc/get_home', (r) => r.abort('internetdisconnected'));
  await player.reload(); await see(player, 'Spot saved for you');
  assert.match(await player.locator('.game .sub').first().innerText(), /^Pay by \d+:\d\d [AP]M \w+, \w+ \d+ \((30:0\d|29:5\d) left\) or it goes to the next person\.$/); await screen(player, 'saved-spot'); ok('a saved spot says the time to pay by');
  assert.match(await player.locator('.countdown').first().innerText(), /^(30:0\d|29:5\d)$/); ok('a saved copy still counts down correctly');
  await player.unroute('**/rpc/get_home'); await player.reload(); await see(player, "You're in");

  // An older answer that arrives last must not replace a newer one
  let first = true;
  await player.route('**/rpc/get_home', async (r) => {
    const late = first; first = false;
    const res = await r.fetch(); const home = await res.json();
    if (late) { home.me.full_name = 'Old Answer'; await new Promise((x) => setTimeout(x, 700)); }
    await r.fulfill({ response: res, json: home });
  });
  await player.evaluate(() => { for (let i = 0; i < 2; i++) document.dispatchEvent(new Event('visibilitychange')); });
  await player.waitForTimeout(1300);
  assert.equal(await player.locator('text=Old Answer').count(), 0); ok('an older answer that arrives late is ignored');
  await player.unrouteAll({ behavior: 'wait' });   // an answer still on its way would fail the whole run

  // Voting: a long list is above the game only until someone votes
  let vote = null;
  const who = Array.from({ length: 17 }, (_, i) => ({ id: `id-${i}`, name: `Voter ${i}`, badges: [] }));
  await player.route('**/rpc/get_home', async (r) => {
    const res = await r.fetch(); const home = await res.json();
    home.motm_ballots = [{ game_id: 1, category: 'Friday Games', kickoff_at: '2026-10-10T03:00:00Z', closes_at: '2026-10-12T20:00:00Z', my_vote: vote, candidates: who }];
    await r.fulfill({ response: res, json: home });
  });
  await player.route('**/rpc/motm_vote', (r) => { vote = r.request().postDataJSON().p_candidate; return r.fulfill({ json: { name: 'Voter 3' } }); });
  await player.reload(); await player.click('[data-who="id-3"]'); await see(player, 'You voted for Voter 3');
  assert.ok(!(await player.locator('[data-who="id-3"]').isVisible())); await screen(player, 'voted');
  await player.click('summary:has-text("You voted")'); await player.locator('[data-who="id-4"]').waitFor(); ok('after voting, the list folds away and can be opened to change the vote');
  await player.unrouteAll({ behavior: 'wait' });
  await player.reload(); await player.locator('.ballot').waitFor({ state: 'detached' });

  // Refreshing in the background leaves the screen alone when nothing changed
  await player.evaluate(() => { document.querySelector('.game').dataset.mark = '1'; });
  await Promise.all([player.waitForResponse('**/rpc/get_home'), player.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))]);
  await player.waitForTimeout(200);
  assert.ok(await player.locator('.game[data-mark]').count()); ok('a background refresh doesn’t redraw an unchanged screen');

  // Coming back from Stripe with the Back button
  await player.evaluate(() => { document.querySelector('[data-act]').textContent = 'One moment…'; window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); });
  await player.locator('text=One moment').waitFor({ state: 'detached' }); ok('the Back button from Stripe shows a fresh page');

  // Running a game
  await goto(boss, '#/admin/games');
  await boss.click('a:has-text("Fri, Oct 16")');
  await boss.click('#add-me'); await see(boss, 'Unpaid'); await screen(boss, 'board');
  await boss.fill('input[name=loc]', 'North Field'); await boss.click('text=Save changes');
  await see(boss, 'North Field'); ok('the organizer adds themself and changes the place');
  await boss.click('[aria-label^="Options for Sam"]'); await screen(boss, 'person');
  await boss.keyboard.press('Escape'); assert.equal(await boss.locator('dialog').count(), 0);
  await boss.locator('[aria-label^="Options for Sam"]:focus').waitFor(); ok('Escape closes a pop-up and puts the keyboard back where it was');
  await boss.fill('input[name=loc]', 'Half typed');
  await boss.click('text=Reorder'); await boss.click('[aria-label="Move Olly Organizer up"]');
  await see(boss, '1. Olly Organizer'); assert.equal(await boss.inputValue('input[name=loc]'), 'Half typed'); await screen(boss, 'reorder'); await boss.click('text=Done'); ok('the organizer reorders the list');
  // Moving on while a slow page is still loading
  await boss.route('**/rpc/admin_board', async (r) => { await new Promise((x) => setTimeout(x, 400)); await r.continue(); });
  await boss.click('text=Reorder'); await goto(boss, '#/admin/message'); await boss.waitForTimeout(700);
  await see(boss, 'Message players'); await boss.unroute('**/rpc/admin_board');
  await boss.route('**/rpc/admin_members', async (r) => { await new Promise((x) => setTimeout(x, 500)); await r.continue(); });
  await goto(boss, '#/admin/members'); await goto(boss, '#/'); await boss.waitForTimeout(800);
  assert.equal(await boss.locator('#q').count(), 0); await see(boss, 'Friday Games'); await boss.unroute('**/rpc/admin_members');
  await goto(boss, '#/admin/message'); ok('a page that loads late doesn’t cover the one you moved on to');
  await boss.fill('textarea', 'Bring a dark shirt');
  await see(boss, 'Send to 2 players');
  let sends = 0; await boss.route('**/rpc/admin_message', async (r) => { sends++; await new Promise((x) => setTimeout(x, 200)); await r.continue(); });
  await boss.locator('#m button').dblclick();
  await see(boss, 'Sent to 2 players'); await screen(boss, 'message'); assert.equal(sends, 1); ok('a double tap sends one message'); ok('the organizer messages the players');
  await goto(boss, '#/admin/settings'); await boss.locator('text=Save club settings').waitFor(); await screen(boss, 'settings');
  await boss.click('text=Save Friday Games'); await see(boss, 'Saved'); ok('settings save');

  // Dropping out, then cancelling
  await player.goto(`${base}/?checkout=cancelled`); await see(player, "You didn't finish paying"); await player.click('text=drop out');
  await see(player, "You'll get your $8.05 back"); await screen(player, 'drop');
  await player.click('text=Yes, drop me'); await see(player, 'Sign up & pay $8.05'); ok('the player drops out');
  assert.equal(await player.locator("text=You didn't finish paying").count(), 0); ok('giving up a spot also ends the reminder to finish paying');
  await player.click('text=Sign up & pay $8.05'); await see(player, "you're in!");
  await goto(boss, '#/admin/games'); await boss.click('a:has-text("Fri, Oct 16")');
  await boss.click('[data-reorder]:has-text("Done")');   // left on from the reordering above
  await boss.click('.row-item:has-text("Sam Player") [data-person]'); await boss.click('text=Remove from this game'); await boss.click('text=Remove, no refund');
  await boss.locator('.row-item:has-text("Sam Player") [data-person]').waitFor({ state: 'detached' });
  await boss.click('summary:has-text("Dropped / removed")'); await boss.click('[data-refund]'); await screen(boss, 'refund');
  await boss.click('.modal button:has-text("Refund")'); await boss.locator('[data-refund]').waitFor({ state: 'detached' });
  await boss.click('summary:has-text("Dropped / removed")'); await see(boss, 'Refunding'); ok('the organizer refunds someone after removing them');
  await boss.click('#cancel-game'); await boss.click('text=bad weather');
  await see(boss, 'Cancelled'); ok('the organizer cancels the game');
  await player.reload(); await see(player, 'Game cancelled'); await see(player, 'Your payment is being returned'); await askLink(player); await screen(player, 'cancelled');
  for (const [state, says] of [['released', 'you weren\'t charged'], ['refunded', 'Your payment was refunded'], ['refund_failed', 'pay you back another way'], ['none', null]]) {
    await player.route('**/rpc/get_home', async (r) => {
      const res = await r.fetch(); const home = await res.json(); home.sections[0].views[0].my.pay_state = state; await r.fulfill({ response: res, json: home });
    });
    await Promise.all([player.waitForResponse('**/rpc/get_home'), player.reload()]);
    if (says) await see(player, says); else { await player.waitForTimeout(300); assert.equal(await player.locator('.status.off small').count(), 1); }
    await player.unrouteAll({ behavior: 'wait' });
  }
  ok('a cancelled game says what happens to the money, and nothing about money to someone who didn’t pay');
  // Dropped late: what happens to the money. An organizer can still fill the spot after sign-ups close, so nothing here is final.
  for (const [name, phase, my, says, never] of [
    ['pending', 'open', { status: 'dropped', pay_state: 'captured', late_drop_refund: 'pending' }, 'If someone takes your spot, you\'ll be refunded', 'haven\'t been refunded'],
    ['forfeited', 'closed', { status: 'dropped', pay_state: 'captured', late_drop_refund: 'forfeited' }, 'nobody has taken your spot, so you haven\'t been refunded', 'no refund'],
    ['refunded', 'closed', { status: 'dropped', pay_state: 'refunded', late_drop_refund: 'refunded' }, 'Sign-ups closed', 'after the deadline'],
    ['never-charged', 'closed', { status: 'dropped', pay_state: 'released', late_drop_refund: 'forfeited' }, 'Sign-ups closed', 'after the deadline'],
    // Back on the waitlist after a late drop: the first payment was kept, so "you weren't charged" would be wrong
    ['waited', 'closed', { status: 'waitlisted', pay_state: 'none', late_drop_refund: null, position: 1 }, 'You didn\'t get a spot this time', 'charged']]) {
    await player.route('**/rpc/get_home', async (r) => {
      const res = await r.fetch(); const home = await res.json(), v = home.sections[0].views[0];
      v.game.phase = phase; v.my = { ...v.my, ...my }; await r.fulfill({ response: res, json: home });
    });
    await Promise.all([player.waitForResponse('**/rpc/get_home'), player.reload()]);
    await see(player, says); assert.equal(await player.locator(`text=${never}`).count(), 0, name);
    await screen(player, `late-${name}`); await player.unrouteAll({ behavior: 'wait' });
  }
  // Dropping after sign-ups close: the pop-up doesn't rule out a refund either
  await player.route('**/rpc/get_home', async (r) => {
    const res = await r.fetch(); const home = await res.json(), v = home.sections[0].views[0];
    v.game.phase = 'closed'; v.game.drop_deadline_at = '2026-10-12T00:00:00Z'; v.my = { ...v.my, status: 'confirmed', pay_state: 'captured' }; await r.fulfill({ response: res, json: home });
  });
  await player.reload(); await player.click('text=drop out'); await see(player, 'only get a refund if the organizer still fills your spot');
  await player.click('.modal button:has-text("Keep my spot")'); await player.unrouteAll({ behavior: 'wait' });
  ok('someone who dropped late is told the truth about their money');
  // A waitlist offer: when to pay by, then the button the email names
  await player.route('**/rpc/get_home', async (r) => {
    const res = await r.fetch(); const home = await res.json(), v = home.sections[0].views[0];
    v.game.phase = 'open'; v.my = { ...v.my, status: 'offered', reserved_by: null, pay_state: 'none', offer_expires_at: new Date(new Date(home.server_now).getTime() + 90 * 60e3).toISOString() };
    await r.fulfill({ response: res, json: home });
  });
  await player.reload(); await see(player, 'Take my spot · $8.05'); await see(player, 'Pay by'); await screen(player, 'offer'); ok('an offered spot says the time to pay by and uses the same words as the email');
  await setNow('2026-10-13T04:00:00Z', player); await player.reload(); await see(player, '(clock paused overnight)');   // 11 PM
  assert.equal(await player.locator('.game .countdown').count(), 0); await setNow(MONDAY, player); ok('at night an offer says its clock is paused');
  await player.unrouteAll({ behavior: 'wait' }); await player.reload(); await see(player, 'Game cancelled');
  await goto(player, '#/motm'); await see(player, 'Most wins'); await screen(player, 'motm');
  await goto(boss, '#/admin/history'); await see(boss, 'Past games'); await screen(boss, 'admin-history');

  // Ideas for the app
  await goto(player, '#/'); await player.click('text=Got an idea for the app?');
  await player.fill('#it', 'Show the weather for Friday');
  await player.route('**/rpc/send_idea', (r) => r.abort('internetdisconnected'));
  await player.click('text=Send idea'); await see(player, "Couldn't connect");
  assert.equal(await player.inputValue('#it'), 'Show the weather for Friday'); await player.unroute('**/rpc/send_idea');
  await player.click('text=Send idea'); await see(player, 'Idea sent'); await screen(player, 'ideas');
  assert.equal(await player.inputValue('#it'), ''); assert.equal(await player.locator('text=Ideas from players').count(), 0);
  ok('a player sends an idea, and bad signal doesn’t lose what they typed');
  await boss.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await boss.route('**/rpc/admin_ideas', (r) => r.abort('internetdisconnected'));
  await goto(boss, '#/ideas'); await see(boss, "Couldn't connect"); await boss.locator('#it').waitFor();
  await boss.unroute('**/rpc/admin_ideas'); await boss.click('#retry'); await see(boss, 'Show the weather for Friday'); await screen(boss, 'ideas-organizer');
  await boss.click('#copy-ideas'); await see(boss, 'Copied');
  const copied = await boss.evaluate(() => navigator.clipboard.readText());
  assert.ok(copied.includes('- Player 1: "Show the weather for Friday"') && !copied.includes('Sam'));
  await boss.click('[data-idea]'); await boss.click('.modal button:has-text("Delete")'); await see(boss, 'Nothing yet');
  ok('the organizer reads, copies and deletes ideas');

  // A first load that fails late must not cover the page they moved on to
  await player.evaluate(() => localStorage.removeItem('fs_home'));
  let stalled = true;
  await player.route('**/rpc/get_home', async (r) => { if (!stalled) return r.continue(); stalled = false; await new Promise((x) => setTimeout(x, 900)); return r.abort('internetdisconnected'); });
  await goto(player, '#/'); await player.reload(); await player.waitForTimeout(200);
  await goto(player, '#/profile'); await player.fill('#n', '555 0100'); await player.waitForTimeout(1000);
  assert.equal(await player.inputValue('#n'), '555 0100'); ok('a load that fails late doesn’t wipe the page they are on');
  await player.unrouteAll({ behavior: 'wait' });

  // Signing out, with a second tab open
  const tab = await player.context().newPage(); await tab.goto(base); await see(tab, 'Sam Player');
  await goto(player, '#/profile'); await see(player, 'Sign out');
  await player.route('**/rpc/get_home', async (r) => { await new Promise((x) => setTimeout(x, 500)); await r.continue(); });
  await player.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await player.click('text=Sign out'); await see(player, 'Send my code');
  assert.equal(await player.evaluate(() => localStorage.getItem('fs_session')), null); ok('signing out');
  await player.waitForTimeout(800); await see(player, 'Send my code');
  assert.equal(await player.evaluate(() => localStorage.getItem('fs_home')), null); await see(tab, 'Send my code'); ok('nothing about the club stays on the phone after signing out, and other tabs sign out too');
  await boss.setViewportSize({ width: 1280, height: 800 });
  await goto(boss, '#/'); await see(boss, 'Game cancelled'); await screen(boss, 'computer'); await goto(boss, '#/admin/games'); await see(boss, 'Add weekly games'); await screen(boss, 'computer-organizer');
  // A sign-in link for someone else, opened on this phone, never shows the last person's screen
  const bossSession = await boss.evaluate(() => JSON.parse(localStorage.fs_session));
  await boss.addInitScript(() => { delete AbortSignal.timeout; });      // iPhones on iOS 15 don't have it
  await boss.route('**/rpc/get_home', async (r) => { await new Promise((x) => setTimeout(x, 500)); await r.continue(); });
  await boss.goto('about:blank'); await boss.goto(`${base}/#access_token=${bossSession.access_token}&refresh_token=r&expires_in=3600`);
  await boss.waitForTimeout(150);
  assert.equal(await boss.locator('.game').count(), 0); await see(boss, 'Friday Games'); ok('a sign-in link starts clean, and older iPhones can use the app');

  // Privacy page, a new waiver, and deleting someone
  await player.click('a[href="/privacy"]'); await see(player, 'Payments and refunds'); await screen(player, 'privacy');
  await player.click('text=Back'); await see(player, 'Send my code'); ok('the privacy and contact page opens without signing in');
  await sql(`update profiles set waiver_version = 1 where email = 'player@example.com'`);
  await player.fill('#email', 'player@example.com'); await player.click('text=Send my code'); await player.fill('#code', '123456'); await player.click('button:has-text("Sign in")');
  await see(player, 'Our waiver has changed'); await see(player, 'I am 18 or older'); await screen(player, 'new-waiver');
  await player.check('#w'); await player.click('button:has-text("Continue")'); await see(player, 'Friday Games'); ok('a member accepts a new waiver and carries on');
  await goto(boss, '#/admin/members');
  await boss.locator('.person', { hasText: 'player@example.com' }).locator('text=Manage').click();
  await boss.click('text=Delete for good'); await see(boss, 'kept for 3 years'); await screen(boss, 'delete');
  await boss.click('.modal button:has-text("Delete for good")');
  await see(boss, 'locked out now'); await see(boss, 'Being deleted'); ok('someone who was just refunded is locked out until it is settled');
  sql(`update registrations set pay_state = 'refunded'; update stripe_tasks set status = 'done'; update outbox set status = 'sent'; select finish_deletions()`);
  await player.reload(); await see(player, 'Send my code'); ok('a phone signed in to a deleted account goes back to the sign-in screen');
  assert.deepEqual(problems, []); ok('no errors in the browser on any screen, and every screen fits a phone');
  console.log(`\n${passed} browser checks passed`);
} catch (e) {
  console.error('FAILED', e.message, problems); process.exitCode = 1;
  for (const p of browser.contexts().flatMap((c) => c.pages())) console.error('Screen at the time:', (await p.locator('#app').innerText().catch(() => '?')).slice(0, 400));
} finally { await browser.close(); server.kill(); }
