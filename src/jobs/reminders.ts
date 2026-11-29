import { all, get, run, settings } from '../db/index.ts';
import { audit } from '../lib/auth.ts';
import { daysBetween, eur, fmtDate, today } from '../lib/format.ts';
import { queueEmail } from '../lib/mailer.ts';
import { memberName, type Member } from '../services/members.ts';
import { paymentLink, renewalRequest } from '../services/payments.ts';

const parseOffsets = (s: string): number[] =>
  s.split(/[,;\s]+/).map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 365);

/**
 * Relances automatiques de renouvellement.
 * Seuils : J-x avant échéance et J+x après. Pour chaque membre, seul le seuil
 * le plus proche atteint est envoyé, une seule fois par période.
 */
export async function runReminders(force = false): Promise<number> {
  const s = settings();
  if (s.reminders_enabled !== '1' && !force) return 0;
  const before = parseOffsets(s.reminder_days_before);
  const after = parseOffsets(s.reminder_days_after).map((n) => -n);
  const thresholds = [...before, ...after].sort((a, b) => b - a);
  if (!thresholds.length) return 0;
  const minThreshold = Math.min(...thresholds);
  const t = today();

  const members = await all<Member & { type_label: string; amount_cents: number }>(
    `SELECT m.*, mt.label AS type_label, mt.amount_cents FROM members m JOIN member_types mt ON mt.id = m.type_id
     WHERE m.status = 'active' AND mt.subscription_required = 1 AND m.email IS NOT NULL AND m.subscription_end IS NOT NULL`,
  );

  let sent = 0;
  for (const m of members) {
    const du = daysBetween(t, m.subscription_end!);
    if (du < minThreshold - 15) continue; // échéance trop ancienne : pas de rattrapage massif
    const reached = thresholds.filter((o) => du <= o);
    if (!reached.length) continue;
    const offset = Math.min(...reached);
    if (await get('SELECT 1 FROM reminders_sent WHERE member_id = ? AND period_end = ? AND offset_days <= ?', m.id, m.subscription_end, offset)) continue;

    const req = await renewalRequest(m.id);
    const link = req ? paymentLink(req.token) : '';
    const late = du < 0;
    await queueEmail({
      to: m.email!,
      subject: late ? `Votre cotisation ${s.org_name} a expiré` : `Votre cotisation ${s.org_name} arrive à échéance`,
      text:
        `Bonjour ${m.first_name || memberName(m)},\n\n` +
        (late
          ? `Votre cotisation (${m.type_label}) a expiré le ${fmtDate(m.subscription_end)}.`
          : `Votre cotisation (${m.type_label}) arrive à échéance le ${fmtDate(m.subscription_end)}.`) +
        `\n\nPour renouveler votre adhésion${m.amount_cents ? ` (${eur(m.amount_cents)})` : ''} :` +
        (link ? `\n${link}` : '') +
        (req ? `\n\nPar virement : ${s.org_iban || 'IBAN de l’association'} — communication structurée ${req.structured_ref}` : '') +
        `\n\nMerci pour votre engagement à nos côtés !\n\nRéférence membre : ${m.ref}`,
      kind: 'reminder',
      memberId: m.id,
    });
    await run('INSERT INTO reminders_sent (member_id, period_end, offset_days) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', m.id, m.subscription_end, offset);
    sent++;
  }
  if (sent) await audit(null, 'reminders.sent', 'member', null, { count: sent });
  return sent;
}
