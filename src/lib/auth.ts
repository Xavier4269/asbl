import type { NextFunction, Request, Response } from 'express';
import { config } from '../config.ts';
import { get, run, setting } from '../db/index.ts';
import { sqlNow } from './format.ts';
import { hmac, randomToken, safeEqual, sha256 } from './security.ts';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
export type Role = 'admin' | 'tresorier' | 'secretaire' | 'lecteur' | 'membre';

export interface User {
  id: number;
  email: string;
  name: string;
  role: Role;
  member_id: number | null;
  totp_enabled: number;
  totp_secret_enc: string | null;
  totp_last_step: number;
  active: number;
}

interface SessionRow {
  id: string;
  user_id: number;
  csrf: string;
  mfa_pending: number;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: User;
      sessionId?: string;
      mfaPending?: boolean;
      csrfToken: string;
      clientIp: string;
    }
  }
}

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Administrateur',
  tresorier: 'Trésorier',
  secretaire: 'Secrétaire',
  lecteur: 'Lecture seule',
  membre: 'Membre (espace adhérent)',
};

export type Perm =
  | 'members:read' | 'members:write' | 'members:sensitive'
  | 'finance:read' | 'finance:write'
  | 'events:write' | 'mailing:send' | 'stock:write'
  | 'settings' | 'users' | 'audit';

const PERMS: Record<Role, Perm[]> = {
  admin: ['members:read', 'members:write', 'members:sensitive', 'finance:read', 'finance:write', 'events:write', 'mailing:send', 'stock:write', 'settings', 'users', 'audit'],
  tresorier: ['members:read', 'members:write', 'members:sensitive', 'finance:read', 'finance:write', 'events:write', 'mailing:send', 'stock:write'],
  secretaire: ['members:read', 'members:write', 'finance:read', 'events:write', 'mailing:send', 'stock:write'],
  lecteur: ['members:read', 'finance:read'],
  membre: [],
};

export const can = (user: User | undefined, perm: Perm): boolean => !!user && PERMS[user.role].includes(perm);
export const isStaff = (user: User | undefined): boolean => !!user && user.role !== 'membre';

// ---------------------------------------------------------------------------
// Cookies
// ---------------------------------------------------------------------------
const SESSION_COOKIE = config.secureCookies ? '__Host-socius_sid' : 'socius_sid';
const XSRF_COOKIE = config.secureCookies ? '__Host-socius_xsrf' : 'socius_xsrf';
export const FLASH_COOKIE = 'socius_flash';

export function parseCookies(req: Request): Record<string, string> {
  const out: Record<string, string> = {};
  const header = req.headers.cookie;
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k || k in out) continue;
    try {
      out[k] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      /* cookie mal formé : ignoré */
    }
  }
  return out;
}

export function setCookie(res: Response, name: string, value: string, maxAgeSec?: number): void {
  res.cookie(name, value, {
    httpOnly: true,
    secure: config.secureCookies,
    sameSite: 'lax',
    path: '/',
    ...(maxAgeSec !== undefined ? { maxAge: maxAgeSec * 1000 } : {}),
  });
}

export const clearCookie = (res: Response, name: string): void => {
  res.clearCookie(name, { httpOnly: true, secure: config.secureCookies, sameSite: 'lax', path: '/' });
};

// ---------------------------------------------------------------------------
// Sessions (jeton opaque aléatoire ; seule son empreinte SHA-256 est stockée)
// ---------------------------------------------------------------------------
export function createSession(req: Request, res: Response, userId: number, mfaPending: boolean): void {
  const token = randomToken(32);
  const now = sqlNow();
  run(
    `INSERT INTO sessions (id, user_id, csrf, mfa_pending, ip, user_agent, created_at, last_seen_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    sha256(token), userId, randomToken(24), mfaPending ? 1 : 0, req.clientIp,
    String(req.headers['user-agent'] || '').slice(0, 300), now, now, sqlNow(config.sessionAbsoluteHours * 3600_000),
  );
  setCookie(res, SESSION_COOKIE, token);
}

export function destroySession(req: Request, res: Response): void {
  if (req.sessionId) run('DELETE FROM sessions WHERE id = ?', req.sessionId);
  clearCookie(res, SESSION_COOKIE);
}

export function completeMfa(req: Request): void {
  // Nouveau jeton CSRF après élévation de privilège
  if (req.sessionId) run('UPDATE sessions SET mfa_pending = 0, csrf = ? WHERE id = ?', randomToken(24), req.sessionId);
}

export const revokeUserSessions = (userId: number, exceptId?: string): void => {
  run('DELETE FROM sessions WHERE user_id = ? AND id <> ?', userId, exceptId ?? '');
};

/** Middleware : charge la session, l'utilisateur et le jeton CSRF. */
export function sessionMiddleware(req: Request, res: Response, next: NextFunction): void {
  req.clientIp = (req.ip || req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const cookies = parseCookies(req);
  const token = cookies[SESSION_COOKIE];

  if (token && token.length < 100) {
    const id = sha256(token);
    const s = get<SessionRow>('SELECT * FROM sessions WHERE id = ?', id);
    const now = sqlNow();
    const idleLimit = sqlNow(-config.sessionIdleMinutes * 60_000);
    if (s && s.expires_at > now && s.last_seen_at > idleLimit) {
      const user = get<User>(
        'SELECT id, email, name, role, member_id, totp_enabled, totp_secret_enc, totp_last_step, active FROM users WHERE id = ?',
        s.user_id,
      );
      if (user && user.active) {
        req.user = user;
        req.sessionId = id;
        req.mfaPending = !!s.mfa_pending;
        req.csrfToken = s.csrf;
        if (s.last_seen_at < sqlNow(-60_000)) run('UPDATE sessions SET last_seen_at = ? WHERE id = ?', now, id);
      } else {
        run('DELETE FROM sessions WHERE id = ?', id);
      }
    } else if (s) {
      run('DELETE FROM sessions WHERE id = ?', id);
    }
    if (!req.user) clearCookie(res, SESSION_COOKIE);
  }

  if (!req.csrfToken) {
    // Visiteur anonyme : jeton CSRF dérivé (HMAC) d'un cookie aléatoire
    let seed = cookies[XSRF_COOKIE];
    if (!seed || !/^[A-Za-z0-9_-]{20,64}$/.test(seed)) {
      seed = randomToken(24);
      setCookie(res, XSRF_COOKIE, seed);
    }
    req.csrfToken = hmac(`csrf:${seed}`);
  }
  next();
}

// ---------------------------------------------------------------------------
// CSRF : jeton synchronisé + contrôle de l'origine
// ---------------------------------------------------------------------------
const UPLOAD_PATHS = /\/(documents|import)$/;

function originOk(req: Request): boolean {
  const origin = req.headers.origin || (req.headers.referer ? safeOrigin(req.headers.referer) : '');
  if (!origin) return true; // anciens navigateurs : le jeton reste vérifié
  const self = `${req.protocol}://${req.get('host')}`;
  return origin === config.baseOrigin || origin === self;
}

function safeOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return 'invalid';
  }
}

export function verifyCsrf(req: Request): boolean {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const sent = typeof body._csrf === 'string' ? body._csrf : String(req.headers['x-csrf-token'] || '');
  return originOk(req) && !!sent && safeEqual(sent, req.csrfToken);
}

export function csrfMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const isMultipart = String(req.headers['content-type'] || '').startsWith('multipart/form-data');
  if (isMultipart) {
    // Vérifié après l'analyse du formulaire par csrfAfterUpload ; refusé ailleurs.
    if (UPLOAD_PATHS.test(req.path)) return next();
    res.status(415).send('Type de contenu non pris en charge.');
    return;
  }
  if (!verifyCsrf(req)) {
    res.status(403).send('Jeton de sécurité invalide ou expiré. Rechargez la page et réessayez.');
    return;
  }
  next();
}

export function csrfAfterUpload(req: Request, res: Response, next: NextFunction): void {
  if (!verifyCsrf(req)) {
    res.status(403).send('Jeton de sécurité invalide ou expiré.');
    return;
  }
  next();
}

// ---------------------------------------------------------------------------
// Garde-fous d'accès
// ---------------------------------------------------------------------------
const ALLOWED_DURING_MFA = new Set(['/connexion/2fa', '/deconnexion']);
const ALLOWED_WITHOUT_2FA = new Set(['/compte/securite', '/compte/2fa/activer', '/deconnexion']);

export function requireStaff(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) return void res.redirect(`/connexion?next=${encodeURIComponent(req.originalUrl)}`);
  if (req.mfaPending) return void res.redirect('/connexion/2fa');
  if (!isStaff(req.user)) return void res.redirect('/espace');
  if (setting('enforce_staff_2fa') === '1' && !req.user.totp_enabled && !ALLOWED_WITHOUT_2FA.has(req.path)) {
    return void res.redirect('/compte/securite?obligatoire=1');
  }
  next();
}

export function requireMember(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) return void res.redirect(`/connexion?next=${encodeURIComponent(req.originalUrl)}`);
  if (req.mfaPending) return void res.redirect('/connexion/2fa');
  if (req.user.role !== 'membre' || !req.user.member_id) return void res.redirect('/');
  next();
}

export function requireLogin(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) return void res.redirect('/connexion');
  if (req.mfaPending && !ALLOWED_DURING_MFA.has(req.path)) return void res.redirect('/connexion/2fa');
  next();
}

export function requirePerm(perm: Perm) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!can(req.user, perm)) {
      res.status(403);
      return next(new ForbiddenError());
    }
    next();
  };
}

export class ForbiddenError extends Error {
  status = 403;
  constructor() {
    super("Vous n'avez pas les droits nécessaires pour cette action.");
  }
}

export class NotFoundError extends Error {
  status = 404;
  constructor(what = 'Élément') {
    super(`${what} introuvable.`);
  }
}

// ---------------------------------------------------------------------------
// Messages flash (cookie signé, lu une seule fois)
// ---------------------------------------------------------------------------
export type Flash = { type: 'success' | 'error' | 'info'; text: string };

export function flash(res: Response, type: Flash['type'], text: string): void {
  const payload = Buffer.from(JSON.stringify({ type, text: text.slice(0, 500) })).toString('base64url');
  setCookie(res, FLASH_COOKIE, `${payload}.${hmac(`flash:${payload}`)}`, 60);
}

export function readFlash(req: Request, res: Response): Flash | null {
  const c = parseCookies(req)[FLASH_COOKIE];
  if (!c) return null;
  clearCookie(res, FLASH_COOKIE);
  const [payload, sig] = c.split('.');
  if (!payload || !sig || !safeEqual(sig, hmac(`flash:${payload}`))) return null;
  try {
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Flash;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Journal d'audit
// ---------------------------------------------------------------------------
export function audit(req: Request | null, action: string, entity?: string, entityId?: number | null, details?: unknown): void {
  run(
    'INSERT INTO audit_log (user_id, user_label, ip, action, entity, entity_id, details) VALUES (?, ?, ?, ?, ?, ?, ?)',
    req?.user?.id ?? null,
    req?.user ? `${req.user.name} <${req.user.email}>` : req ? 'Visiteur' : 'Système',
    req?.clientIp ?? null,
    action,
    entity ?? null,
    entityId ?? null,
    details === undefined ? null : typeof details === 'string' ? details : JSON.stringify(details),
  );
}

// ---------------------------------------------------------------------------
// Limitation de débit (mémoire, fenêtre fixe)
// ---------------------------------------------------------------------------
const buckets = new Map<string, { count: number; reset: number }>();

export function rateLimited(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || b.reset < now) {
    buckets.set(key, { count: 1, reset: now + windowMs });
    return false;
  }
  b.count++;
  return b.count > max;
}

export function resetRate(key: string): void {
  buckets.delete(key);
}

setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (b.reset < now) buckets.delete(k);
}, 600_000).unref();
