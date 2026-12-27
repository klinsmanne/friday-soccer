// Security checks for the server (run: node --import ./tests/cf-stub.mjs tests/security_test.mjs)
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isPushEndpoint, sendPing, generateVapidKeys } from '../src/push.js';
import { sessionAllowed } from '../src/supa.js';

let passed = 0;
const ok = (name) => { passed++; console.log('ok -', name); };
const jwt = (claims) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;

for (const u of ['https://fcm.googleapis.com/fcm/send/x', 'https://web.push.apple.com/x', 'https://updates.push.services.mozilla.com/wpush/v2/x',
  'https://wns2-by3p.notify.windows.com/w/?token=x']) assert.equal(isPushEndpoint(u), true, u);
ok('real push services accepted');
for (const u of ['https://attacker.example/x', 'http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.attacker.example/x',
  'https://fcm.googleapis.com@attacker.example/x', 'https://evilpush.apple.com/x', 'https://fcm.googleapis.com:8443/x', '', null]) assert.equal(isPushEndpoint(u), false, String(u));
ok('other addresses refused');

const calls = [];
let boom = false;
globalThis.fetch = async (url, init = {}) => {
  url = String(url); calls.push({ url, init });
  const j = (o, s = 200) => new Response(JSON.stringify(o), { status: s });
  if (url.endsWith('/auth/v1/user')) return j({ id: 'u1' });
  if (boom) return j({ message: 'secret internal detail' }, 500);
  if (url.includes('/rpc/take_')) return j([]);
  return j(null);
};
const k = await generateVapidKeys();
assert.equal(await sendPing('https://attacker.example/x', k.publicKey, k.privateJwk, 'mailto:a@b.c'), 'gone');
assert.equal(calls.length, 0); ok('server never contacts an unknown push address');
await sendPing('https://web.push.apple.com/x', k.publicKey, k.privateJwk, 'mailto:a@b.c');
assert.ok(calls[0].init.signal); ok('push requests have a time limit');

assert.equal(sessionAllowed(jwt({ amr: [{ method: 'otp', timestamp: 1 }] })), true);
assert.equal(sessionAllowed(jwt({ amr: [{ method: 'password', timestamp: 1 }] })), false);
assert.equal(sessionAllowed(jwt({ is_anonymous: true })), false);
assert.equal(sessionAllowed('junk'), false); ok('only emailed-code sessions accepted');

const { default: worker } = await import('../src/worker.js');
const env = { SUPABASE_URL: 'https://db.example', SUPABASE_ANON_KEY: 'pk', SUPABASE_SERVICE_KEY: 'sb_secret_x', SITE_URL: 'https://soccer.example' };
const auth = { Authorization: `Bearer ${jwt({ amr: [{ method: 'otp' }] })}` };
let ticks = 0;
const ctx = { waitUntil() { ticks++; } };
const post = (path, headers = {}, body = '{}') => worker.fetch(new Request('https://soccer.example' + path, { method: 'POST', headers, body }), env, ctx);

for (let i = 0; i < 5; i++) assert.equal((await post('/api/kick', auth)).status, 200);
assert.equal(ticks, 1); ok('repeated refresh requests from one person run the work once');
boom = true;
const r = await post('/api/checkout', auth, '{"game_id":1}');
assert.equal(r.status, 500); assert.ok(!(await r.text()).includes('secret internal')); ok('internal errors are not shown to visitors');
const before = calls.length;
const h = await worker.fetch(new Request('https://soccer.example/api/health'), env, ctx);
const text = await h.text();
assert.ok(!text.includes('secret internal') && !text.includes('sb_secret')); ok('status page shows no error details or keys');
const after = calls.length;
await worker.fetch(new Request('https://soccer.example/api/health'), env, ctx);
assert.ok(after > before); assert.equal(calls.length, after); ok('status page is cached briefly');

const headers = await readFile(new URL('../public/_headers', import.meta.url), 'utf8');
assert.match(headers, /frame-ancestors 'none'/); assert.match(headers, /script-src 'self';/); ok('page protection headers present');
const cfg = await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
assert.ok(headers.includes(/"SUPABASE_URL": "([^"]+)"/.exec(cfg)[1])); ok('page is allowed to reach the configured database');
console.log(`\n${passed} security checks passed`);
