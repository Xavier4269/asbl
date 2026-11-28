import { isDate, parseMoney } from './format.ts';

export const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[a-zA-Z]{2,}$/;

type Opts = { required?: boolean; max?: number; label?: string };

/** Lecture et validation des champs d'un formulaire (req.body). */
export class Form {
  readonly body: Record<string, unknown>;
  readonly errors: Record<string, string> = {};

  constructor(body: unknown) {
    this.body = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  }

  get ok(): boolean {
    return Object.keys(this.errors).length === 0;
  }

  raw(key: string): string {
    const v = this.body[key];
    if (Array.isArray(v)) return typeof v[0] === 'string' ? v[0] : '';
    return typeof v === 'string' ? v : '';
  }

  list(key: string): string[] {
    const v = this.body[key];
    if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
    return typeof v === 'string' ? [v] : [];
  }

  error(key: string, message: string): void {
    this.errors[key] ??= message;
  }

  text(key: string, opts: Opts = {}): string | null {
    const v = this.raw(key).replace(/\u0000/g, '').trim();
    const max = opts.max ?? 200;
    if (!v) {
      if (opts.required) this.error(key, 'Champ obligatoire.');
      return null;
    }
    if (v.length > max) this.error(key, `${max} caractères maximum.`);
    return v.slice(0, max);
  }

  email(key: string, opts: Opts = {}): string | null {
    const v = this.text(key, { ...opts, max: 254 });
    if (v && !EMAIL_RE.test(v)) this.error(key, 'Adresse e-mail invalide.');
    return v ? v.toLowerCase() : null;
  }

  date(key: string, opts: Opts = {}): string | null {
    const v = this.text(key, opts);
    if (v && !isDate(v)) this.error(key, 'Date invalide.');
    return v;
  }

  datetime(key: string, opts: Opts = {}): string | null {
    const v = this.text(key, opts);
    if (v && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) this.error(key, 'Date et heure invalides.');
    return v;
  }

  int(key: string, opts: Opts & { min?: number; max?: number } = {}): number | null {
    const v = this.raw(key).trim();
    if (!v) {
      if (opts.required) this.error(key, 'Champ obligatoire.');
      return null;
    }
    const n = Number(v);
    if (!Number.isInteger(n)) {
      this.error(key, 'Nombre entier attendu.');
      return null;
    }
    if (opts.min !== undefined && n < opts.min) this.error(key, `Minimum ${opts.min}.`);
    if (opts.max !== undefined && n > opts.max) this.error(key, `Maximum ${opts.max}.`);
    return n;
  }

  number(key: string, opts: Opts & { min?: number; max?: number } = {}): number | null {
    const v = this.raw(key).trim().replace(',', '.');
    if (!v) {
      if (opts.required) this.error(key, 'Champ obligatoire.');
      return null;
    }
    const n = Number(v);
    if (!Number.isFinite(n)) {
      this.error(key, 'Nombre attendu.');
      return null;
    }
    if (opts.min !== undefined && n < opts.min) this.error(key, `Minimum ${opts.min}.`);
    if (opts.max !== undefined && n > opts.max) this.error(key, `Maximum ${opts.max}.`);
    return n;
  }

  /** Montant en euros -> centimes. */
  money(key: string, opts: Opts & { min?: number; allowNegative?: boolean } = {}): number | null {
    const v = this.raw(key).trim();
    if (!v) {
      if (opts.required) this.error(key, 'Champ obligatoire.');
      return null;
    }
    const cents = parseMoney(v);
    if (Number.isNaN(cents)) {
      this.error(key, 'Montant invalide (ex. 25,00).');
      return null;
    }
    if (!opts.allowNegative && cents < 0) this.error(key, 'Le montant doit être positif.');
    if (opts.min !== undefined && cents < opts.min) this.error(key, `Montant minimum : ${(opts.min / 100).toFixed(2)} €.`);
    if (Math.abs(cents) > 100_000_000_00) this.error(key, 'Montant trop élevé.');
    return cents;
  }

  bool(key: string): boolean {
    const v = this.raw(key);
    return v === '1' || v === 'on' || v === 'true';
  }

  oneOf<T extends string>(key: string, values: readonly T[], opts: Opts = {}): T | null {
    const v = this.raw(key).trim();
    if (!v) {
      if (opts.required) this.error(key, 'Champ obligatoire.');
      return null;
    }
    if (!(values as readonly string[]).includes(v)) {
      this.error(key, 'Valeur invalide.');
      return null;
    }
    return v as T;
  }

  color(key: string, fallback = '#6366f1'): string {
    const v = this.raw(key).trim();
    return /^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : fallback;
  }
}

export const toInt = (v: unknown, fallback = 0): number => {
  const n = Number(Array.isArray(v) ? v[0] : v);
  return Number.isInteger(n) ? n : fallback;
};

export const qs = (v: unknown): string => (typeof v === 'string' ? v.trim().slice(0, 200) : '');
