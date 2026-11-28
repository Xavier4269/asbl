import { DatabaseSync, type StatementSync, type SQLInputValue } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { config } from '../config.ts';

export const db = new DatabaseSync(config.dbFile);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  PRAGMA synchronous = NORMAL;
`);

type Param = SQLInputValue | boolean | undefined;

const cache = new Map<string, StatementSync>();
function stmt(sql: string): StatementSync {
  let s = cache.get(sql);
  if (!s) {
    s = db.prepare(sql);
    cache.set(sql, s);
  }
  return s;
}

function norm(params: Param[]): SQLInputValue[] {
  return params.map((p) => (p === undefined ? null : typeof p === 'boolean' ? (p ? 1 : 0) : p));
}

export function all<T = Record<string, any>>(sql: string, ...params: Param[]): T[] {
  return stmt(sql).all(...norm(params)) as T[];
}

export function get<T = Record<string, any>>(sql: string, ...params: Param[]): T | undefined {
  return stmt(sql).get(...norm(params)) as T | undefined;
}

export function run(sql: string, ...params: Param[]): { changes: number; id: number } {
  const r = stmt(sql).run(...norm(params));
  return { changes: Number(r.changes), id: Number(r.lastInsertRowid) };
}

export function scalar<T = number>(sql: string, ...params: Param[]): T {
  const row = stmt(sql).get(...norm(params)) as Record<string, unknown> | undefined;
  return (row ? Object.values(row)[0] : null) as T;
}

let depth = 0;
/** Transaction imbriquable (SAVEPOINT). */
export function tx<T>(fn: () => T): T {
  const name = `sp${depth++}`;
  db.exec(`SAVEPOINT ${name}`);
  try {
    const result = fn();
    db.exec(`RELEASE ${name}`);
    return result;
  } catch (err) {
    db.exec(`ROLLBACK TO ${name}`);
    db.exec(`RELEASE ${name}`);
    throw err;
  } finally {
    depth--;
  }
}

// ---------------------------------------------------------------------------
// Migrations
// ---------------------------------------------------------------------------
const migrations: string[] = [readFileSync(path.join(import.meta.dirname, 'schema.sql'), 'utf8')];

export function migrate(): void {
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
  const current = scalar<number | null>('SELECT MAX(version) FROM schema_version') ?? 0;
  for (let v = current; v < migrations.length; v++) {
    tx(() => {
      db.exec(migrations[v]);
      run('INSERT INTO schema_version (version) VALUES (?)', v + 1);
    });
  }
}

migrate();

// ---------------------------------------------------------------------------
// Paramètres (clé/valeur)
// ---------------------------------------------------------------------------
export const DEFAULT_SETTINGS: Record<string, string> = {
  org_name: 'Mon ASBL',
  org_legal_form: 'ASBL',
  org_company_number: '',
  org_address: '',
  org_postal_code: '',
  org_city: '',
  org_country: 'BE',
  org_email: '',
  org_phone: '',
  org_website: '',
  org_iban: '',
  org_bic: '',
  org_color: '#4f46e5',
  org_tax_approved: '0',
  member_ref_prefix: 'ADH',
  subscription_mode: 'rolling', // rolling | calendar
  reminder_days_before: '30,7',
  reminder_days_after: '7,30',
  reminders_enabled: '1',
  public_signup_enabled: '1',
  public_directory_enabled: '0',
  signup_intro: "Rejoignez notre association ! Complétez le formulaire ci-dessous. Votre adhésion sera confirmée après validation par le conseil d'administration.",
  enforce_staff_2fa: '0',
  gdpr_retention_years: '7',
  invoice_prefix: 'FA',
  invoice_due_days: '30',
  invoice_footer: '',
  donation_prefix: 'DON',
};

export function setting(key: string): string {
  const row = get<{ value: string }>('SELECT value FROM settings WHERE key = ?', key);
  return row ? row.value : (DEFAULT_SETTINGS[key] ?? '');
}

export function settings(): Record<string, string> {
  const out = { ...DEFAULT_SETTINGS };
  for (const r of all<{ key: string; value: string }>('SELECT key, value FROM settings')) out[r.key] = r.value;
  return out;
}

export function setSetting(key: string, value: string): void {
  run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
}

/** Génère la prochaine référence de la forme PREFIX-AAAA-0001 (ou PREFIX-00001 si yearly=false). */
export function nextRef(counter: string, prefix: string, yearly = true): string {
  return tx(() => {
    const year = new Date().getFullYear();
    const key = yearly ? `${counter}:${year}` : counter;
    run('INSERT INTO counters (key, value) VALUES (?, 0) ON CONFLICT(key) DO NOTHING', key);
    run('UPDATE counters SET value = value + 1 WHERE key = ?', key);
    const n = scalar<number>('SELECT value FROM counters WHERE key = ?', key);
    return yearly ? `${prefix}${year}-${String(n).padStart(4, '0')}` : `${prefix}-${String(n).padStart(5, '0')}`;
  });
}
