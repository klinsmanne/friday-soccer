// Uses the app in a real browser, on a phone-sized screen. Run with: bash tests/browser.sh
// Set SHOTS=<folder> to also save a picture of each screen.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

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
async function person(email) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: process.env.SHOTS ? 2 : 1 });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  await page.clock.setSystemTime(new Date('2026-10-11T19:00:00Z'));
  page.on('pageerror', (e) => problems.push(`${email}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/ERR_INTERNET_DISCONNECTED|ERR_FAILED|status of 400/.test(m.text())) problems.push(`${email}: ${m.text()} ${m.location().url}`); });
  await page.goto(base);
  await page.fill('#email', email);
  await page.click('text=Send my code');
  await page.fill('#code', '123456');
  await page.click('button:has-text("Sign in")');
  return page;
}
const see = (page, text) => page.locator(`text=${text}`).first().waitFor();
async function screen(page, name) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(wide <= 0, `${name} is ${wide}px wider than the phone`);
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `${name}.png`), fullPage: true });
}
const goto = async (page, hash) => { await page.evaluate((h) => { location.hash = h; }, hash); };
const setNow = async (iso, ...pages) => { await fetch(`${base}/__time?t=${encodeURIComponent(iso)}`); for (const p of pages) await p.clock.setSystemTime(new Date(iso)); };

try {
  // Joining
  const player = await person('player@example.com');
  await player.fill('#n', 'Sam Player');
  await player.check('input[value=friday]');
  await player.check('#w');
  await Promise.all([player.waitForResponse('**/rpc/get_home'), player.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))]);
  await player.waitForTimeout(200);
  assert.equal(await player.inputValue('#n'), 'Sam Player'); ok('switching apps doesn’t wipe the join form');
  await screen(player, 'join');
  await player.click('text=Send my request');
  await see(player, 'Almost there');
  await screen(player, 'pending'); ok('a new player asks to join and sees they are waiting');

  const boss = await person('organizer@example.com');
  await boss.fill('#n', 'Olly Organizer');
  await boss.check('#w');
  await boss.click('button:has-text("Continue")');
  await see(boss, '1 membership request');
  await goto(boss, '#/admin/members');
  await screen(boss, 'members');
  await boss.click('button:has-text("Approve")');
  await see(boss, 'No requests waiting'); ok('the organizer approves them');

  // Scheduling
  await goto(boss, '#/admin/games');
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
  await goto(player, '#/history');
  await see(player, 'Signed up'); await see(player, 'Card hold'); await screen(player, 'history'); ok('history says "Signed up" until the game is played');

  // Losing the connection
  await player.evaluate(() => { const s = JSON.parse(localStorage.fs_session); s.expires_at = 1; localStorage.fs_session = JSON.stringify(s); });
  await player.route('**/auth/v1/token*', (r) => r.abort('internetdisconnected'));
  await player.goto(base); await see(player, 'Check your internet connection'); await screen(player, 'offline');
  assert.ok(await player.evaluate(() => JSON.parse(localStorage.fs_session))); ok('a lost connection doesn’t sign the player out');
  await player.evaluate(() => { const s = JSON.parse(localStorage.fs_session); s.expires_at = 4e9; localStorage.fs_session = JSON.stringify(s); });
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
  await player.unroute('**/rpc/get_home');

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
  await player.unroute('**/rpc/get_home'); await player.unroute('**/rpc/motm_vote');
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
  await goto(player, '#/'); await player.click('text=drop out');
  await see(player, "You'll get your $8.05 back"); await screen(player, 'drop');
  await player.click('text=Yes, drop me'); await see(player, 'Sign up & pay $8.05'); ok('the player drops out');
  await goto(boss, '#/admin/games'); await boss.click('a:has-text("Fri, Oct 16")');
  await boss.click('#cancel-game'); await boss.click('text=bad weather');
  await see(boss, 'Cancelled'); ok('the organizer cancels the game');
  await player.reload(); await see(player, 'Game cancelled'); await screen(player, 'cancelled');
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
  await goto(player, '#/profile'); await player.fill('#p', '555 0100'); await player.waitForTimeout(1000);
  assert.equal(await player.inputValue('#p'), '555 0100'); ok('a load that fails late doesn’t wipe the page they are on');
  await player.unroute('**/rpc/get_home');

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
  assert.deepEqual(problems, []); ok('no errors in the browser on any screen, and every screen fits a phone');
  console.log(`\n${passed} browser checks passed`);
} catch (e) {
  console.error('FAILED', e.message, problems); process.exitCode = 1;
  for (const p of browser.contexts().flatMap((c) => c.pages())) console.error('Screen at the time:', (await p.locator('#app').innerText().catch(() => '?')).slice(0, 400));
} finally { await browser.close(); server.kill(); }
