import { Router } from 'express';
import { get } from '../db/index.ts';
import { audit } from '../lib/auth.ts';
import { verifyWebhookSignature } from '../lib/stripe.ts';
import { fulfillRequest, type PaymentRequest } from '../services/payments.ts';

const r = Router();

/** Webhook Stripe : signature HMAC vérifiée, traitement idempotent. */
r.post('/stripe', async (req, res) => {
  const raw = req.body as Buffer;
  if (!Buffer.isBuffer(raw) || !verifyWebhookSignature(raw, req.headers['stripe-signature'] as string | undefined)) {
    await audit(null, 'stripe.webhook_rejected', undefined, null, { ip: req.ip });
    return void res.status(400).send('Signature invalide');
  }
  let event: { type: string; data: { object: Record<string, any> } };
  try {
    event = JSON.parse(raw.toString('utf8'));
  } catch {
    return void res.status(400).send('JSON invalide');
  }
  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
    const s = event.data.object;
    const pr = await get<PaymentRequest>('SELECT * FROM payment_requests WHERE token = ?', String(s.client_reference_id ?? ''));
    if (pr && s.payment_status === 'paid' && s.amount_total === pr.amount_cents && s.currency === 'eur') {
      await fulfillRequest(pr.id, { method: 'stripe', reference: String(s.payment_intent ?? s.id) });
    } else if (pr) {
      await audit(null, 'stripe.webhook_mismatch', 'payment_request', pr.id, { status: s.payment_status, amount: s.amount_total });
    }
  }
  res.json({ received: true });
});

export default r;
