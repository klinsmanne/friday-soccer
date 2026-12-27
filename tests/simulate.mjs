// Plays whole game weeks with the real server code and the real database rules, against a pretend Stripe that
// fails, loses messages and sends them twice. Players sign up, pay late, pay twice, drop out and get removed.
// Afterwards every cent has to be where the rules say it belongs.
// Run with: bash tests/simulate.sh [weeks] [first seed]
import assert from 'node:assert/strict';
import { openDb } from './lib/psql.mjs';
import { fakeStripe } from './lib/fake_stripe.mjs';

const [, , DB, WEEKS = '12', FIRST = '1'] = process.argv;
const db = openDb(DB);
const { default: worker } = await import('../src/worker.js');
const { runTick } = await import('../src/tick.js');

// The server logs every Stripe failure we cause on purpose; keep only the ones we didn't.
const say = console.error;
console.error = (...a) => { if (!/Stripe had a problem/.test(a.join(' '))) say(...a.map((x) => String(x).slice(0, 900))); };
let clock = 0, stripe, rand, busy = false;
const realNow = Date.now;
Date.now = () => clock;
const env = { SUPABASE_URL: 'https://db.test', SUPABASE_ANON_KEY: 'pk', SUPABASE_SERVICE_KEY: 'sb_secret_x', STRIPE_SECRET_KEY: 'sk_test_x', SITE_URL: 'https://soccer.test' };
const uid = (i) => `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`;
const jwt = (i) => `h.${Buffer.from(JSON.stringify({ sub: uid(i), amr: [{ method: 'otp' }] })).toString('base64url')}.s`;
const SECRET = 'whsec_sim';

globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url), reply = (status, body) => new Response(JSON.stringify(body), { status });
  if (u.hostname === 'api.stripe.com') { const r = stripe.handle(init.method || 'GET', u.pathname.replace('/v1', ''), init); return reply(r.status, r.body); }
  if (u.pathname === '/auth/v1/user') return reply(200, { id: JSON.parse(Buffer.from(init.headers.Authorization.split('.')[1], 'base64url')).sub });
  // Now and then the server can't get through to find out which holds ran out. Only in busy hours: the quiet ones skip
  // ahead by an hour or more, and a spot is kept for 45 minutes without an answer.
  if (u.pathname.endsWith('/expiring_sessions') && busy && rand() < 0.1) return reply(500, { message: 'Stripe had a problem' });
  try { return reply(200, await db.call(u.pathname.split('/').pop(), JSON.parse(init.body || '{}'))); }
  catch (e) { return reply(400, { message: e.message }); }
};

const setTime = async (ms) => { clock = ms; await db.sql(`set test.now = '${new Date(ms).toISOString()}'`); stripe.expireOld(); };
const asUser = (i) => db.sql(`set request.jwt.claim.sub = '${uid(i)}'`);
const tick = () => runTick(env, () => { throw new Error('no email in this test'); });

async function deliver(type, object) {
  const payload = JSON.stringify({ type, data: { object } }), t = Math.floor(clock / 1000);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = Buffer.from(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${payload}`))).toString('hex');
  const work = [];
  const r = await worker.fetch(new Request('https://soccer.test/api/stripe-webhook', { method: 'POST', body: payload, headers: { 'Stripe-Signature': `t=${t},v1=${mac}` } }),
    env, { waitUntil: (p) => work.push(p) });
  await Promise.all(work);
  return r.status === 200;
}
async function checkout(i, game) {
  const r = await worker.fetch(new Request('https://soccer.test/api/checkout', { method: 'POST', headers: { Authorization: `Bearer ${jwt(i)}` }, body: JSON.stringify({ game_id: game }) }), env, { waitUntil() {} });
  return { status: r.status, ...(await r.json()) };
}

async function week(seed) {
  let s = seed * 7919;
  rand = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  const pick = (a) => a[Math.floor(rand() * a.length)];
  let queue = [];
  stripe = fakeStripe({ now: () => clock, rand: () => rand(), refundsBounce: 0.05 });
  stripe.onEvent = (type, o) => {
    if (rand() < 0.12 && type !== 'charge.refund.updated') return;                                             // Stripe's message never arrives
    queue.push({ type, o, at: clock + rand() * 90e3 });
    if (rand() < 0.15) queue.push({ type, o, at: clock + rand() * 600e3 }); // …or arrives twice
  };
  await setTime(Date.parse('2026-10-12T19:00:00Z'));                       // Monday 2 PM
  await db.sql('truncate auth.users, games cascade');
  await db.sql(`insert into auth.users (id, email, raw_user_meta_data) select ('00000000-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid, case when i = 1 then 'organizer@example.com' else 'p' || i || '@example.com' end, auth.test_invited() from generate_series(1, 14) i`);
  await db.sql(`update profiles set full_name = 'P', waiver_accepted_at = now(), waiver_version = 2, is_admin = (email = 'organizer@example.com')`);
  await db.sql(`insert into memberships (user_id, category_id, status) select id, 'friday', 'approved' from profiles where not is_admin`);
  await db.sql(`update categories set max_players = 6 where id = 'friday'`);
  await db.call('set_secret', { p_key: 'stripe_webhook_test', p_value: JSON.stringify({ id: 'we', secret: SECRET, url: `${env.SITE_URL}/api/stripe-webhook` }) });
  const game = (await db.rows(`select (make_game('friday', '2026-10-16')).id`))[0].id;
  stripe.failRate = 0.08;

  const flush = async () => { const due = queue.filter((q) => q.at <= clock); queue = queue.filter((q) => q.at > clock);
    for (const q of due) if (!(await deliver(q.type, q.o))) queue.push({ ...q, at: clock + 300e3 }); };   // Stripe tries again
  const pages = [];
  const end = Date.parse('2026-10-17T04:20:00Z');                          // Friday 11:20 PM
  while (clock < end) {
    // Days are quiet; the hours around opening, the deadline and closing are busy.
    busy = [['10-12T19', 2], ['10-16T00', 2.5], ['10-16T23', 2.5]].some(([d, h]) => { const a = Date.parse(`2026-${d}:00:00Z`); return clock >= a && clock < a + h * 36e5; });
    await setTime(clock + (busy ? 1 + rand() * 4 : 60 + rand() * 120) * 60e3);
    await flush(); await tick();
    // The real job runs every minute, so it soon asks again if Stripe didn't answer about a hold that ran out.
    while ((await db.rows(`select 1 from registrations r where status in ('holding','offered') and being_checked(r)`)).length) { await setTime(clock + 60e3); await tick(); }
    // Now and then a bank ends a card hold early.
    if (rand() < 0.01) { const held = [...stripe.payments.values()].filter((p) => p.status === 'requires_capture'); if (held.length) pick(held).status = 'canceled'; }
    const i = 2 + Math.floor(rand() * 13), roll = rand();
    if (roll < 0.5) {
      const r = await checkout(i, game);
      if (rand() < 0.2) { if (rand() < 0.5) await setTime(clock + 1000 + rand() * 30e3); const again = await checkout(i, game); if (again.url) pages.push(again.url); }   // double tap
      if (r.url && r.url.includes('checkout.stripe')) { pages.push(r.url); if (rand() < 0.75) stripe.pay(`cs_${r.url.split('/').pop()}`); }
    } else if (roll < 0.62 && pages.length) stripe.pay(`cs_${pick(pages).split('/').pop()}`);      // pays on a page left open
    else if (roll < 0.8) { await asUser(i); await db.call('drop_out', { p_game: game }); }
    else if (roll < 0.86) {
      const r = pick(await db.rows(`select id from registrations where game_id = ${game} and status in ('holding','confirmed','waitlisted','offered')`));
      if (r) { await asUser(1); await db.call('admin_remove', { p_reg: r.id, p_refund: rand() < 0.5 }); }
    } else if (roll < 0.9) { await asUser(1); await db.call('admin_add', { p_game: game, p_user: uid(i) }).catch(() => {}); }
    else if (roll < 0.92) { await asUser(1); await db.call('admin_block', { p_user: uid(i), p_blocked: rand() < 0.5 }); }
    else if (roll < 0.9225) { await asUser(1); await db.call('admin_cancel_game', { p_game: game, p_reason: 'rain' }).catch(() => {}); }
    const [{ n }] = await db.rows(`select active_count(${game}) n`);
    assert.ok(n <= 6, `seed ${seed}: ${n} spots taken in a 6-spot game`);
  }

  busy = false;
  // Stripe recovers and everything still queued gets done.
  stripe.failRate = 0;
  for (let k = 0; k < 40; k++) { await setTime(clock + 20 * 60e3); await flush(); await tick(); }

  const regs = await db.rows(`select id, status, pay_state, payment_intent_id pi, late_drop_refund ldr from registrations`);
  const tasks = await db.rows(`select kind, status, reason, last_error from stripe_tasks where status <> 'done'`);
  assert.deepEqual(tasks, [], `seed ${seed}: payment work left over`);
  const wronged = await db.rows(`select r.id from registrations r join stripe_tasks t on t.registration_id = r.id where r.status = 'expired' and t.reason = 'late payment'`);
  assert.deepEqual(wronged, [], `seed ${seed}: someone paid while their spot was held, and lost it`);
  const ledger = Object.fromEntries((await db.rows(`select registration_id id, sum(case when kind in ('charged','captured','refund_failed') then amount_cents when kind = 'refunded' then -amount_cents else 0 end) net from payment_events group by 1`)).map((x) => [x.id, x.net]));
  const [{ cancelled }] = await db.rows('select cancelled_at is not null cancelled from games');
  const byPi = new Map(regs.filter((r) => r.pi).map((r) => [r.pi, r]));
  const net = {};
  for (const ses of stripe.sessions.values()) if (ses.payment_intent) {
    const pi = stripe.payments.get(ses.payment_intent), r = byPi.get(pi.id), regId = Number(ses.metadata.registration_id);
    const where = `seed ${seed}, sign-up ${regId}, ${pi.id}: ${JSON.stringify(r)} ${JSON.stringify(pi)}`;
    assert.notEqual(pi.status, 'requires_capture', `card hold left hanging — ${where}`);
    const shouldKeep = r && (r.status === 'confirmed' || r.ldr === 'forfeited' || (r.status === 'removed' && r.pay_state === 'captured' && !cancelled));
    assert.equal(stripe.kept(pi), shouldKeep || pi.bounced ? pi.amount : 0, `money in the wrong place — ${where}`);
    if (r) assert.equal(r.pay_state, pi.bounced ? 'refund_failed' : shouldKeep ? 'captured' : pi.status === 'canceled' ? 'released' : 'refunded', `records disagree with Stripe — ${where}`);
    net[regId] = (net[regId] || 0) + stripe.kept(pi);
  }
  for (const [id, v] of Object.entries(net)) assert.equal(ledger[id] || 0, v, `seed ${seed}: the app's money total for sign-up ${id} is wrong`);
  for (const r of regs) if (r.status === 'confirmed') assert.ok(r.pi, `seed ${seed}: sign-up ${r.id} is playing without paying`);
  return { payments: stripe.payments.size, signups: regs.length };
}

let payments = 0, signups = 0;
for (let k = 0; k < Number(WEEKS); k++) {
  const r = await week(Number(FIRST) + k).catch((e) => { say('FAILED', e.message.slice(0, 900)); process.exit(1); });
  payments += r.payments; signups += r.signups;
}
Date.now = realNow;
db.close();
console.log(`ok - ${WEEKS} simulated weeks, ${signups} sign-ups and ${payments} payments: every cent ended up in the right place`);
