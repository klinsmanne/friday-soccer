// Records a finished Stripe checkout in the database. Used by the Stripe webhook, and as a safety net
// when a payment page turns out to be paid already (e.g. the webhook never arrived).
import { rpc } from './supa.js';
import { stripe } from './stripe.js';

// The Stripe messages the app listens to. Which of the refund ones Stripe sends depends on the account's Stripe version.
export const EVENTS = ['checkout.session.completed', 'checkout.session.expired', 'charge.refund.updated', 'refund.updated', 'refund.failed'];

export async function recordPaidSession(env, s) {
  if (s.status !== 'complete' || !s.payment_intent) return null;
  const piId = typeof s.payment_intent === 'string' ? s.payment_intent : s.payment_intent.id;
  const pi = await stripe(env, 'GET', `/payment_intents/${piId}`);
  if (pi.status !== 'requires_capture' && pi.status !== 'succeeded') return null;
  return rpc(env, 'payment_completed', {
    p_session: s.id,
    p_reg: Number((s.metadata && s.metadata.registration_id) || 0) || null,
    p_pi: pi.id,
    p_amount: pi.amount,
    p_captured: pi.status === 'succeeded',
  });
}
