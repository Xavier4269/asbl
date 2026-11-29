import { config } from '../config.ts';
import { get, run, scalar, settings, tx } from '../db/index.ts';
import { audit } from '../lib/auth.ts';
import { structuredRef } from '../lib/belgium.ts';
import { eur, fmtDate, sqlNow, today } from '../lib/format.ts';
import { queueEmail } from '../lib/mailer.ts';
import { randomToken } from '../lib/security.ts';
import { addSubscription, getMember, getType, memberName, nextPeriod, setMemberStatus } from './members.ts';

export type Purpose = 'subscription' | 'donation' | 'event' | 'invoice';

export interface PaymentRequest {
  id: number;
  token: string;
  purpose: Purpose;
  ref_id: number | null;
  member_id: number | null;
  email: string | null;
  description: string;
  amount_cents: number;
  structured_ref: string;
  status: 'open' | 'paid' | 'cancelled';
  stripe_session_id: string | null;
  payment_id: number | null;
  created_at: string;
  paid_at: string | null;
  expires_at: string;
}

const PURPOSE_DIGIT: Record<Purpose, number> = { subscription: 1, donation: 2, event: 3, invoice: 4 };

export const paymentLink = (token: string): string => `${config.baseUrl}/payer/${token}`;

export async function createPaymentRequest(opts: {
  purpose: Purpose;
  refId?: number | null;
  memberId?: number | null;
  email?: string | null;
  description: string;
  amountCents: number;
  validDays?: number;
}): Promise<PaymentRequest> {
  return await tx(async () => {
    const token = randomToken(24);
    const id = (await run(
      `INSERT INTO payment_requests (token, purpose, ref_id, member_id, email, description, amount_cents, structured_ref, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      token, opts.purpose, opts.refId ?? null, opts.memberId ?? null, opts.email ?? null, opts.description.slice(0, 250),
      opts.amountCents, `tmp-${token}`, sqlNow((opts.validDays ?? 60) * 86_400_000),
    )).id;
    const ref = structuredRef(PURPOSE_DIGIT[opts.purpose] * 1_000_000_000 + id);
    await run('UPDATE payment_requests SET structured_ref = ? WHERE id = ?', ref, id);
    return (await get<PaymentRequest>('SELECT * FROM payment_requests WHERE id = ?', id))!;
  });
}

export const getRequestByToken = async (token: string): Promise<PaymentRequest | undefined> =>
  /^[A-Za-z0-9_-]{20,64}$/.test(token) ? await get<PaymentRequest>('SELECT * FROM payment_requests WHERE token = ?', token) : undefined;

/** Demande de renouvellement ouverte pour un membre (réutilisée si elle existe). */
export async function renewalRequest(memberId: number): Promise<PaymentRequest | null> {
  const m = await getMember(memberId);
  if (!m) return null;
  const t = await getType(m.type_id);
  if (!t || !t.subscription_required || t.amount_cents <= 0) return null;
  const existing = await get<PaymentRequest>(
    "SELECT * FROM payment_requests WHERE purpose = 'subscription' AND member_id = ? AND status = 'open' AND expires_at > ? AND amount_cents = ? ORDER BY id DESC LIMIT 1",
    memberId, sqlNow(), t.amount_cents,
  );
  if (existing) return existing;
  const period = nextPeriod(m, t);
  return await createPaymentRequest({
    purpose: 'subscription',
    refId: t.id,
    memberId,
    email: m.email,
    description: `Cotisation ${t.label} — ${memberName(m)} (${fmtDate(period.start)} → ${fmtDate(period.end)})`,
    amountCents: t.amount_cents,
  });
}

/** Compte de trésorerie par défaut selon le moyen de paiement. */
export async function defaultAccount(method: string): Promise<number | null> {
  const kind = method === 'cash' ? 'cash' : method === 'stripe' ? 'online' : 'bank';
  return (
    await scalar<number | null>('SELECT id FROM bank_accounts WHERE active = 1 AND kind = ? ORDER BY id LIMIT 1', kind) ??
    await scalar<number | null>('SELECT id FROM bank_accounts WHERE active = 1 ORDER BY id LIMIT 1')
  );
}

/**
 * Solde une demande de paiement (idempotent) : crée l'écriture de trésorerie
 * et met à jour l'objet métier (cotisation, don, inscription, facture).
 */
export async function fulfillRequest(
  requestId: number,
  p: { method: string; accountId?: number | null; date?: string; reference?: string | null; userId?: number | null },
): Promise<boolean> {
  const done = await tx(async () => {
    const r = await get<PaymentRequest>('SELECT * FROM payment_requests WHERE id = ?', requestId);
    if (!r || r.status !== 'open') return false;
    const accountId = p.accountId ?? await defaultAccount(p.method);
    const date = p.date ?? today();
    const reference = p.reference ?? r.structured_ref;
    let paymentId: number | null = null;

    if (r.purpose === 'subscription' && r.member_id) {
      const m = (await getMember(r.member_id))!;
      const t = await getType(r.ref_id ?? m.type_id) ?? (await getType(m.type_id))!;
      const period = nextPeriod(m, t, date);
      paymentId = (await addSubscription({
        memberId: m.id, typeId: t.id, start: period.start, end: period.end, amountCents: r.amount_cents,
        payment: { method: p.method, accountId, date, reference }, userId: p.userId ?? null,
        note: p.method === 'stripe' ? 'Payée en ligne' : null,
      })).paymentId;
      if (m.status === 'draft' && t.auto_validate) await setMemberStatus(m.id, 'active');
    } else {
      const category = r.purpose === 'invoice' ? 'invoice' : r.purpose === 'event' ? 'event' : 'donation';
      paymentId = (await run(
        `INSERT INTO payments (account_id, date, amount_cents, method, label, category, reference, member_id, donation_id, invoice_id, registration_id, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        accountId, date, r.amount_cents, p.method, r.description, category, reference, r.member_id,
        r.purpose === 'donation' ? r.ref_id : null, r.purpose === 'invoice' ? r.ref_id : null, r.purpose === 'event' ? r.ref_id : null,
        p.userId ?? null,
      )).id;
      if (r.purpose === 'donation') await run("UPDATE donations SET status = 'paid' WHERE id = ?", r.ref_id);
      if (r.purpose === 'invoice') await run("UPDATE invoices SET status = 'paid' WHERE id = ?", r.ref_id);
      if (r.purpose === 'event') await run("UPDATE event_registrations SET paid = 1, status = CASE WHEN status = 'pending' THEN 'confirmed' ELSE status END WHERE id = ?", r.ref_id);
    }

    await run("UPDATE payment_requests SET status = 'paid', paid_at = ?, payment_id = ? WHERE id = ?", sqlNow(), paymentId, r.id);
    return true;
  });

  if (done) {
    const r = (await get<PaymentRequest>('SELECT * FROM payment_requests WHERE id = ?', requestId))!;
    await audit(null, 'payment.received', r.purpose, r.ref_id, { request: r.id, amount: r.amount_cents, method: p.method });
    if (r.email) {
      const org = settings();
      await queueEmail({
        to: r.email,
        subject: `Paiement reçu — ${org.org_name}`,
        text: `Bonjour,\n\nNous avons bien reçu votre paiement de ${eur(r.amount_cents)}.\nObjet : ${r.description}\n\nMerci pour votre soutien !`,
        kind: 'receipt',
        memberId: r.member_id,
      });
    }
  }
  return done;
}

export async function cancelRequest(id: number): Promise<void> {
  await run("UPDATE payment_requests SET status = 'cancelled' WHERE id = ? AND status = 'open'", id);
}
