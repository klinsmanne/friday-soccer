// Hides scripts in every text people can type and opens every screen. Nothing may run. Run by tests/attacks.sh.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { openDb } from './lib/psql.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const [, , DB, PORT] = process.argv;
const now = '2026-10-13T20:00:00Z';
const db = openDb(DB);
await db.sql(`set test.now = '${now}'`);
await db.sql(`update profiles set full_name = '"><img src=x onerror=window.PWN=1>', phone = '<svg onload=window.PWN=1>'`);
await db.sql(`update categories set name = '<b onclick=window.PWN=1>Fri', location = '"><script>window.PWN=1</script>'`);
await db.sql(`update memberships set status = 'pending' where user_id = (select id from profiles where email = 'p5@example.com')`);
await db.sql(`select make_game('friday', '2026-10-09'), make_game('friday', '2026-10-23')`);
await db.sql(`update games set cancelled_at = clock(), cancel_reason = '<img src=x onerror=window.PWN=1>' where kickoff_at > '2026-10-20'`);
await db.sql(`update games set motm_state = 'closed' where kickoff_at < '2026-10-12'`);
await db.sql(`insert into motm_winners (game_id, user_id, votes) select g.id, p.id, 1 from games g, profiles p where g.motm_state = 'closed' and p.email = 'p2@example.com'`);
await db.sql(`insert into ideas (user_id, body) select id, '<img src=x onerror=window.PWN=1>' from profiles where email = 'p2@example.com'`);
db.close();

const server = spawn('node', ['tests/devserver.mjs', DB, PORT], { env: { ...process.env, FAKE_NOW: now }, stdio: 'ignore' });
process.on('exit', () => server.kill());
const base = `http://localhost:${PORT}`;
for (let i = 0; i < 50; i++) { try { await fetch(base); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
const browser = await chromium.launch();
const page = await browser.newPage();
page.setDefaultTimeout(8000);
await page.route(/^https?:\/\/(?!localhost)/, (r) => r.abort());
let screens = 0;
async function clean(name) {
  const found = await page.evaluate(() => ({ ran: window.PWN || 0,
    planted: document.querySelectorAll('img[src="x"], svg[onload], [onclick], [onerror], #app script, #modal-root script').length }));
  assert.deepEqual(found, { ran: 0, planted: 0 }, `typed text became part of the page on: ${name}`);
  screens++;
}
await page.goto(base);
await page.fill('#email', 'organizer@example.com'); await page.click('text=Send my code');
await page.fill('#code', '123456'); await page.click('button:has-text("Sign in")');
await page.waitForSelector('#tabbar a'); await clean('home');
assert.ok((await page.innerText('#app')).includes('onerror')); // the attack text is there, shown as plain text
for (const h of ['/admin/games', '/admin/game/1', '/admin/members', '/admin/message', '/admin/settings', '/admin/history', '/motm', '/history', '/profile', '/ideas']) {
  await page.evaluate((x) => { location.hash = '#' + x; }, h);
  await page.waitForTimeout(300); await page.waitForFunction(() => !document.querySelector('.spinner'));
  await clean(h);
  const opener = { '/admin/game/1': '[data-person]', '/admin/members': '[data-more]' }[h];
  if (opener) { await page.click(opener); await page.waitForSelector('.modal'); await clean(`${h} pop-up`); await page.click('.modal .stack button:last-child'); }
}
await browser.close(); server.kill();
console.log(`ok - scripts hidden in typed text never ran on ${screens} screens`);
