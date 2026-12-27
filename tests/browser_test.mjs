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
async function person(email) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: process.env.SHOTS ? 2 : 1 });
  await ctx.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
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
  await player.click('text=Sign up & pay $8.05'); await see(player, "you're in!");
  await goto(boss, '#/admin/games'); await boss.click('a:has-text("Fri, Oct 16")');
  await boss.click('[data-paid="1"]'); await boss.click('text=Remove, no refund');
  await boss.locator('[data-paid="1"]').waitFor({ state: 'detached' });
  await boss.click('summary:has-text("Dropped / removed")'); await boss.click('[data-refund]'); await screen(boss, 'refund');
  await boss.click('.modal button:has-text("Refund")'); await boss.locator('[data-refund]').waitFor({ state: 'detached' });
  await boss.click('summary:has-text("Dropped / removed")'); await see(boss, 'Refunding'); ok('the organizer refunds someone after removing them');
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
