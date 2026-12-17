import type { Request, Response } from 'express';
import { config } from '../config.ts';
import { clearCookie, parseCookies, setCookie } from './auth.ts';
import { COUNTRIES, splitFullName } from './format.ts';
import { decrypt, encrypt } from './security.ts';

/**
 * Connexion unique via le portail (Supabase Auth du portail).
 * Le portail transmet le jeton d'accès Supabase de l'utilisateur ; on le fait vérifier
 * par Supabase lui-même, puis on lit, avec ce même jeton, les rôles de l'utilisateur
 * (les règles RLS du portail ne lui laissent voir que les siens).
 */
export type PortalRole = 'super_admin' | 'admin_app' | 'gestionnaire' | 'membre' | 'client' | 'prospect' | 'affilie';

/** Coordonnées telles que le portail les enregistre (profils et métadonnées du compte). */
const COORDS = ['nom', 'prenom', 'nom_famille', 'telephone', 'adresse_rue', 'adresse_code_postal', 'adresse_ville', 'adresse_pays'] as const;
type PortalCoords = Partial<Record<(typeof COORDS)[number], unknown>>;

export interface PortalIdentity {
  /** Identifiant Supabase de l'utilisateur sur le portail. */
  uid: string;
  email: string;
  name: string;
  /** Rôle de l'utilisateur pour cette application (ou super_admin), sinon null. */
  role: PortalRole | null;
  /** Coordonnées saisies à l'inscription sur le portail (métadonnées du compte). */
  coords: PortalCoords;
}

/** Coordonnées du portail converties aux champs de la fiche adhérent (chaîne vide si inconnue). */
export interface PortalContact {
  /** « Prénom Nom », comme le portail l'affiche. */
  name: string;
  first_name: string;
  last_name: string;
  email: string;
  phone: string;
  mobile: string;
  address: string;
  postal_code: string;
  city: string;
  country: string;
}

export const portalEnabled = (): boolean => Boolean(config.portal.supabaseUrl && config.portal.supabaseKey);

async function call<T>(path: string, token: string): Promise<T> {
  const res = await fetch(`${config.portal.supabaseUrl}${path}`, {
    headers: { apikey: config.portal.supabaseKey, Authorization: `Bearer ${token}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(8000),
  });
  if (res.status === 401 || res.status === 403) throw new PortalTokenError();
  if (!res.ok) throw new Error(`Portail : réponse ${res.status} sur ${path.split('?')[0]}`);
  return (await res.json()) as T;
}

export class PortalTokenError extends Error {
  constructor() {
    super('Jeton du portail invalide ou expiré.');
  }
}

const RANK: Record<string, number> = { super_admin: 5, admin_app: 4, gestionnaire: 3, membre: 2, client: 1, prospect: 1, affilie: 1 };

export async function verifyPortalToken(token: string): Promise<PortalIdentity> {
  if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token) || token.length > 4096) throw new PortalTokenError();
  const user = await call<{ id: string; email?: string; email_confirmed_at?: string | null; user_metadata?: { nom?: string } & PortalCoords }>('/auth/v1/user', token);
  if (!user?.id || !user.email) throw new PortalTokenError();
  if (!user.email_confirmed_at) throw new PortalTokenError();

  const uid = encodeURIComponent(user.id);
  const [roles, profils] = await Promise.all([
    call<{ app: string; role: string }[]>(`/rest/v1/roles_apps?select=app,role&user_id=eq.${uid}`, token),
    call<{ nom: string | null }[]>(`/rest/v1/profils?select=nom&id=eq.${uid}`, token),
  ]);

  const mine = roles
    .filter((r) => r.app === config.portal.appCode || (r.app === '*' && r.role === 'super_admin'))
    .sort((a, b) => (RANK[b.role] ?? 0) - (RANK[a.role] ?? 0));

  const meta = user.user_metadata ?? {};
  return {
    uid: user.id,
    email: user.email.toLowerCase(),
    name: (profils[0]?.nom || meta.nom || user.email.split('@')[0]).slice(0, 120),
    role: (mine[0]?.role as PortalRole) ?? null,
    coords: Object.fromEntries(COORDS.map((k) => [k, meta[k]])),
  };
}

// ---------------------------------------------------------------------------
// Coordonnées du portail, pour pré-remplir le formulaire d'adhésion sur demande
// ---------------------------------------------------------------------------
const MOBILE = /^\+(?:324|33[67]|3526|316)/; // GSM belges, français, luxembourgeois, néerlandais

/** Convertit les coordonnées du portail vers les champs de la fiche adhérent. */
export function contactFromPortal(email: string, c: PortalCoords): PortalContact {
  const s = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const tel = s(c.telephone, 30).replace(/[^\d+]/g, '');
  const pays = s(c.adresse_pays, 2).toUpperCase();
  const prenom = s(c.prenom, 60);
  const famille = s(c.nom_famille, 60);
  const complet = s(c.nom, 120);
  // Prénom et nom de famille saisis à part sur le portail ; à défaut, découpés depuis le nom complet
  const [first_name, last_name] = prenom || famille ? [prenom, famille] : splitFullName(complet);
  return {
    name: ([prenom, famille].filter(Boolean).join(' ') || complet).slice(0, 120),
    first_name,
    last_name,
    email,
    phone: MOBILE.test(tel) ? '' : tel,
    mobile: MOBILE.test(tel) ? tel : '',
    address: s(c.adresse_rue, 200),
    postal_code: s(c.adresse_code_postal, 12),
    city: s(c.adresse_ville, 100),
    country: !pays ? '' : Object.hasOwn(COUNTRIES, pays) ? pays : 'OTHER',
  };
}

/**
 * Coordonnées de l'utilisateur : la table profils du portail fait référence ; si elle ne les
 * expose pas (migration des coordonnées absente, droits), on garde celles de l'inscription.
 * Ne fait jamais échouer la connexion.
 */
export async function portalContact(token: string, id: PortalIdentity): Promise<PortalContact> {
  let profil: PortalCoords = {};
  try {
    const rows = await call<PortalCoords[]>(`/rest/v1/profils?select=${COORDS.join(',')}&id=eq.${encodeURIComponent(id.uid)}`, token);
    profil = rows[0] ?? {};
  } catch {
    /* métadonnées du compte seulement */
  }
  const filled = (v: unknown) => typeof v === 'string' && v.trim() !== '';
  return contactFromPortal(id.email, Object.fromEntries(COORDS.map((k) => [k, filled(profil[k]) ? profil[k] : id.coords[k]])));
}

// Gardées 30 minutes dans un cookie chiffré (AES-GCM) : la page d'adhésion les propose,
// sans les écrire dans les champs tant que la personne ne clique pas sur le bouton.
const PREFILL_COOKIE = 'socius_portal_prefill';
const PREFILL_TTL = 30 * 60;

export function savePortalPrefill(res: Response, c: PortalContact): void {
  setCookie(res, PREFILL_COOKIE, encrypt(JSON.stringify({ ...c, exp: Date.now() + PREFILL_TTL * 1000 }))!, PREFILL_TTL);
}

export function readPortalPrefill(req: Request): PortalContact | null {
  const value = parseCookies(req)[PREFILL_COOKIE];
  if (!value) return null;
  try {
    const { exp, ...c } = JSON.parse(decrypt(value)) as PortalContact & { exp: number };
    if (exp <= Date.now() || typeof c.email !== 'string') return null;
    // Cookie posé avant le découpage prénom / nom : on le déduit du nom complet
    if (typeof c.first_name !== 'string' && typeof c.last_name !== 'string') [c.first_name, c.last_name] = splitFullName(c.name);
    return c;
  } catch {
    return null; // cookie altéré ou clé changée
  }
}

export const clearPortalPrefill = (res: Response): void => clearCookie(res, PREFILL_COOKIE);
