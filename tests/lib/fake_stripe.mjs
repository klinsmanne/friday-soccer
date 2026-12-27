// A pretend Stripe that behaves like the real one where it matters: idempotency keys replay the first answer
// (even a failure) and refuse different details; paid pages can't be closed; money can only go back once.
export function fakeStripe({ now, rand = Math.random, failRate = 0, refundsBounce = 0 }) {
  const sessions = new Map(), payments = new Map(), keys = new Map(), log = [];
  let n = 0;
  const S = { sessions, payments, log, failRate, onEvent: () => {} };
  const err = (status, message, code) => ({ status, body: { error: { message, code } } });

  function run(method, path, p) {
    let m;
    if (method === 'GET' && path === '/balance') return { status: 200, body: {} };
    if (method === 'POST' && path === '/checkout/sessions') {
      const expires = Number(p.get('expires_at'));
      if (expires < now() / 1000 + 1800) return err(400, 'expires_at must be at least 30 minutes away');
      const s = { id: `cs_${++n}`, url: `https://checkout.stripe.com/${n}`, status: 'open', payment_intent: null, expires_at: expires,
        metadata: { registration_id: p.get('metadata[registration_id]') },
        _amount: Number(p.get('line_items[0][price_data][unit_amount]')), _capture: p.get('payment_intent_data[capture_method]') };
      sessions.set(s.id, s);
      return { status: 200, body: { ...s } };
    }
    if ((m = /^\/checkout\/sessions\/(\w+)(\/expire)?$/.exec(path))) {
      const s = sessions.get(m[1]);
      if (!s) return err(404, 'No such session');
      if (m[2]) {
        if (s.status !== 'open') return err(400, 'Only open sessions can be expired');
        s.status = 'expired'; S.onEvent('checkout.session.expired', { ...s });
      }
      return { status: 200, body: { ...s } };
    }
    if ((m = /^\/payment_intents\/(\w+)(\/capture|\/cancel)?$/.exec(path))) {
      const pi = payments.get(m[1]);
      if (!pi) return err(404, 'No such payment');
      if (m[2] && pi.status !== 'requires_capture') return err(400, `Payment is ${pi.status}`, 'payment_intent_unexpected_state');
      if (m[2] === '/capture') { pi.status = 'succeeded'; pi.amount_received = pi.amount; }
      if (m[2] === '/cancel') pi.status = 'canceled';
      return { status: 200, body: { ...pi } };
    }
    if (path === '/refunds') {
      const pi = payments.get(p.get('payment_intent'));
      if (pi.status !== 'succeeded') return err(400, 'Nothing to refund');
      if (pi.refunded || pi.bounced) return err(400, 'Charge has already been refunded.', 'charge_already_refunded');
      pi.refunded = pi.amount;
      const re = { id: `re_${++n}`, amount: pi.amount, status: 'succeeded', payment_intent: pi.id };
      if (rand() < refundsBounce) {   // days later the bank sends it back
        pi.refunded = 0; pi.bounced = true;
        S.onEvent('charge.refund.updated', { ...re, status: 'failed', failure_reason: 'expired_or_canceled_card' });
      }
      return { status: 200, body: re };
    }
    return err(404, `Unknown request ${method} ${path}`);
  }

  S.handle = (method, path, init) => {
    const body = init.body || '', key = init.headers['Idempotency-Key'];
    log.push({ method, path, body, key });
    if (method !== 'GET' && key && keys.has(key)) {
      const k = keys.get(key);
      return k.body === body && k.path === path ? k.res : err(400, 'Keys for idempotent requests can only be used with the same parameters', 'idempotency_error');
    }
    const res = rand() < S.failRate ? err(500, 'Stripe had a problem') : run(method, path, new URLSearchParams(body));
    if (method !== 'GET' && key) keys.set(key, { body, path, res });
    return res;
  };
  // The player types in their card details.
  S.pay = (id) => {
    const s = sessions.get(id);
    if (!s || s.status !== 'open') return false;
    const pi = { id: `pi_${++n}`, amount: s._amount, amount_received: 0, status: 'requires_capture', refunded: 0 };
    if (s._capture !== 'manual') { pi.status = 'succeeded'; pi.amount_received = pi.amount; }
    payments.set(pi.id, pi);
    s.status = 'complete'; s.payment_intent = pi.id;
    S.onEvent('checkout.session.completed', { ...s });
    return true;
  };
  S.expireOld = () => { for (const s of sessions.values()) if (s.status === 'open' && s.expires_at * 1000 <= now()) { s.status = 'expired'; S.onEvent('checkout.session.expired', { ...s }); } };
  S.kept = (pi) => pi.amount_received - pi.refunded;
  return S;
}
