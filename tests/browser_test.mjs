// Uses the app in a real browser, on a phone-sized screen. Run with: bash tests/browser.sh
// Set SHOTS=<folder> to also save a picture of each screen.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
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
async function person(email, link = base) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: process.env.SHOTS ? 2 : 1 });
  await ctx.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  await page.clock.setSystemTime(new Date('2026-10-11T19:00:00Z'));
  page.on('pageerror', (e) => problems.push(`${email}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/ERR_INTERNET_DISCONNECTED|ERR_FAILED|status of (400|422|500)/.test(m.text())) problems.push(`${email}: ${m.text()} ${m.location().url}`); });
  await page.goto(link);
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
  // Inviting and joining
  const boss = await person('organizer@example.com');
  await boss.fill('#n', 'Olly Organizer');
  await boss.check('#w');
  await boss.click('button:has-text("Continue")');
  await see(boss, 'Friday Games');
  await goto(boss, '#/admin/members');
  await boss.fill('#nums', 'Sam Player (312) 555-0142\n312-555-0143, Pat Lee\nnot a number');
  await boss.click('text=Make the links');
  await see(boss, 'Invited, not joined yet (2)'); await see(boss, 'look like a mobile number');
  assert.equal(await boss.inputValue('#nums'), 'not a number');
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
  await stranger.goto(`${base}/#/join/00000000000000000000`); await stranger.reload();
  await see(stranger, 'This invitation doesn\'t work'); ok('a made-up link is turned away');

  const player = await person('player@example.com', link);
  await see(player, 'Last step'); assert.ok(!player.url().includes('join'));
  await player.fill('#n', 'Half typed'); await player.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await player.waitForTimeout(400);
  assert.equal(await player.inputValue('#n'), 'Half typed'); ok('switching apps while joining keeps what was typed');
  await player.fill('#p', '312 555 0143'); await player.fill('#n', 'Sam Player'); await player.check('#w');
  await player.click('button:has-text("Join")');
  await see(player, 'isn\'t the number'); await screen(player, 'join'); ok('the link needs the number it was sent to');
  await player.fill('#p', '(312) 555-0142'); await player.click('button:has-text("Join")');
  await see(player, 'Almost there');
  await screen(player, 'pending'); ok('the new player sees they are waiting');

  await stranger.goto(link); await stranger.reload();
  await see(stranger, 'This link has been used'); await screen(stranger, 'used-link'); ok('a forwarded link is dead once used');

  await goto(boss, '#/'); await boss.reload(); await see(boss, '1 membership request');
  await goto(boss, '#/admin/members');
  await see(boss, '✓ Typed the invited number'); await see(boss, '(312) 555-0142');
  await screen(boss, 'members');
  await boss.click('button:has-text("Approve")');
  await see(boss, 'No requests waiting'); ok('the organizer sees the number, checks it is the one they invited, and approves');

  // Changing a name and a number
  await player.reload(); await see(player, 'Friday Games'); await goto(player, '#/profile');
  await player.locator('#p[readonly]').waitFor();
  await player.fill('#n', 'splayer'); await player.click('button:has-text("Save")'); await see(player, 'splayer'); ok('a player changes their name whenever they like');
  await boss.reload(); await see(boss, 'Invited as'); await screen(boss, 'renamed'); ok('the organizer still sees who was invited');
  await boss.locator('.person', { hasText: 'splayer' }).locator('text=Manage').click();
  await boss.click('text=Change mobile number'); await boss.fill('#np', '312 555 0199'); await boss.click('.modal button:has-text("Save")');
  await see(boss, '(312) 555-0199'); ok('the organizer changes a member’s number');

  // Scheduling
  await goto(boss, '#/admin/games');
  await boss.click('#add-weekly');
  await boss.fill('input[name=first]', '2026-10-16'); await boss.fill('input[name=last]', '2026-10-30');
  await screen(boss, 'add-games');
  await boss.click('.modal button:has-text("Add")');
  await see(boss, 'Fri, Oct 30'); await screen(boss, 'games'); ok('the organizer adds weekly games');

  // Signing up and paying
  await setNow(MONDAY, player, boss);
  await player.reload();
  await see(player, 'Sign up & pay $8.05'); await screen(player, 'home-open');
  await player.click('summary:has-text("Upcoming")');
  await player.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await player.waitForTimeout(400);
  assert.ok(await player.locator('details[open]').count()); ok('the list of upcoming games stays open when the page refreshes itself');
  await player.click('text=Sign up & pay $8.05');
  await see(player, "you're in!"); await see(player, 'Card on hold for $8.05'); await screen(player, 'home-in');
  assert.equal(new URL(player.url()).search, ''); ok('the player signs up, pays and sees they are in');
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

  // Coming back from Stripe with the Back button
  await player.evaluate(() => { document.querySelector('[data-act]').textContent = 'One moment…'; window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); });
  await player.locator('text=One moment').waitFor({ state: 'detached' }); ok('the Back button from Stripe shows a fresh page');

  // Running a game
  await goto(boss, '#/admin/games');
  await boss.click('a:has-text("Fri, Oct 16")');
  await boss.click('#add-me'); await see(boss, 'Unpaid'); await screen(boss, 'board');
  await boss.fill('input[name=loc]', 'North Field'); await boss.click('text=Save changes');
  await see(boss, 'North Field'); ok('the organizer adds themself and changes the place');
  await goto(boss, '#/admin/message');
  await boss.fill('textarea', 'Bring a dark shirt'); await boss.click('button:has-text("Send")');
  await see(boss, 'Sent to 2 player(s)'); await screen(boss, 'message'); ok('the organizer messages the players');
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

  // Signing out
  await goto(player, '#/profile'); await player.click('text=Sign out'); await see(player, 'Send my code');
  assert.equal(await player.evaluate(() => localStorage.getItem('fs_session')), null); ok('signing out');
  assert.deepEqual(problems, []); ok('no errors in the browser on any screen, and every screen fits a phone');
  console.log(`\n${passed} browser checks passed`);
} catch (e) {
  console.error('FAILED', e.message, problems); process.exitCode = 1;
  for (const p of browser.contexts().flatMap((c) => c.pages())) console.error('Screen at the time:', (await p.locator('#app').innerText().catch(() => '?')).slice(0, 400));
} finally { await browser.close(); server.kill(); }
