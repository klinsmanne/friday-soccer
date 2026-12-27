// The work that runs every minute: game rules, Stripe follow-ups, notifications.
import { rpc } from './supa.js';
import { stripe, stripeMode, StripeError } from './stripe.js';
import { recordPaidSession, EVENTS } from './payments.js';
import { generateVapidKeys, sendPing } from './push.js';
import { sendEmails, emailHtml } from './mail.js';

let setupDone = false;     // remembered while this server instance stays warm
let vapidCache = null;

export function siteUrl(env) {
  return String(env.SITE_URL || '').replace(/\/+$/, '');
}

export async function getVapid(env) {
  if (vapidCache) return vapidCache;
  let pub = await rpc(env, 'get_secret', { p_key: 'vapid_public' });
  let priv = await rpc(env, 'get_secret', { p_key: 'vapid_private_jwk' });
  if (!pub || !priv) {
    const k = await generateVapidKeys();
    await rpc(env, 'set_secret', { p_key: 'vapid_private_jwk', p_value: k.privateJwk });
    await rpc(env, 'set_secret', { p_key: 'vapid_public', p_value: k.publicKey });
    pub = k.publicKey; priv = k.privateJwk;
  }
  vapidCache = { publicKey: pub, privateJwk: priv };
  return vapidCache;
}

export async function getWebhookSecret(env) {
  const raw = await rpc(env, 'get_secret', { p_key: `stripe_webhook_${stripeMode(env)}` });
  return raw ? JSON.parse(raw).secret : null;
}

// An older Stripe version doesn't know refund.failed and reports those through the other two.
async function withEvents(send) {
  try { return await send(EVENTS); }
  catch (e) {
    if (e.status !== 400) throw e;
    return send(EVENTS.filter((x) => x !== 'refund.failed'));
  }
}

// One-time setup the app does for itself: push keys, and telling Stripe where to send payment updates.
export async function ensureSetup(env) {
  if (setupDone) return;
  await getVapid(env);
  if (env.STRIPE_SECRET_KEY && siteUrl(env)) {
    const key = `stripe_webhook_${stripeMode(env)}`;
    const url = `${siteUrl(env)}/api/stripe-webhook`;
    const raw = await rpc(env, 'get_secret', { p_key: key });
    const saved = raw ? JSON.parse(raw) : null;
    if (!saved || saved.url !== url) {
      const ep = await withEvents((events) => stripe(env, 'POST', '/webhook_endpoints', {
        url,
        description: 'Midwest FC sign-ups',
        enabled_events: events,
      }));
      await rpc(env, 'set_secret', { p_key: key, p_value: JSON.stringify({ id: ep.id, secret: ep.secret, url, events: EVENTS.join() }) });
      if (saved && saved.id) {
        try { await stripe(env, 'DELETE', `/webhook_endpoints/${saved.id}`); } catch {}
      }
    } else if (saved.events !== EVENTS.join()) {
      await withEvents((events) => stripe(env, 'POST', `/webhook_endpoints/${saved.id}`, { enabled_events: events }));
      await rpc(env, 'set_secret', { p_key: key, p_value: JSON.stringify({ ...saved, events: EVENTS.join() }) });
    }
  }
  setupDone = true;
}

// Closes a payment page so it can't be paid anymore. If it was already paid and we never heard, records the payment.
// Returns true when the payment gave the player their spot.
async function closePage(env, session, idem) {
  try {
    await stripe(env, 'POST', `/checkout/sessions/${session}/expire`, null, idem);
    return false;
  } catch (e) {
    if (!(e instanceof StripeError) || e.status >= 500 || e.status === 429) throw e;
  }
  try {
    const s = await stripe(env, 'GET', `/checkout/sessions/${session}`);
    if (s.status === 'open') throw new Error('Stripe did not close the payment page');
    const found = await recordPaidSession(env, s);
    return Boolean(found) && ['confirmed', 'already'].includes(found.result);
  } catch (e) {
    if (e.status !== 404) throw e;   // 404: a page from Stripe's test mode, after switching to live
    return false;
  }
}

// Before a hold or offer that ran out is released, make sure it really wasn't paid.
export async function checkExpiring(env) {
  if (!env.STRIPE_SECRET_KEY) return 0;
  const sessions = await rpc(env, 'expiring_sessions', { p_limit: 4 });
  for (const id of sessions) {
    try {
      if (!(await closePage(env, id))) await rpc(env, 'session_closed', { p_session: id });
    } catch (e) {   // asked again next minute
      console.error('checking a payment page', String(e.message || e));
      if (!(e instanceof StripeError)) break;   // Stripe isn't answering at all: don't hold up the rest
    }
  }
  return sessions.length;
}

async function doTask(env, t) {
  // Stripe replays the first answer for a key, even a failure, so each retry needs a new key.
  // Repeating is safe: we look at the payment first, and Stripe refuses a second full refund.
  const idem = `task-${t.id}-${t.attempts || 0}`;
  if (t.kind === 'expire_session') {
    if (t.session_id) await closePage(env, t.session_id, idem);
    return { result: 'expired' };
  }

  if (!t.payment_intent_id) return { result: 'nothing' };
  const pi = await stripe(env, 'GET', `/payment_intents/${t.payment_intent_id}`);

  if (t.kind === 'release_or_refund') {
    if (pi.status === 'requires_capture') {
      await stripe(env, 'POST', `/payment_intents/${pi.id}/cancel`, { cancellation_reason: 'requested_by_customer' }, idem);
      return { result: 'released', amount: pi.amount, ref: pi.id };
    }
    if (pi.status === 'succeeded') {
      try {
        const refund = await stripe(env, 'POST', '/refunds', { payment_intent: pi.id, reason: 'requested_by_customer' }, idem);
        if (refund.status === 'failed' || refund.status === 'canceled') throw new Error(`Stripe couldn't send the refund (${refund.failure_reason || refund.status})`);
        return { result: 'refunded', amount: refund.amount, ref: refund.id };
      } catch (e) {
        if (e.code === 'charge_already_refunded') return { result: 'refunded', amount: pi.amount, ref: pi.id };
        throw e;
      }
    }
    if (pi.status === 'canceled') return { result: 'released', amount: pi.amount, ref: pi.id };
    throw new Error(`Payment is in state "${pi.status}", can't refund yet`);
  }

  if (t.kind === 'capture') {
    if (pi.status === 'requires_capture') {
      const done = await stripe(env, 'POST', `/payment_intents/${pi.id}/capture`, {}, idem);
      return { result: 'captured', amount: done.amount_received, ref: pi.id };
    }
    if (pi.status === 'succeeded') return { result: 'captured', amount: pi.amount_received, ref: pi.id };
    return { result: 'nothing' };
  }
  throw new Error(`Unknown task ${t.kind}`);
}

export async function processTasks(env, limit = 6) {
  if (!env.STRIPE_SECRET_KEY) return 0;
  const tasks = await rpc(env, 'take_tasks', { p_limit: limit });
  for (const t of tasks) {
    try {
      const r = await doTask(env, t);
      await rpc(env, 'task_done', { p_task: t.id, p_ok: true, p_result: r.result, p_amount: r.amount ?? null, p_ref: r.ref ?? null, p_error: null });
    } catch (e) {
      await rpc(env, 'task_done', { p_task: t.id, p_ok: false, p_result: null, p_amount: null, p_ref: null, p_error: String(e.message || e) });
    }
  }
  return tasks.length;
}

// What the button in each email says. Anything not listed says "Open the app".
const BUTTONS = {
  signups_open: 'Sign up', spot_offered: 'Take my spot', reserved: 'Confirm my spot', offer_expiring: 'Take my spot',
  motm_vote: 'Vote now', motm_reminder: 'Vote now',
};

export async function processOutbox(env, connectFn, { limit = 20, maxPushes = 12 } = {}) {
  const items = await rpc(env, 'take_outbox', { p_limit: limit });
  if (!items.length) return 0;
  const site = siteUrl(env);

  // Email
  const emails = await sendEmails(env, connectFn, items.map((it) => ({
    to: it.email,
    subject: it.title,
    text: `Hi ${it.name || 'there'},\n\n${it.body}\n\nOpen the app: ${site || ''}\n\n— Midwest FC`,
    html: site ? emailHtml({ name: it.name, title: it.title, body: it.body, button: BUTTONS[it.kind] || 'Open the app', url: site }) : undefined,
  })));

  // Push (best effort)
  const dead = [];
  let pushes = 0;
  if (items.some((it) => it.subs.length)) {
    const v = await getVapid(env);
    for (const it of items) {
      if (it.attempts > 1) continue;   // only the email is being retried; the phone was already pinged
      for (const s of it.subs) {
        if (pushes >= maxPushes) break;
        pushes++;
        const r = await sendPing(s.endpoint, v.publicKey, v.privateJwk, `mailto:${env.GMAIL_USER || 'admin@example.com'}`);
        if (r === 'gone') dead.push(s.endpoint);
      }
    }
  }

  const sent = [], failed = [];
  items.forEach((it, i) => {
    const e = emails[i];
    // If email isn't set up yet there's nothing to retry, so count it as done.
    if (e.ok || e.notConfigured) sent.push(it.id);
    else failed.push(it.id);
  });
  await rpc(env, 'outbox_result', { p_sent: sent, p_failed: failed, p_dead_endpoints: dead });
  return items.length;
}

export async function runTick(env, connectFn) {
  const log = {};
  try { await ensureSetup(env); } catch (e) { log.setup_error = String(e.message || e); }
  let asked = 0;
  try { asked = await checkExpiring(env); } catch (e) { log.check_error = String(e.message || e); }
  // One part failing must not hold up the others (e.g. refunds still go out if a game rule fails).
  try { log.db = await rpc(env, 'tick_db', { p_ask_first: Boolean(env.STRIPE_SECRET_KEY) }); } catch (e) { log.db_error = String(e.message || e); }
  try { log.tasks = await processTasks(env, 6 - asked); } catch (e) { log.tasks_error = String(e.message || e); }
  // Cloudflare's free plan allows 50 outside requests per run, and each payment task or check uses up to 5.
  try {
    log.messages = await processOutbox(env, connectFn, { maxPushes: Math.max(4, 30 - 5 * (asked + (log.tasks || 0))) });
  } catch (e) { log.messages_error = String(e.message || e); }
  return log;
}
