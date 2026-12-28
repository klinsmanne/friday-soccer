// Server tests (run: node --import ./tests/cf-stub.mjs tests/server_test.mjs)
import assert from 'node:assert/strict';
import { verifyWebhook, stripeMode } from '../src/stripe.js';
import { generateVapidKeys, vapidAuthHeader } from '../src/push.js';
import { sendEmails, makeReplyReader, buildMessage, emailHtml } from '../src/mail.js';

const b64 = (x) => Buffer.from(x).toString('base64');
let passed = 0;
const ok = (name) => { passed++; console.log('ok -', name); };

// --- Stripe webhook signatures ---
{
  const secret = 'whsec_test123';
  const payload = '{"id":"evt_1"}';
  const t = 1760000000;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = Buffer.from(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${payload}`))).toString('hex');
  assert.equal(await verifyWebhook(payload, `t=${t},v1=${mac}`, secret, 300, t + 10), true); ok('genuine Stripe message accepted');
  assert.equal(await verifyWebhook(payload + ' ', `t=${t},v1=${mac}`, secret, 300, t + 10), false); ok('tampered message rejected');
  assert.equal(await verifyWebhook(payload, `t=${t},v1=${mac}`, 'whsec_other', 300, t + 10), false); ok('wrong secret rejected');
  assert.equal(await verifyWebhook(payload, `t=${t},v1=${mac}`, secret, 300, t + 1000), false); ok('old (replayed) message rejected');
}

// --- Push (VAPID) signatures verify with the public key ---
{
  const k = await generateVapidKeys();
  const h = await vapidAuthHeader('https://web.push.apple.com/abc', k.publicKey, k.privateJwk, 'mailto:a@b.c', 1760000000);
  const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(h);
  assert.ok(m);
  const claims = JSON.parse(Buffer.from(m[2], 'base64url').toString());
  assert.equal(claims.aud, 'https://web.push.apple.com');
  assert.equal(claims.sub, 'mailto:a@b.c');
  const pub = await crypto.subtle.importKey('raw', Buffer.from(m[4], 'base64url'), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const valid = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, Buffer.from(m[3], 'base64url'), new TextEncoder().encode(`${m[1]}.${m[2]}`));
  assert.equal(valid, true); ok('push authorization is validly signed');
  assert.equal(Buffer.from(m[4], 'base64url').length, 65); ok('push public key has the right format');
}

// --- Email: talk to a fake Gmail server ---
function fakeSmtp(script) {
  // script: function(line) -> reply string; records everything written
  const written = [];
  let pending = ['220 smtp.gmail.com ESMTP ready\r\n'];
  let waiters = [];
  const push = (s) => { if (waiters.length) waiters.shift()({ value: new TextEncoder().encode(s), done: false }); else pending.push(s); };
  let inData = false, dataBuf = '', answer = '';
  return {
    written,
    connect(addr, opts) {
      assert.equal(addr.hostname, 'smtp.gmail.com'); assert.equal(addr.port, 465); assert.equal(opts.secureTransport, 'on');
      return {
        writable: { getWriter: () => ({ write: async (bytes) => {
          const s = new TextDecoder().decode(bytes);
          if (inData) {
            dataBuf += s;
            if (dataBuf.endsWith('\r\n.\r\n')) { written.push({ data: dataBuf }); inData = false; dataBuf = ''; push(`${answer}\r\n`); }
            return;
          }
          const line = s.replace(/\r\n$/, '');
          written.push(line);
          const reply = script(line);
          if (reply && reply.startsWith('354')) { inData = true; answer = reply.slice(4) || '250 2.0.0 OK queued'; push('354 Go ahead\r\n'); return; }
          if (reply) push(reply + '\r\n');
        } }) },
        readable: { getReader: () => ({ read: () => pending.length
          ? Promise.resolve({ value: new TextEncoder().encode(pending.shift()), done: false })
          : new Promise((r) => waiters.push(r)) }) },
        close: async () => {},
      };
    },
  };
}
{
  const smtp = fakeSmtp((line) => {
    if (line.startsWith('EHLO')) return '250-smtp.gmail.com at your service\r\n250-AUTH LOGIN PLAIN\r\n250 SMTPUTF8';
    if (line === 'AUTH LOGIN') return '334 VXNlcm5hbWU6';
    if (line === Buffer.from('club@example.com').toString('base64')) return '334 UGFzc3dvcmQ6';
    if (line === Buffer.from('abcdefghijklmnop').toString('base64')) return '235 2.7.0 Accepted';
    if (line.startsWith('MAIL FROM')) return '250 OK';
    if (line === 'RCPT TO:<bad@example.com>') return '550 No such user';
    if (line.startsWith('RCPT TO')) return '250 OK';
    if (line === 'RSET') return '250 OK';
    if (line === 'DATA') return '354';
    if (line === 'QUIT') return '221 bye';
    return '500 what';
  });
  const env = { GMAIL_USER: 'club@example.com', GMAIL_APP_PASSWORD: 'abcd efgh ijkl mnop' };
  const res = await sendEmails(env, smtp.connect, [
    { to: 'a@example.com', subject: 'You\'re in! ✓', text: 'Line one\n.\nSee you Friday ⚽' },
    { to: 'bad@example.com', subject: 'x', text: 'y' },
    { to: 'c@example.com', subject: 'Sign-ups are open', text: 'Go' },
  ]);
  assert.deepEqual(res.map((r) => r.ok), [true, false, true]); ok('emails sent; a bad address does not block the others');
  const data = smtp.written.find((w) => w.data).data;
  const body = data.split('\r\n\r\n')[1].replace(/\r\n\.\r\n$/, '').replace(/\r\n/g, '');
  assert.equal(Buffer.from(body, 'base64').toString(), 'Line one\n.\nSee you Friday ⚽'); ok('email text (with emoji and a lone dot) arrives intact');
  assert.match(data, /Subject: =\?UTF-8\?B\?/); ok('subject encoded for emoji');
  const bad = await sendEmails({ GMAIL_USER: 'x', GMAIL_APP_PASSWORD: '' }, smtp.connect, [{ to: 'a', subject: 'b', text: 'c' }]);
  assert.equal(bad[0].notConfigured, true); ok('no crash when email is not set up yet');
}

// --- One refused email must not hold up the rest ---
{
  let n = 0;
  const smtp = fakeSmtp((l) => l.startsWith('EHLO') ? '250 ok' : l === 'AUTH LOGIN' ? '334 x' : l === 'DATA' ? (n++ ? '354' : '354 550 5.7.1 refused')
    : /^(MAIL|RCPT)/.test(l) ? '250 ok' : l === 'QUIT' ? '221 bye' : l === b64('p') ? '235 ok' : '334 x');
  const res = await sendEmails({ GMAIL_USER: 'u@x.com', GMAIL_APP_PASSWORD: 'p' }, smtp.connect, ['a', 'b', 'c'].map((x) => ({ to: `${x}@x.com`, subject: 's', text: 't' })));
  assert.deepEqual(res.map((r) => r.ok), [false, true, true]); ok('email: one refused message does not stop the others');
}

// --- Emails: plain text and a designed version, with typed text kept as text ---
{
  const html = emailHtml({ name: '<img src=x>', title: 'A & B', body: 'Line 1\n<script>x</script>', button: 'Sign up', url: 'https://soccer.example' });
  assert.ok(!/<img|<script/.test(html) && html.includes('Line 1<br>&lt;script&gt;')); ok('email: typed text stays text');
  const raw = buildMessage({ from: 'a@x.com', fromName: 'Midwest FC', to: 'p@x.com', subject: 'Hi', text: 'plain ⚽', html });
  const edge = /boundary="([^"]+)"/.exec(raw)[1];
  const parts = raw.split(`--${edge}`).slice(1, 3).map((p) => Buffer.from(p.split('\r\n\r\n')[1], 'base64').toString());
  assert.deepEqual(parts, ['plain ⚽', html]); assert.ok(raw.endsWith(`--${edge}--`)); ok('email: both versions arrive whole');
  assert.ok(raw.split('\r\n').every((l) => l.length <= 998 && !l.startsWith('.')));
}

// --- Worker: sign-up creates a correct Stripe checkout ---
{
  // Shaped like a real Supabase token from an emailed code.
  const goodToken = `h.${Buffer.from(JSON.stringify({ sub: 'u1', amr: [{ method: 'otp' }] })).toString('base64url')}.s`;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    url = String(url);
    calls.push({ url, init });
    const j = (o, s = 200) => new Response(JSON.stringify(o), { status: s });
    if (url.endsWith('/auth/v1/user')) return init.headers.Authorization === `Bearer ${goodToken}` ? j({ id: 'u1' }) : j({}, 401);
    if (url.endsWith('/rpc/claim_spot')) return j({ action: 'pay', registration_id: 42, amount_cents: 805, email: 'p@x.com',
      description: 'Friday Soccer — Friday, October 16, 10:00 PM at Ackerman Soccer', capture: 'manual', checkout_session_id: null });
    if (url.endsWith('/v1/checkout/sessions')) return j({ id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' });
    if (url.endsWith('/rpc/attach_checkout')) return j(true);
    return j({ error: 'unexpected ' + url }, 500);
  };
  const { default: worker } = await import('../src/worker.js');
  const env = { SUPABASE_URL: 'https://db.example', SUPABASE_ANON_KEY: 'pk', SUPABASE_SERVICE_KEY: 'sb_secret_x',
                STRIPE_SECRET_KEY: 'sk_test_x', SITE_URL: 'https://soccer.example/' };
  const ctx = { waitUntil() {} };
  const cal = (q) => worker.fetch(new Request(`https://soccer.example/api/calendar?${q}`), env, ctx);
  const t0 = Math.floor(Date.now() / 1000 / 3600) * 3600 + 86400;
  const file = await cal(`start=${t0}&end=${t0 + 5400}&title=<b>x&location=evil`);
  const ics = await file.text();
  assert.match(file.headers.get('Content-Type'), /^text\/calendar/);
  assert.match(ics, /^BEGIN:VCALENDAR\r\n/); assert.ok(!/evil|<b>/.test(ics)); ok('calendar file: only the times come from the link');
  for (const q of ['', 'start=1&end=2', `start=${t0}&end=${t0}`, `start=${t0}&end=${t0 + 99999}`, `start=${t0}%0D%0AX:1&end=${t0 + 60}`]) assert.equal((await cal(q)).status, 404);
  ok('calendar file: odd links are refused');
  let r = await worker.fetch(new Request('https://soccer.example/api/checkout', { method: 'POST' }), env, ctx);
  assert.equal(r.status, 401); ok('checkout requires sign-in');
  r = await worker.fetch(new Request('https://soccer.example/api/checkout', { method: 'POST', headers: { Authorization: `Bearer ${goodToken}` }, body: JSON.stringify({ game_id: 7 }) }), env, ctx);
  const out = await r.json();
  assert.equal(out.url, 'https://checkout.stripe.com/c/pay/cs_test_1'); ok('checkout returns the Stripe payment page');
  const sc = calls.find((c) => c.url.endsWith('/v1/checkout/sessions'));
  const params = new URLSearchParams(sc.init.body);
  assert.equal(params.get('payment_intent_data[capture_method]'), 'manual');
  assert.equal(params.get('line_items[0][price_data][unit_amount]'), '805');
  assert.equal(params.get('metadata[registration_id]'), '42');
  assert.equal(params.get('success_url'), 'https://soccer.example/?paid=1&game=7');
  assert.equal(params.get('payment_method_types[0]'), 'card');
  ok('Stripe checkout: $8.05, card/Apple Pay/Google Pay, hold-then-charge, linked to the sign-up');
  const rpcCall = calls.find((c) => c.url.endsWith('/rpc/claim_spot'));
  assert.equal(rpcCall.init.headers.apikey, 'sb_secret_x');
  assert.equal(rpcCall.init.headers.Authorization, undefined); ok('server key sent the way new Supabase keys require');
  assert.deepEqual(JSON.parse(rpcCall.init.body), { p_user: 'u1', p_game: 7 }); ok('spot claimed for the signed-in player, for the chosen game');
}

// --- Details that only matter now and then ---
{
  assert.deepEqual([' sk_live_x\n', 'rk_live_x', 'sk_test_x', undefined].map((k) => stripeMode({ STRIPE_SECRET_KEY: k })), ['live', 'live', 'test', 'test']);
  ok('live key recognized even with stray spaces around it');

  const { processOutbox, processTasks } = await import('../src/tick.js');
  const k = await generateVapidKeys(), secrets = { vapid_public: k.publicKey, vapid_private_jwk: k.privateJwk };
  let pushes = 0; const results = [];
  globalThis.fetch = async (url, init = {}) => {
    url = String(url);
    const j = (o, s = 200) => new Response(JSON.stringify(o), { status: s });
    if (url.includes('push.apple.com')) { pushes++; return new Response('', { status: 201 }); }
    const args = init.body && url.includes('/rpc/') ? JSON.parse(init.body) : {};
    if (url.endsWith('/rpc/get_secret')) return j(secrets[args.p_key]);
    if (url.endsWith('/rpc/take_outbox')) return j([1, 2].map((attempts) => ({ id: attempts, attempts, title: 't', body: 'b', email: 'a@b.co', name: 'A', subs: [{ endpoint: 'https://web.push.apple.com/x' }] })));
    if (url.endsWith('/rpc/take_tasks')) return j([{ id: 1, kind: 'expire_session', session_id: 'cs_old', attempts: 0 }]);
    if (url.endsWith('/rpc/task_done')) { results.push(args); return j(null); }
    if (url.includes('api.stripe.com')) return j({ error: { message: 'No such session' } }, 404);
    return j(null);
  };
  const env = { SUPABASE_URL: 'https://db.example', SUPABASE_SERVICE_KEY: 'sb_secret_x', STRIPE_SECRET_KEY: 'sk_live_x' };
  await processOutbox(env, () => {});
  assert.equal(pushes, 1); ok('retrying an email does not buzz the phone again');
  await processTasks(env);
  assert.equal(results[0].p_ok, true); ok('a payment page left over from test mode is not a payment problem');
}

// --- Money and messages when something else is broken ---
{
  // Gmail accepts the connection and then goes quiet.
  const stuck = () => ({ writable: new WritableStream(), readable: new ReadableStream(), close: () => new Promise(() => {}) });
  const r = await sendEmails({ GMAIL_USER: 'x@y.z', GMAIL_APP_PASSWORD: 'p' }, stuck, [{ to: 'a@b.co', subject: 's', text: 't' }], 20);
  assert.match(r[0].error, /stopped answering/); ok('a silent email server does not hold up everything else');

  const { default: worker } = await import('../src/worker.js');
  const { ensureSetup, processTasks } = await import('../src/tick.js');
  const token = `h.${Buffer.from(JSON.stringify({ sub: 'u1', amr: [{ method: 'otp' }] })).toString('base64url')}.s`;
  const env = { SUPABASE_URL: 'https://db.example', SUPABASE_ANON_KEY: 'pk', SUPABASE_SERVICE_KEY: 'sb_secret_x', STRIPE_SECRET_KEY: 'sk_test_x', SITE_URL: 'https://soccer.example' };
  const k = await generateVapidKeys(), url = 'https://soccer.example/api/stripe-webhook';
  const secrets = { vapid_public: k.publicKey, vapid_private_jwk: k.privateJwk, stripe_webhook_test: JSON.stringify({ id: 'we_1', secret: 'whsec_t', url }) };
  const done = [];   // what was sent to the database and to Stripe
  globalThis.fetch = async (u, init = {}) => {
    u = String(u);
    const j = (o, s = 200) => new Response(JSON.stringify(o), { status: s });
    if (u.endsWith('/auth/v1/user')) return j({ id: 'u1' });
    if (u.includes('/rpc/')) {
      const fn = u.split('/').pop(), args = JSON.parse(init.body || '{}');
      done.push([fn, args]);
      if (fn === 'get_secret') return j(secrets[args.p_key]);
      if (fn === 'open_session') return j(args.p_user === 'u1' && args.p_game === 7 ? 'cs_1' : null);
      if (fn === 'take_tasks') return j([{ id: 5, kind: 'release_or_refund', payment_intent_id: 'pi_2', attempts: 0 }]);
      return j(['take_outbox', 'expiring_sessions'].includes(fn) ? [] : null);
    }
    done.push([`${init.method || 'GET'} ${new URL(u).pathname}`, decodeURIComponent(init.body || '')]);
    if (u.endsWith('/checkout/sessions/cs_1')) return j({ id: 'cs_1', status: 'complete', payment_intent: 'pi_1', metadata: { registration_id: '42' } });
    if (u.endsWith('/payment_intents/pi_1')) return j({ id: 'pi_1', status: 'requires_capture', amount: 805 });
    if (u.endsWith('/payment_intents/pi_2')) return j({ id: 'pi_2', status: 'succeeded', amount: 805 });
    if (u.endsWith('/webhook_endpoints/we_1') && /refund\.failed/.test(decodeURIComponent(init.body))) return j({ error: { message: 'Invalid enabled_events' } }, 400);
    if (u.endsWith('/refunds')) return j({ id: 're_1', status: 'failed', amount: 805, failure_reason: 'unknown' });
    return j({});
  };
  const called = (fn) => done.filter(([f]) => f === fn).map(([, a]) => a);

  const back = await worker.fetch(new Request('https://soccer.example/api/confirm', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: '{"game_id":7}' }), env, { waitUntil() {} });
  assert.equal(back.status, 200);
  assert.deepEqual(called('payment_completed'), [{ p_session: 'cs_1', p_reg: 42, p_pi: 'pi_1', p_amount: 805, p_captured: false }]);
  ok('coming back from paying confirms the spot even if Stripe\'s message is late');
  const noone = await worker.fetch(new Request('https://soccer.example/api/confirm', { method: 'POST', body: '{"game_id":7}' }), env, { waitUntil() {} });
  assert.equal(noone.status, 401); ok('…only for someone signed in');

  await ensureSetup(env);
  assert.match(called('POST /v1/webhook_endpoints/we_1')[0], /refund\.failed/);
  assert.match(called('POST /v1/webhook_endpoints/we_1')[1], /charge\.refund\.updated/); // this Stripe doesn't know refund.failed
  assert.equal(JSON.parse(called('set_secret')[0].p_value).secret, 'whsec_t');
  ok('Stripe is asked to tell us about returned refunds, and its signing secret is kept');

  const payload = JSON.stringify({ type: 'charge.refund.updated', data: { object: { id: 're_9', payment_intent: 'pi_9', status: 'failed', failure_reason: 'lost_or_stolen_card' } } });
  const t = Math.floor(Date.now() / 1000), key = await crypto.subtle.importKey('raw', new TextEncoder().encode('whsec_t'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = Buffer.from(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${payload}`))).toString('hex');
  await worker.fetch(new Request(url, { method: 'POST', body: payload, headers: { 'Stripe-Signature': `t=${t},v1=${mac}` } }), env, { waitUntil() {} });
  assert.deepEqual(called('refund_failed'), [{ p_refund: 're_9', p_pi: 'pi_9', p_reason: 'lost_or_stolen_card' }]);
  assert.equal(called('webhook_seen').length, 1); ok('a refund the bank sent back is recorded');

  await processTasks(env);
  assert.equal(called('task_done').at(-1).p_ok, false); ok('a refund Stripe refuses straight away is tried again, not marked as done');

  // Stripe goes quiet, or refuses to close a page that can still be paid.
  const { runTick } = await import('../src/tick.js');
  const real = globalThis.fetch, setMode = (mode) => { globalThis.fetch = async (u, init = {}) => {
    if (String(u).endsWith('/rpc/expiring_sessions')) return new Response('["cs_a","cs_b"]');
    if (!/checkout\/sessions\/cs_[ab]/.test(String(u))) return real(u, init);
    done.push(['asked', u]);
    if (mode === 'silent') return new Promise((_, no) => init.signal.addEventListener('abort', () => no(init.signal.reason)));
    return init.method === 'POST' ? new Response('{"error":{"message":"no"}}', { status: 400 }) : new Response('{"id":"cs_a","status":"open"}');
  }; };
  const log = console.error; console.error = () => {};
  const keepAlive = setTimeout(() => {}, 5000);
  setMode('silent'); await runTick({ ...env, STRIPE_WAIT_MS: 20 }, () => {});
  assert.equal(called('asked').length, 1); assert.deepEqual(called('tick_db').at(-1), { p_ask_first: true });
  ok('a silent Stripe does not stop the every-minute job');
  setMode('refuses'); await runTick(env, () => {});
  console.error = log; clearTimeout(keepAlive);
  assert.equal(called('session_closed').length, 0); ok('a page that can still be paid is not treated as closed');
}

{ // The status page: 503 when players are affected, so an uptime monitor notices without reading the page
  const { default: worker } = await import('../src/worker.js');
  const env = { SUPABASE_URL: 'https://db.example', SUPABASE_SERVICE_KEY: 'sb_secret_x', STRIPE_SECRET_KEY: 'sk_test_x', SITE_URL: 'https://soccer.example',
    GMAIL_USER: 'club@example.com', GMAIL_APP_PASSWORD: 'x' };
  const realFetch = globalThis.fetch, realNow = Date.now, log = console.error; console.error = () => {};
  let later = 0; Date.now = () => realNow() + later;
  const status = async (broken, report = {}, e = env) => {
    later += 60000;   // past the page's short memory
    globalThis.fetch = async (u) => {
      u = String(u);
      if (broken && u.includes(broken)) return new Response('{"message":"down"}', { status: 500 });
      if (u.endsWith('/rpc/health_report')) return new Response(JSON.stringify({ last_run_seconds: 20, last_run_ok: true, webhook_ok: true, ...report }));
      return new Response(u.endsWith('/rpc/get_secret') ? '"{}"' : '{}');
    };
    const ask = () => worker.fetch(new Request('https://soccer.example/api/health', { method: 'HEAD' }), e, { waitUntil() {} });
    const first = (await ask()).status;
    assert.equal((await ask()).status, first);   // the remembered answer says the same
    return first;
  };
  assert.equal(await status(), 200); ok('status page: 200 when everything works');
  assert.equal(await status('db.example'), 503); assert.equal(await status('api.stripe.com'), 503);
  assert.equal(await status(null, { last_run_seconds: 900 }), 503); assert.equal(await status(null, {}, { ...env, GMAIL_APP_PASSWORD: '' }), 503);
  ok('status page: 503 when the database, Stripe, the every-minute job or email is down');
  assert.equal(await status(null, { failed_payments: 1, failed_messages: 1, last_run_ok: false }), 200); ok('status page: a stuck payment or message, or an error in the job, is not an outage');
  later += 60000;
  let slips = 1;
  globalThis.fetch = async (u) => String(u).includes('api.stripe.com') && slips-- > 0 ? new Response('{}', { status: 500 })
    : new Response(String(u).endsWith('/rpc/get_secret') ? '"{}"' : '{"last_run_seconds":20,"last_run_ok":true}');
  assert.equal((await worker.fetch(new Request('https://soccer.example/api/health'), env, { waitUntil() {} })).status, 200);
  assert.equal(slips, -1); ok('status page: one slow answer is not an outage');
  globalThis.fetch = realFetch; Date.now = realNow; console.error = log;
}

console.log(`\n${passed} server checks passed`);
