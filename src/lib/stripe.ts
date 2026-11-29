import { createHmac } from 'node:crypto';
import { config } from '../config.ts';
import { safeEqual } from './security.ts';

const API = 'https://api.stripe.com/v1';

function encode(obj: Record<string, unknown>, prefix = ''): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') out.push(...encode(v as Record<string, unknown>, key));
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
  }
  return out;
}

async function call<T>(method: 'GET' | 'POST', path: string, body?: Record<string, unknown>, idempotencyKey?: string): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${config.stripe.secretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Stripe-Version': '2024-06-20',
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    },
    body: body ? encode(body).join('&') : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json()) as T & { error?: { message: string } };
  if (!res.ok) throw new Error(`Stripe : ${json.error?.message ?? res.status}`);
  return json;
}

export interface CheckoutSession {
  id: string;
  url: string;
  payment_status: 'paid' | 'unpaid' | 'no_payment_required';
  amount_total: number;
  currency: string;
  client_reference_id: string | null;
  payment_intent: string | null;
}

export async function createCheckout(opts: { token: string; amountCents: number; description: string; email?: string | null }): Promise<CheckoutSession> {
  return await call<CheckoutSession>(
    'POST',
    '/checkout/sessions',
    {
      mode: 'payment',
      client_reference_id: opts.token,
      customer_email: opts.email || undefined,
      locale: 'fr',
      success_url: `${config.baseUrl}/payer/${opts.token}/retour?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${config.baseUrl}/payer/${opts.token}`,
      line_items: { 0: { quantity: 1, price_data: { currency: 'eur', unit_amount: opts.amountCents, product_data: { name: opts.description.slice(0, 250) } } } },
      metadata: { token: opts.token },
    },
    `checkout-${opts.token}-${opts.amountCents}`,
  );
}

export const retrieveCheckout = async (id: string): Promise<CheckoutSession> => await call<CheckoutSession>('GET', `/checkout/sessions/${encodeURIComponent(id)}`);

/** Vérifie la signature d'un webhook Stripe (en-tête Stripe-Signature), tolérance 5 min. */
export function verifyWebhookSignature(payload: Buffer, header: string | undefined, secret = config.stripe.webhookSecret, now = Date.now()): boolean {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=') as [string, string]));
  const t = Number(parts.t);
  if (!t || Math.abs(now / 1000 - t) > 300) return false;
  const expected = createHmac('sha256', secret).update(`${t}.`).update(payload).digest('hex');
  return header
    .split(',')
    .filter((p) => p.startsWith('v1='))
    .some((p) => safeEqual(p.slice(3), expected));
}
