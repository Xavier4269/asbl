/**
 * Spécificités belges : communication structurée (OGM/VCS), IBAN, n° d'entreprise (BCE),
 * numéro de registre national, QR code de virement SEPA (EPC069-12).
 */

/** Communication structurée +++123/4567/89002+++ à partir d'un nombre (max 10 chiffres). */
export function structuredRef(base: number): string {
  const b = String(base).padStart(10, '0').slice(-10);
  let check = Number(BigInt(b) % 97n);
  if (check === 0) check = 97;
  const d = b + String(check).padStart(2, '0');
  return `+++${d.slice(0, 3)}/${d.slice(3, 7)}/${d.slice(7, 12)}+++`;
}

export function isValidStructuredRef(value: string): boolean {
  const d = value.replace(/\D/g, '');
  if (d.length !== 12) return false;
  let check = Number(BigInt(d.slice(0, 10)) % 97n);
  if (check === 0) check = 97;
  return check === Number(d.slice(10));
}

export const normalizeIban = (iban: string): string => iban.replace(/\s+/g, '').toUpperCase();

export function isValidIban(input: string): boolean {
  const iban = normalizeIban(input);
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban)) return false;
  if (iban.startsWith('BE') && iban.length !== 16) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  const digits = rearranged.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let rem = 0;
  for (const ch of digits) rem = (rem * 10 + Number(ch)) % 97;
  return rem === 1;
}

export const formatIban = (iban: string): string => normalizeIban(iban).replace(/(.{4})/g, '$1 ').trim();

/** Numéro d'entreprise BCE : 0123.456.789 (10 chiffres, contrôle modulo 97). */
export function isValidCompanyNumber(input: string): boolean {
  const d = input.replace(/\D/g, '').replace(/^(\d{9})$/, '0$1');
  if (d.length !== 10 || !/^[01]/.test(d)) return false;
  return 97 - (Number(d.slice(0, 8)) % 97) === Number(d.slice(8));
}

export function formatCompanyNumber(input: string): string {
  const d = input.replace(/\D/g, '').replace(/^(\d{9})$/, '0$1');
  return d.length === 10 ? `${d.slice(0, 4)}.${d.slice(4, 7)}.${d.slice(7)}` : input;
}

/** Numéro de registre national (NISS) : 11 chiffres, contrôle modulo 97 (avec préfixe 2 pour les naissances ≥ 2000). */
export function isValidNationalId(input: string): boolean {
  const d = input.replace(/\D/g, '');
  if (d.length !== 11) return false;
  const base = d.slice(0, 9);
  const check = Number(d.slice(9));
  return 97 - (Number(base) % 97) === check || 97 - (Number(`2${base}`) % 97) === check;
}

/** Charge utile EPC QR (SEPA Credit Transfer) — lisible par les applications bancaires belges. */
export function epcPayload(opts: { name: string; iban: string; bic?: string; amountCents: number; communication: string }): string {
  const amount = (opts.amountCents / 100).toFixed(2);
  return [
    'BCD',
    '002',
    '1',
    'SCT',
    (opts.bic || '').replace(/\s+/g, '').toUpperCase(),
    opts.name.slice(0, 70),
    normalizeIban(opts.iban),
    `EUR${amount}`,
    '',
    '',
    opts.communication.slice(0, 140),
  ].join('\n');
}
