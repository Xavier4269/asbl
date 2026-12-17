const eurFmt = new Intl.NumberFormat('fr-BE', { style: 'currency', currency: 'EUR' });
const numFmt = new Intl.NumberFormat('fr-BE');

export const eur = (cents: number | null | undefined): string => eurFmt.format((cents ?? 0) / 100);
export const num = (n: number | null | undefined): string => numFmt.format(n ?? 0);
export const pct = (n: number): string => `${Math.round(n)} %`;

/** "1 234,56" | "1234.56" | "12" -> centimes. NaN si invalide. */
export function parseMoney(input: unknown): number {
  if (typeof input !== 'string' && typeof input !== 'number') return NaN;
  let s = String(input).trim().replace(/[\s €]/g, '');
  if (s === '') return NaN;
  if (s.includes(',') && s.includes('.')) s = s.replace(/\./g, '').replace(',', '.');
  else s = s.replace(',', '.');
  if (!/^-?\d+(\.\d{1,2})?$/.test(s)) return NaN;
  return Math.round(Number(s) * 100);
}

/** Centimes -> "12,50" pour pré-remplir un champ. */
export const moneyInput = (cents: number | null | undefined): string =>
  cents === null || cents === undefined ? '' : (cents / 100).toFixed(2).replace('.', ',');

// ---------------------------------------------------------------------------
// Dates. Les dates "civiles" sont des chaînes YYYY-MM-DD, manipulées en UTC.
// ---------------------------------------------------------------------------
const pad = (n: number) => String(n).padStart(2, '0');

export function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Horodatage au format SQLite (UTC). */
export function sqlNow(offsetMs = 0): string {
  return new Date(Date.now() + offsetMs).toISOString().slice(0, 19).replace('T', ' ');
}

export function isDate(s: unknown): boolean {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
}

const toUtc = (s: string) => new Date(`${s}T00:00:00Z`);
const fromUtc = (d: Date) => d.toISOString().slice(0, 10);

export function addDays(date: string, days: number): string {
  const d = toUtc(date);
  d.setUTCDate(d.getUTCDate() + days);
  return fromUtc(d);
}

export function addMonths(date: string, months: number): string {
  const d = toUtc(date);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return fromUtc(d);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((toUtc(to).getTime() - toUtc(from).getTime()) / 86_400_000);
}

export function fmtDate(value: string | null | undefined): string {
  if (!value) return '—';
  const s = value.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return value;
  const [y, m, d] = s.split('-');
  return `${d}/${m}/${y}`;
}

/** Horodatage SQLite UTC -> date/heure locale Europe/Brussels. */
export function fmtDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const iso = value.includes('T') ? value : `${value.replace(' ', 'T')}Z`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString('fr-BE', { timeZone: 'Europe/Brussels', dateStyle: 'short', timeStyle: 'short' });
}

/** Date + heure d'un événement (stockée en heure locale YYYY-MM-DDTHH:MM). */
export function fmtLocalDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const [date, time] = value.split('T');
  return time ? `${fmtDate(date)} à ${time.slice(0, 5)}` : fmtDate(date);
}

const MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
export const monthLabel = (ym: string): string => {
  const [y, m] = ym.split('-');
  return `${MONTHS[Number(m) - 1]} ${y.slice(2)}`;
};

export function age(birth: string | null | undefined): number | null {
  if (!birth || !isDate(birth)) return null;
  const t = today();
  let a = Number(t.slice(0, 4)) - Number(birth.slice(0, 4));
  if (t.slice(5) < birth.slice(5)) a--;
  return a;
}

export function slugify(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'evenement';
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');
}

/**
 * « Prénom Nom » → [prénom, nom] quand seul le nom complet est connu : le premier mot est pris
 * pour le prénom, le reste pour le nom (un seul mot : le nom). Sert à pré-remplir, la personne vérifie.
 */
export function splitFullName(full: string | null | undefined): [string, string] {
  const words = (full ?? '').trim().split(/\s+/).filter(Boolean);
  return words.length < 2 ? ['', words[0] ?? ''] : [words[0]!, words.slice(1).join(' ')];
}

export const COUNTRIES: Record<string, string> = {
  BE: 'Belgique', FR: 'France', LU: 'Luxembourg', NL: 'Pays-Bas', DE: 'Allemagne', CH: 'Suisse',
  IT: 'Italie', ES: 'Espagne', PT: 'Portugal', GB: 'Royaume-Uni', MA: 'Maroc', CD: 'RD Congo', CA: 'Canada', OTHER: 'Autre',
};
