// Opens the app the way a mid-range phone on 4G would and fails if it is slower than docs/product-principles.md allows.
// The download limit keeps it that way as the app grows; it is ours, not in that file. The network and processor are slowed down by the browser. Each number is the middle one of three tries.
// Run with: bash tests/speed.sh
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');
const [, , DB, PORT] = process.argv;
const base = `http://localhost:${PORT}`;
const LIMITS = { 'main content visible (ms)': 2500, 'longest tap response (ms)': 200, 'layout shift': 0.1, 'first download (KB)': 180 };

const sql = (q) => execFileSync('psql', ['-h', process.env.PGHOST || '/tmp/pg', '-U', 'postgres', '-X', '-q', '-t', '-A', '-d', DB, '-c', q]).toString().trim();
const server = spawn('node', ['tests/devserver.mjs', DB, PORT], { env: { ...process.env, FAKE_NOW: '2026-10-12T19:05:00Z' }, stdio: 'ignore' });
process.on('exit', () => server.kill());
for (let i = 0; i < 50; i++) { try { await fetch(base); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }

const browser = await chromium.launch();
const middle = (list) => list.sort((a, b) => a - b)[Math.floor(list.length / 2)];

async function once(session) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  if (session) await ctx.addInitScript((s) => localStorage.setItem('fs_session', s), session);
  const page = await ctx.newPage();
  page.setDefaultTimeout(15000);
  const cdp = await ctx.newCDPSession(page);
  let bytes = 0;
  await cdp.send('Network.enable');
  cdp.on('Network.loadingFinished', (e) => { bytes += e.encodedDataLength; });
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 750e3 / 8 });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await page.addInitScript(() => {
    window.__m = { lcp: 0, cls: 0, tap: 0 };
    new PerformanceObserver((l) => { for (const e of l.getEntries()) __m.lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true });
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) __m.cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.interactionId) __m.tap = Math.max(__m.tap, e.duration); }).observe({ type: 'event', durationThreshold: 16, buffered: true });
  });
  await page.goto(base);
  await page.locator(session ? 'text=Friday Games' : '#email').first().waitFor();
  await page.waitForTimeout(700);
  const { lcp, cls } = await page.evaluate(() => __m);
  const first = bytes;
  // The first tap ends the measurement of main content, so taps come after it.
  if (session) for (const tab of await page.locator('#tabbar a').all()) { await tab.click(); await page.waitForTimeout(500); }
  await page.waitForTimeout(300);
  const tap = await page.evaluate(() => __m.tap);
  await ctx.close();
  return { 'main content visible (ms)': Math.round(lcp), 'longest tap response (ms)': tap, 'layout shift': Math.round(cls * 1000) / 1000, 'first download (KB)': Math.round(first / 1024) };
}

try {
  // A member who has used the app before, signed in, with a game open for sign-up
  const id = sql(`insert into auth.users (email) values ('organizer@example.com') returning id`);
  sql(`set request.jwt.claim.sub = '${id}'; select save_profile('Olly Organizer', null, true, null, (current_waiver()->>'version')::int)`);
  const session = JSON.stringify({ access_token: `dev:${id}`, refresh_token: id, expires_at: 4102444800 });
  let slow = 0;
  for (const [who, s] of [['signing in', null], ['a member opening the app', session]]) {
    const tries = [await once(s), await once(s), await once(s)];
    for (const [name, limit] of Object.entries(LIMITS)) {
      const got = middle(tries.map((t) => t[name]));
      const measured = got > 0 || name === 'layout shift';      // 0 ms means the browser reported nothing, which is not a pass
      if (name.startsWith('longest') && !s) continue;           // the sign-in page has nothing to tap that takes work
      const good = measured && got <= limit;
      if (!good) slow++;
      console.log(`${good ? 'ok' : measured ? 'TOO SLOW' : 'NOT MEASURED'} - ${who}: ${name} ${got}, limit ${limit}`);
    }
  }
  if (slow) process.exitCode = 1;
} catch (e) { console.error('FAILED', e.message); process.exitCode = 1; }
finally { await browser.close(); server.kill(); }
