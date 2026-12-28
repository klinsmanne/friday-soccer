// Midwest FC server: serves the website, talks to Stripe, and runs the every-minute schedule.
import { connect } from 'cloudflare:sockets';
import { rpc, getUser } from './supa.js';
import { stripe, stripeMode, verifyWebhook } from './stripe.js';
import { recordPaidSession } from './payments.js';
import { calendarFile } from './calendar.js';
import { runTick, getWebhookSecret, getVapid, siteUrl } from './tick.js';

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: {
    'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer', 'Strict-Transport-Security': 'max-age=31536000' } });

// Is the every-minute job running, and are payments and messages getting through? No counts or details here,
// because the page is public; organizers are emailed when a payment needs a look.
async function workReport(env) {
  try {
    const r = await rpc(env, 'health_report', {});
    if (!r) return {};
    const late = r.last_run_seconds == null || r.last_run_seconds > 300;
    return {
      every_minute_job: late ? 'not running' : r.last_run_ok ? 'ok' : 'running with errors',
      payments: r.failed_payments || r.waiting_payments || r.webhook_ok === false ? 'needs a look' : 'ok',
      messages: r.failed_messages || r.waiting_messages ? 'needs a look' : 'ok',
    };
  } catch { return { every_minute_job: 'unknown' }; }
}

const KICK_GAP_MS = 3000;
const lastKick = new Map();      // user id -> time; anything skipped is picked up by the every-minute run
function tooSoon(key) {
  const now = Date.now();
  if (now - (lastKick.get(key) || 0) < KICK_GAP_MS) return true;
  if (lastKick.size > 500) lastKick.clear();
  lastKick.set(key, now);
  return false;
}
let healthCache = null;          // the status page is public, so don't call every service on every visit

function bearer(request) {
  const h = request.headers.get('Authorization') || '';
  return h.startsWith('Bearer ') ? h.slice(7) : null;
}

async function checkout(request, env) {
  const user = await getUser(env, bearer(request));
  if (!user) return json({ error: 'Please sign in again.' }, 401);

  const { game_id } = await request.json().catch(() => ({}));
  if (!game_id) return json({ error: 'Which game? Please refresh and try again.' }, 400);
  const claim = await rpc(env, 'claim_spot', { p_user: user.id, p_game: Number(game_id) });
  if (claim.error) return json({ error: claim.error }, 400);
  if (claim.action !== 'pay') return json(claim);

  const site = siteUrl(env) || new URL(request.url).origin;
  const paidUrl = `${site}/?paid=1&game=${Number(game_id)}`;

  // Reuse the checkout page if it's still open (e.g. they tapped "Back").
  if (claim.checkout_session_id && claim.checkout_url) {
    try {
      const s = await stripe(env, 'GET', `/checkout/sessions/${claim.checkout_session_id}`);
      if (s.status === 'open') return json({ action: 'redirect', url: s.url });
      // They already paid and Stripe's message hasn't reached us yet: don't ask them to pay again.
      if (s.status === 'complete' && (await recordPaidSession(env, s))) return json({ action: 'redirect', url: paidUrl });
    } catch {}
  }

  // A double tap lands in the same 20-second slot and gets the same payment page. Everything sent to Stripe
  // has to be identical within a slot, so the expiry is worked out from the slot too.
  const slot = Math.floor(Date.now() / 1000 / 20);
  const session = await stripe(env, 'POST', '/checkout/sessions', {
    mode: 'payment',
    payment_method_types: ['card'],            // includes Apple Pay and Google Pay
    customer_email: claim.email,
    client_reference_id: String(claim.registration_id),
    metadata: { registration_id: String(claim.registration_id) },
    line_items: [{
      quantity: 1,
      price_data: { currency: 'usd', unit_amount: claim.amount_cents, product_data: { name: claim.description } },
    }],
    payment_intent_data: {
      capture_method: claim.capture,
      description: claim.description,
      metadata: { registration_id: String(claim.registration_id) },
    },
    // Stripe needs at least 30 minutes; our own 10-minute hold closes the page sooner.
    expires_at: (slot + 1) * 20 + 31 * 60,
    success_url: paidUrl,
    cancel_url: `${site}/?checkout=cancelled`,
  }, `checkout-${claim.registration_id}-${claim.capture}-${slot}`);

  const attached = await rpc(env, 'attach_checkout', { p_reg: claim.registration_id, p_session: session.id, p_url: session.url });
  if (!attached) {
    // The spot was released while the payment page was being made, so close the page.
    try { await stripe(env, 'POST', `/checkout/sessions/${session.id}/expire`); } catch {}
    return json({ error: 'Your time to pay for this spot ran out. Please try again.' }, 409);
  }
  return json({ action: 'redirect', url: session.url });
}

async function webhook(request, env, ctx) {
  const payload = await request.text();
  const secret = await getWebhookSecret(env);
  if (!(await verifyWebhook(payload, request.headers.get('Stripe-Signature'), secret))) {
    return json({ error: 'bad signature' }, 400);
  }
  const event = JSON.parse(payload);
  const s = event.data && event.data.object;
  await rpc(env, 'webhook_seen', {});

  if (event.type === 'checkout.session.completed') {
    await recordPaidSession(env, s);
  } else if (['charge.refund.updated', 'refund.updated', 'refund.failed'].includes(event.type)) {
    if (['failed', 'canceled'].includes(s.status)) {
      await rpc(env, 'refund_failed', { p_refund: s.id, p_pi: s.payment_intent, p_reason: s.failure_reason || s.status });
    }
  } else if (event.type === 'checkout.session.expired') {
    await rpc(env, 'checkout_expired', { p_session: s.id });
  }
  // Send "you're in" messages and any refunds right away instead of waiting for the next minute.
  ctx.waitUntil(runTick(env, connect).catch(() => {}));
  return json({ received: true });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    try {
      if (path === '/api/config') {
        let vapid = null;
        try { vapid = (await getVapid(env)).publicKey; } catch {}
        return json({ supabaseUrl: env.SUPABASE_URL, supabaseKey: env.SUPABASE_ANON_KEY, vapidPublicKey: vapid });
      }
      if (path === '/api/health') {
        // Shows whether each connected service works (never shows any keys). Details of a failure go to the log only.
        if (healthCache && Date.now() - healthCache.at < (healthCache.status === 200 ? 30000 : 5000)) return json(healthCache.data, healthCache.status);
        const check = async (fn) => {
          try { await fn().catch(fn); return 'ok'; }   // one slow answer isn't an outage, so ask twice
          catch (e) { console.error('health', String(e.message || e)); return 'not working (see the Cloudflare log)'; }
        };
        const data = {
          database: await check(() => rpc(env, 'get_secret', { p_key: 'health' })),
          push_keys: await check(() => getVapid(env)),
          stripe: await check(() => stripe(env, 'GET', '/balance')),
          stripe_mode: stripeMode(env),
          supabase_key_kind: (() => {
            const k = String(env.SUPABASE_SERVICE_KEY || '').replace(/\s+/g, '');
            if (!k) return 'missing';
            if (k.includes('•') || k.includes('...') || k.includes('…')) return 'looks shortened (copied while hidden)';
            if (k.startsWith('sb_publishable_')) return 'publishable key (wrong key, need the secret one)';
            if (k.startsWith('sb_secret_')) return 'secret key';
            if (k.startsWith('eyJ')) return 'legacy key';
            return 'unrecognized';
          })(),
          ...(await workReport(env)),
          email_configured: Boolean(env.GMAIL_USER && env.GMAIL_APP_PASSWORD),
          site_url: siteUrl(env),
        };
        // Anything players can't do without makes this a 503, so any uptime monitor notices without reading the page.
        // An error in the job, or a payment or message that needs a look, is for the organizer: the site still works.
        const up = [data.database, data.push_keys, data.stripe].every((x) => x === 'ok') && data.every_minute_job !== 'not running' && data.email_configured;
        healthCache = { at: Date.now(), data, status: up ? 200 : 503 };
        return json(data, healthCache.status);
      }
      if (path === '/api/calendar') {
        const file = calendarFile(url.searchParams, siteUrl(env) || url.origin);
        if (!file) return json({ error: 'Not found' }, 404);
        return new Response(file, { headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'X-Content-Type-Options': 'nosniff',
          'Content-Disposition': 'inline; filename="midwest-fc-game.ics"', 'Cache-Control': 'no-store' } });
      }
      if (path === '/api/checkout' && request.method === 'POST') return await checkout(request, env);
      if (path === '/api/stripe-webhook' && request.method === 'POST') return await webhook(request, env, ctx);
      if (path === '/api/latest' && request.method === 'POST') {
        const { endpoint } = await request.json().catch(() => ({}));
        const msg = typeof endpoint === 'string' && endpoint.length <= 1000 ? await rpc(env, 'latest_for_endpoint', { p_endpoint: endpoint }) : null;
        return json(msg || { title: 'Midwest FC', body: 'Open the app for the latest update.' });
      }
      if (path === '/api/confirm' && request.method === 'POST') {
        // The player is back from Stripe. Ask Stripe right away instead of waiting for its message.
        const user = await getUser(env, bearer(request));
        if (!user) return json({ error: 'Please sign in again.' }, 401);
        if (tooSoon(`confirm ${user.id}`)) return json({ ok: true });
        const { game_id } = await request.json().catch(() => ({}));
        const id = await rpc(env, 'open_session', { p_user: user.id, p_game: Number(game_id) || 0 });
        if (id) await recordPaidSession(env, await stripe(env, 'GET', `/checkout/sessions/${id}`));
        return json({ ok: true });
      }
      if (path === '/api/kick' && request.method === 'POST') {
        // After a player or the organizer changes something, process refunds/messages right away.
        const user = await getUser(env, bearer(request));
        if (!user) return json({ error: 'Please sign in again.' }, 401);
        if (!tooSoon(user.id)) ctx.waitUntil(runTick(env, connect).catch(() => {}));
        return json({ ok: true });
      }
      if (path.startsWith('/api/')) return json({ error: 'Not found' }, 404);
      return env.ASSETS.fetch(request);
    } catch (e) {
      console.error('request failed', path, e && e.stack || e);
      return json({ error: 'Something went wrong. Please try again.' }, 500);
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(runTick(env, connect).then(
      (log) => console.log('tick', JSON.stringify(log)),
      (e) => console.error('tick failed', e && e.stack || e)));
  },
};
