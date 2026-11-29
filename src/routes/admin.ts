import { Router, type Request, type Response } from 'express';
import path from 'node:path';
import { config, smtpEnabled, stripeEnabled } from '../config.ts';
import { all, get, run, scalar, setSetting, settings } from '../db/index.ts';
import { audit, flash, NotFoundError, rateLimited, requirePerm, revokeUserSessions, ROLE_LABELS, type Role } from '../lib/auth.ts';
import { formatCompanyNumber, isValidCompanyNumber, isValidIban, normalizeIban } from '../lib/belgium.ts';
import { sendCsv } from '../lib/csv.ts';
import { fmtDateTime, num, sqlNow, today } from '../lib/format.ts';
import { html } from '../lib/html.ts';
import { queueEmail } from '../lib/mailer.ts';
import { randomToken, verifyPassword } from '../lib/security.ts';
import { Form, qs } from '../lib/validate.ts';
import { appPage } from '../views/layout.ts';
import { badge, btn, card, checkbox, colorDot, csrf, empty, field, input, pageHeader, pageParam, pagination, postBtn, select, textarea } from '../views/ui.ts';
import { issueUserToken } from './auth.ts';

const r = Router();

// ---------------------------------------------------------------------------
// Paramètres
// ---------------------------------------------------------------------------
async function settingsPage(req: Request, res: Response, errors: Record<string, string> = {}): Promise<string> {
  const s = settings();
  const tags = await all<{ id: number; label: string; color: string; n: number }>('SELECT t.*, (SELECT COUNT(*) FROM member_tags mt WHERE mt.tag_id = t.id) AS n FROM tags t ORDER BY label');
  const cfs = await all<{ id: number; key: string; label: string; type: string; required: number; public_form: number; active: number; options: string | null }>('SELECT * FROM custom_fields ORDER BY position, id');
  const sv = (k: string) => s[k];
  return appPage(req, res, 'Paramètres', html`
    ${pageHeader('Paramètres', { subtitle: 'Identité de l’association, adhésions, sécurité et intégrations.' })}
    ${Object.keys(errors).length ? html`<div class="flash flash-error"><span>${Object.values(errors)[0]}</span></div>` : ''}
    <form method="post" action="/parametres" class="stack">${csrf(req)}
      ${card('Association', html`<div class="grid-3">
          ${field('Nom', input('org_name', sv('org_name'), { required: true, maxlength: 120 }), { required: true, error: errors.org_name })}
          ${field('Forme juridique', select('org_legal_form', [['ASBL', 'ASBL'], ['AISBL', 'AISBL'], ['Fondation', "Fondation d'utilité publique"], ['Association de fait', 'Association de fait'], ['Association loi 1901', 'Association loi 1901 (FR)']], sv('org_legal_form')))}
          ${field("N° d'entreprise (BCE)", input('org_company_number', sv('org_company_number'), { maxlength: 20 }), { error: errors.org_company_number })}
        </div>
        ${field('Adresse du siège', input('org_address', sv('org_address')))}
        <div class="grid-3">${field('Code postal', input('org_postal_code', sv('org_postal_code'), { maxlength: 12 }))}${field('Localité', input('org_city', sv('org_city'), { maxlength: 100 }))}${field('Couleur principale', input('org_color', sv('org_color'), { type: 'color' }))}</div>
        <div class="grid-3">${field('E-mail de contact', input('org_email', sv('org_email'), { type: 'email' }), { error: errors.org_email, hint: 'Reçoit les notifications (nouvelles adhésions, dons…).' })}${field('Téléphone', input('org_phone', sv('org_phone'), { maxlength: 30 }))}${field('Site web', input('org_website', sv('org_website'), { maxlength: 200 }))}</div>
        <div class="grid-3">${field('IBAN de réception', input('org_iban', sv('org_iban'), { maxlength: 40 }), { error: errors.org_iban, hint: 'Affiché pour les virements + QR code.' })}${field('BIC', input('org_bic', sv('org_bic'), { maxlength: 11 }))}
          <div class="field">${checkbox('org_tax_approved', sv('org_tax_approved') === '1', 'Agréée pour les attestations fiscales', 'Agrément du SPF Finances (dons ≥ 40 €).')}</div></div>`)}

      <span id="adhesions"></span>
      ${card('Adhésions et cotisations', html`<div class="grid-3">
          ${field('Préfixe des références', input('member_ref_prefix', sv('member_ref_prefix'), { maxlength: 8, pattern: '[A-Za-z0-9]+' }), { error: errors.member_ref_prefix })}
          ${field('Période de cotisation', select('subscription_mode', [['rolling', 'Glissante (à partir du paiement)'], ['calendar', 'Année civile (1/1 → 31/12)']], sv('subscription_mode')))}
          ${field('Rétention RGPD (années)', input('gdpr_retention_years', sv('gdpr_retention_years'), { type: 'number', min: 1, max: 30 }))}
        </div>
        <div class="grid-3">
          <div class="field">${checkbox('reminders_enabled', sv('reminders_enabled') === '1', 'Relances automatiques', 'Envoi quotidien des rappels de renouvellement.')}</div>
          ${field('Relancer avant échéance (jours)', input('reminder_days_before', sv('reminder_days_before'), { maxlength: 40, pattern: '[0-9, ]*' }), { hint: 'Ex. 30,7', error: errors.reminder_days_before })}
          ${field('Relancer après échéance (jours)', input('reminder_days_after', sv('reminder_days_after'), { maxlength: 40, pattern: '[0-9, ]*' }), { hint: 'Ex. 7,30', error: errors.reminder_days_after })}
        </div>
        <div class="grid-2">
          <div class="field">${checkbox('public_signup_enabled', sv('public_signup_enabled') === '1', 'Formulaire d’adhésion en ligne', html`<a href="/adhesion" target="_blank">${config.baseUrl}/adhesion</a>`)}</div>
          <div class="field">${checkbox('public_directory_enabled', sv('public_directory_enabled') === '1', 'Annuaire public des membres', 'Seuls les membres ayant donné leur accord y figurent.')}</div>
        </div>
        ${field('Texte d’introduction du formulaire', textarea('signup_intro', sv('signup_intro'), 3, 1000))}`)}

      ${card('Facturation et dons', html`<div class="grid-3">
          ${field('Préfixe des factures', input('invoice_prefix', sv('invoice_prefix'), { maxlength: 8, pattern: '[A-Za-z0-9]+' }))}
          ${field('Délai de paiement (jours)', input('invoice_due_days', sv('invoice_due_days'), { type: 'number', min: 0, max: 120 }))}
          ${field('Préfixe des dons', input('donation_prefix', sv('donation_prefix'), { maxlength: 8, pattern: '[A-Za-z0-9]+' }))}
        </div>${field('Mentions de pied de facture', textarea('invoice_footer', sv('invoice_footer'), 2, 500))}`)}

      ${card('Sécurité', html`<div class="grid-2">
        <div class="field">${checkbox('enforce_staff_2fa', sv('enforce_staff_2fa') === '1', 'Double authentification obligatoire pour les gestionnaires', 'Fortement recommandé : les comptes sans 2FA devront l’activer à la prochaine connexion.')}</div>
        <dl class="kv small"><dt>Session</dt><dd>Déconnexion après ${config.sessionIdleMinutes} min d’inactivité, ${config.sessionAbsoluteHours} h max.</dd>
          <dt>Chiffrement</dt><dd>AES-256-GCM (n° national, IBAN, secrets 2FA)</dd><dt>Mots de passe</dt><dd>scrypt, 12 caractères min.</dd></dl></div>`)}

      <div class="form-actions sticky"><button class="btn btn-primary" type="submit">Enregistrer les paramètres</button></div>
    </form>

    <div class="grid-2">
      ${card('Catégories (tags)', html`
        ${tags.length ? html`<ul class="list compact">${tags.map((t) => html`<li>${colorDot(t.color, t.label)}<span class="muted small">${num(t.n)} membre(s)</span>${postBtn(req, `/parametres/tags/${t.id}/supprimer`, '', { tone: 'ghost', icon: 'trash', confirm: 'Supprimer cette catégorie ?' })}</li>`)}</ul>` : html`<p class="muted">Aucune catégorie.</p>`}
        <form method="post" action="/parametres/tags" class="row-form">${csrf(req)}${input('label', '', { required: true, maxlength: 40, placeholder: 'Bénévole, CA, Sponsor…' })}${input('color', '#64748b', { type: 'color' })}<button class="btn btn-secondary btn-sm" type="submit">Ajouter</button></form>`)}
      ${card('Champs personnalisés des fiches', html`
        ${cfs.length ? html`<ul class="list compact">${cfs.map((c) => html`<li><span><strong>${c.label}</strong> <code class="small">${c.key}</code></span><span class="muted small">${c.type}${c.required ? ' · obligatoire' : ''}${c.public_form ? ' · formulaire public' : ''}${c.active ? '' : ' · désactivé'}</span>
          ${postBtn(req, `/parametres/champs/${c.id}/basculer`, c.active ? 'Désactiver' : 'Activer', { tone: 'ghost' })}</li>`)}</ul>` : html`<p class="muted">Aucun champ personnalisé.</p>`}
        <form method="post" action="/parametres/champs" class="stack">${csrf(req)}
          <div class="grid-2">${field('Libellé', input('label', '', { required: true, maxlength: 80, placeholder: 'Taille de t-shirt, Allergies…' }))}${field('Type', select('type', [['text', 'Texte'], ['textarea', 'Texte long'], ['number', 'Nombre'], ['date', 'Date'], ['select', 'Liste'], ['checkbox', 'Case à cocher']], 'text'))}</div>
          ${field('Options (une par ligne, pour « Liste »)', textarea('options', '', 2, 1000))}
          <div class="actions-row">${checkbox('required', false, 'Obligatoire')}${checkbox('public_form', false, 'Sur le formulaire public')}</div>
          <div><button class="btn btn-secondary btn-sm" type="submit">Ajouter le champ</button></div>
        </form>`)}
    </div>

    <div class="grid-2">
      ${card('Intégrations', html`<dl class="kv">
        <dt>E-mails (SMTP)</dt><dd>${smtpEnabled() ? badge('Configuré', 'green') : badge('Non configuré — e-mails journalisés', 'amber')}</dd>
        <dt>Paiement en ligne</dt><dd>${stripeEnabled() ? badge('Stripe actif', 'green') : badge('Désactivé', 'gray')}</dd>
        <dt>Webhook Stripe</dt><dd><code class="small">${config.baseUrl}/webhooks/stripe</code><br><span class="muted small">Événements : checkout.session.completed, checkout.session.async_payment_succeeded</span></dd>
        <dt>Pages publiques</dt><dd><a href="/adhesion" target="_blank">/adhesion</a> · <a href="/agenda" target="_blank">/agenda</a> · <a href="/soutenir" target="_blank">/soutenir</a> · <a href="/annuaire" target="_blank">/annuaire</a> · <a href="/espace" target="_blank">/espace</a></dd>
      </dl><p class="muted small">Les clés Stripe et SMTP se configurent dans le fichier <code>.env</code> du serveur (jamais via l’interface) pour limiter leur exposition.</p>`)}
      ${card('Sauvegarde', html`<p>La base est sauvegardée automatiquement chaque jour par Supabase (Database › Backups). Vous pouvez aussi télécharger un export complet au format JSON. Les données sensibles y restent chiffrées : conservez la clé <code>SECRET_KEY</code> en lieu sûr, séparément.</p>
        <form method="post" action="/parametres/sauvegarde" class="row-form">${csrf(req)}${input('password', '', { type: 'password', required: true, autocomplete: 'current-password', placeholder: 'Votre mot de passe' })}<button class="btn btn-secondary" type="submit">Télécharger l’export</button></form>`)}
    </div>`);
}

r.get('/parametres', requirePerm('settings'), async (req, res) => void res.send(await settingsPage(req, res)));

const TEXT_KEYS: Record<string, number> = {
  org_name: 120, org_legal_form: 40, org_address: 200, org_postal_code: 12, org_city: 100, org_phone: 30, org_website: 200, org_bic: 11,
  member_ref_prefix: 8, signup_intro: 1000, invoice_prefix: 8, invoice_footer: 500, donation_prefix: 8,
};
const BOOL_KEYS = ['org_tax_approved', 'reminders_enabled', 'public_signup_enabled', 'public_directory_enabled', 'enforce_staff_2fa'];

r.post('/parametres', requirePerm('settings'), async (req, res) => {
  const f = new Form(req.body);
  const values: Record<string, string> = {};
  for (const [k, max] of Object.entries(TEXT_KEYS)) values[k] = f.text(k, { max, required: k === 'org_name' }) ?? '';
  for (const k of ['member_ref_prefix', 'invoice_prefix', 'donation_prefix']) if (values[k] && !/^[A-Za-z0-9]+$/.test(values[k])) f.error(k, 'Lettres et chiffres uniquement.');
  values.org_email = f.email('org_email') ?? '';
  const cn = f.text('org_company_number', { max: 20 });
  if (cn && !isValidCompanyNumber(cn)) f.error('org_company_number', "Numéro d'entreprise invalide.");
  values.org_company_number = cn ? formatCompanyNumber(cn) : '';
  const iban = f.text('org_iban', { max: 40 });
  if (iban && !isValidIban(iban)) f.error('org_iban', 'IBAN invalide.');
  values.org_iban = iban ? normalizeIban(iban) : '';
  values.org_bic = values.org_bic.toUpperCase();
  values.org_color = f.color('org_color', '#4f46e5');
  values.subscription_mode = f.oneOf('subscription_mode', ['rolling', 'calendar'] as const) ?? 'rolling';
  for (const k of ['reminder_days_before', 'reminder_days_after']) {
    const v = (f.text(k, { max: 40 }) ?? '').replace(/\s+/g, '');
    if (v && !/^\d{1,3}(,\d{1,3})*$/.test(v)) f.error(k, 'Format attendu : 30,7');
    values[k] = v;
  }
  values.gdpr_retention_years = String(f.int('gdpr_retention_years', { min: 1, max: 30 }) ?? 7);
  values.invoice_due_days = String(f.int('invoice_due_days', { min: 0, max: 120 }) ?? 30);
  for (const k of BOOL_KEYS) values[k] = f.bool(k) ? '1' : '0';
  if (!f.ok) return void res.status(400).send(await settingsPage(req, res, f.errors));
  const before = settings();
  const changed = Object.keys(values).filter((k) => before[k] !== values[k]);
  for (const [k, v] of Object.entries(values)) await setSetting(k, v);
  await audit(req, 'settings.updated', 'settings', null, { keys: changed });
  flash(res, 'success', 'Paramètres enregistrés.');
  res.redirect('/parametres');
});

r.post('/parametres/tags', requirePerm('settings'), async (req, res) => {
  const f = new Form(req.body);
  const label = f.text('label', { required: true, max: 40 });
  if (label) {
    await run('INSERT INTO tags (label, color) VALUES (?, ?) ON CONFLICT DO NOTHING', label, f.color('color', '#64748b'));
    await audit(req, 'tag.created', 'tag', null, { label });
  }
  res.redirect('/parametres');
});

r.post('/parametres/tags/:id/supprimer', requirePerm('settings'), async (req, res) => {
  await run('DELETE FROM tags WHERE id = ?', Number(req.params.id));
  await audit(req, 'tag.deleted', 'tag', Number(req.params.id));
  res.redirect('/parametres');
});

r.post('/parametres/champs', requirePerm('settings'), async (req, res) => {
  const f = new Form(req.body);
  const label = f.text('label', { required: true, max: 80 });
  const type = f.oneOf('type', ['text', 'textarea', 'number', 'date', 'select', 'checkbox'] as const) ?? 'text';
  const options = f.text('options', { max: 1000 });
  if (!label || (type === 'select' && !options)) {
    flash(res, 'error', type === 'select' ? 'Indiquez les options de la liste.' : 'Libellé requis.');
    return void res.redirect('/parametres');
  }
  let key = label.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30) || 'champ';
  while (await get('SELECT 1 FROM custom_fields WHERE key = ?', key)) key = `${key}_${randomToken(2).toLowerCase().replace(/[^a-z0-9]/g, '')}`;
  await run('INSERT INTO custom_fields (key, label, type, options, required, public_form, position) VALUES (?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(position),0)+1 FROM custom_fields))',
    key, label, type, options, f.bool('required'), f.bool('public_form'));
  await audit(req, 'custom_field.created', 'custom_field', null, { key });
  flash(res, 'success', 'Champ ajouté aux fiches adhérents.');
  res.redirect('/parametres');
});

r.post('/parametres/champs/:id/basculer', requirePerm('settings'), async (req, res) => {
  await run('UPDATE custom_fields SET active = 1 - active WHERE id = ?', Number(req.params.id));
  await audit(req, 'custom_field.toggled', 'custom_field', Number(req.params.id));
  res.redirect('/parametres');
});

r.post('/parametres/sauvegarde', requirePerm('settings'), async (req, res) => {
  const row = await get<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = ?', req.user!.id);
  if (await rateLimited(`backup:${req.user!.id}`, 5, 3600_000) || !(await verifyPassword(new Form(req.body).raw('password'), row?.password_hash))) {
    await audit(req, 'backup.denied', 'settings', null);
    flash(res, 'error', 'Mot de passe incorrect.');
    return void res.redirect('/parametres');
  }
  // Export JSON complet (portabilité). Les sauvegardes physiques sont assurées par Supabase.
  const out: Record<string, unknown[]> = {};
  for (const t of EXPORT_TABLES) out[t] = await all(`SELECT * FROM ${t} ORDER BY 1`);
  for (const u of out.users as { password_hash?: unknown; totp_secret_enc?: unknown }[]) {
    delete u.password_hash;
    delete u.totp_secret_enc;
  }
  await audit(req, 'backup.downloaded', 'settings', null);
  res.setHeader('Content-Disposition', `attachment; filename="socius-export-${today()}.json"`);
  res.json({ exported_at: new Date().toISOString(), note: 'Les champs *_enc restent chiffrés (clé SECRET_KEY).', tables: out });
});

const EXPORT_TABLES = [
  'settings', 'member_types', 'members', 'tags', 'member_tags', 'custom_fields', 'users', 'bank_accounts', 'payments', 'subscriptions',
  'payment_requests', 'donations', 'events', 'event_registrations', 'invoices', 'invoice_lines', 'expenses', 'stock_items', 'stock_moves',
  'documents', 'mailings', 'email_outbox', 'audit_log',
];

// ---------------------------------------------------------------------------
// Utilisateurs (gestionnaires)
// ---------------------------------------------------------------------------
const STAFF_ROLES: Role[] = ['admin', 'tresorier', 'secretaire', 'lecteur'];

r.get('/utilisateurs', requirePerm('users'), async (req, res) => {
  const users = await all<{ id: number; email: string; name: string; role: Role; active: number; totp_enabled: number; last_login_at: string | null; password_hash: string | null; locked_until: string | null }>(
    "SELECT * FROM users WHERE role <> 'membre' ORDER BY active DESC, name");
  const members = await scalar("SELECT COUNT(*) FROM users WHERE role = 'membre' AND password_hash IS NOT NULL");
  res.send(appPage(req, res, 'Utilisateurs', html`
    ${pageHeader('Utilisateurs', { subtitle: `Comptes des gestionnaires (${num(members)} membres ont par ailleurs activé leur espace membre).` })}
    <div class="grid-2-1">
      ${card('', html`<table class="table"><thead><tr><th>Utilisateur</th><th>Rôle</th><th>2FA</th><th>Dernière connexion</th><th></th></tr></thead><tbody>
        ${users.map((u) => html`<tr><td><strong>${u.name}</strong><div class="muted small">${u.email}</div></td>
          <td>${u.id === req.user!.id ? ROLE_LABELS[u.role] : html`<form method="post" action="/utilisateurs/${u.id}/role" class="inline">${csrf(req)}${select('role', STAFF_ROLES.map((r) => [r, ROLE_LABELS[r]]), u.role, { autosubmit: true })}</form>`}</td>
          <td>${u.totp_enabled ? badge('Activée', 'green') : badge('Non', 'amber')}</td>
          <td>${!u.active ? badge('Désactivé', 'gray') : !u.password_hash ? badge('Invitation envoyée', 'blue') : u.locked_until && u.locked_until > sqlNow() ? badge('Verrouillé', 'red') : fmtDateTime(u.last_login_at)}</td>
          <td class="right nowrap">${u.id !== req.user!.id ? html`
            ${u.totp_enabled ? postBtn(req, `/utilisateurs/${u.id}/reset-2fa`, 'Réinit. 2FA', { tone: 'ghost', confirm: 'Réinitialiser la double authentification de cet utilisateur ?' }) : ''}
            ${!u.password_hash && u.active ? postBtn(req, `/utilisateurs/${u.id}/reinviter`, 'Renvoyer', { tone: 'ghost' }) : ''}
            ${postBtn(req, `/utilisateurs/${u.id}/actif`, u.active ? 'Désactiver' : 'Réactiver', { tone: 'ghost', confirm: u.active ? 'Désactiver ce compte ? Ses sessions seront fermées.' : undefined })}` : badge('Vous', 'violet')}</td></tr>`)}
      </tbody></table>`, { flush: true })}
      ${card('Inviter un gestionnaire', html`<form method="post" action="/utilisateurs" class="stack">${csrf(req)}
        ${field('Nom', input('name', '', { required: true, maxlength: 100 }))}
        ${field('E-mail', input('email', '', { type: 'email', required: true }))}
        ${field('Rôle', select('role', STAFF_ROLES.map((r) => [r, ROLE_LABELS[r]]), 'secretaire'))}
        <button class="btn btn-primary" type="submit">Envoyer l’invitation</button></form>
        <dl class="kv small roles"><dt>Administrateur</dt><dd>Tout, y compris paramètres, utilisateurs et journal d’audit.</dd><dt>Trésorier</dt><dd>Adhérents, cotisations, finances, données sensibles.</dd>
          <dt>Secrétaire</dt><dd>Adhérents, événements, e-mailings ; finances en lecture.</dd><dt>Lecture seule</dt><dd>Consultation uniquement.</dd></dl>`)}
    </div>`));
});

r.post('/utilisateurs', requirePerm('users'), async (req, res) => {
  const f = new Form(req.body);
  const name = f.text('name', { required: true, max: 100 });
  const email = f.email('email', { required: true });
  const role = f.oneOf('role', STAFF_ROLES) ?? 'lecteur';
  if (!f.ok) {
    flash(res, 'error', Object.values(f.errors)[0]);
    return void res.redirect('/utilisateurs');
  }
  if (await get('SELECT 1 FROM users WHERE email = ?', email)) {
    flash(res, 'error', 'Un compte existe déjà avec cette adresse.');
    return void res.redirect('/utilisateurs');
  }
  const id = (await run('INSERT INTO users (email, name, role) VALUES (?, ?, ?)', email, name, role)).id;
  await sendInvite(id, email!, name!);
  await audit(req, 'user.invited', 'user', id, { role });
  flash(res, 'success', 'Invitation envoyée.');
  res.redirect('/utilisateurs');
});

async function sendInvite(id: number, email: string, name: string): Promise<void> {
  const link = await issueUserToken(id, 'invite');
  await queueEmail({ to: email, subject: `Invitation — ${settings().org_name}`, kind: 'security',
    text: `Bonjour ${name},\n\nVous êtes invité(e) à rejoindre l'espace de gestion de ${settings().org_name}.\nChoisissez votre mot de passe (lien valable 7 jours) :\n${link}\n\nNous vous recommandons d'activer la double authentification dès votre première connexion.` });
}

const loadStaff = async (req: Request) => {
  const u = await get<{ id: number; email: string; name: string; role: Role; active: number }>("SELECT * FROM users WHERE id = ? AND role <> 'membre'", Number(req.params.id));
  if (!u || u.id === req.user!.id) throw new NotFoundError('Utilisateur');
  return u;
};

const adminsLeft = async (exceptId: number) => await scalar("SELECT COUNT(*) FROM users WHERE role = 'admin' AND active = 1 AND id <> ?", exceptId);

r.post('/utilisateurs/:id/role', requirePerm('users'), async (req, res) => {
  const u = await loadStaff(req);
  const role = new Form(req.body).oneOf('role', STAFF_ROLES);
  if (role && role !== u.role) {
    if (u.role === 'admin' && !await adminsLeft(u.id)) flash(res, 'error', 'Il doit rester au moins un administrateur.');
    else {
      await run('UPDATE users SET role = ? WHERE id = ?', role, u.id);
      await revokeUserSessions(u.id);
      await audit(req, 'user.role_changed', 'user', u.id, { from: u.role, to: role });
      flash(res, 'success', 'Rôle modifié.');
    }
  }
  res.redirect('/utilisateurs');
});

r.post('/utilisateurs/:id/actif', requirePerm('users'), async (req, res) => {
  const u = await loadStaff(req);
  if (u.active && u.role === 'admin' && !await adminsLeft(u.id)) {
    flash(res, 'error', 'Il doit rester au moins un administrateur actif.');
    return void res.redirect('/utilisateurs');
  }
  await run('UPDATE users SET active = ?, failed_logins = 0, locked_until = NULL WHERE id = ?', u.active ? 0 : 1, u.id);
  if (u.active) await revokeUserSessions(u.id);
  await audit(req, u.active ? 'user.deactivated' : 'user.reactivated', 'user', u.id);
  res.redirect('/utilisateurs');
});

r.post('/utilisateurs/:id/reset-2fa', requirePerm('users'), async (req, res) => {
  const u = await loadStaff(req);
  await run('UPDATE users SET totp_enabled = 0, totp_secret_enc = NULL, totp_last_step = 0 WHERE id = ?', u.id);
  await revokeUserSessions(u.id);
  await audit(req, 'user.mfa_reset', 'user', u.id);
  flash(res, 'success', 'Double authentification réinitialisée.');
  res.redirect('/utilisateurs');
});

r.post('/utilisateurs/:id/reinviter', requirePerm('users'), async (req, res) => {
  const u = await loadStaff(req);
  await sendInvite(u.id, u.email, u.name);
  await audit(req, 'user.reinvited', 'user', u.id);
  flash(res, 'success', 'Invitation renvoyée.');
  res.redirect('/utilisateurs');
});

// ---------------------------------------------------------------------------
// Journal d'audit
// ---------------------------------------------------------------------------
r.get('/audit', requirePerm('audit'), async (req, res) => {
  const q = qs(req.query.q);
  const page = pageParam(req);
  const where = q ? 'WHERE action ILIKE ? OR user_label ILIKE ? OR ip ILIKE ? OR entity ILIKE ?' : "WHERE ? = ''";
  const params = q ? [`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`] : [''];
  if (req.query.format === 'csv') {
    const rows = await all<{ at: string; user_label: string; ip: string; action: string; entity: string; entity_id: number; details: string }>(`SELECT * FROM audit_log ${where} ORDER BY id DESC LIMIT 50000`, ...params);
    await audit(req, 'audit.exported', 'audit', null);
    return void sendCsv(res, `audit-${today()}.csv`, ['Date (UTC)', 'Utilisateur', 'IP', 'Action', 'Objet', 'ID', 'Détails'], rows.map((a) => [a.at, a.user_label, a.ip, a.action, a.entity, a.entity_id, a.details]));
  }
  const total = await scalar(`SELECT COUNT(*) FROM audit_log ${where}`, ...params);
  const rows = await all<{ at: string; user_label: string; ip: string | null; action: string; entity: string | null; entity_id: number | null; details: string | null }>(
    `SELECT * FROM audit_log ${where} ORDER BY id DESC LIMIT 50 OFFSET ?`, ...params, (page - 1) * 50);
  const link = (entity: string | null, id: number | null) => {
    const base = { member: '/adherents', event: '/evenements', invoice: '/factures', donation: '/dons', expense: '/depenses', stock_item: '/inventaire', mailing: '/emailings' }[entity ?? ''];
    return base && id ? html`<a href="${base}/${id}">${entity} #${id}</a>` : html`${entity ?? ''}${id ? ` #${id}` : ''}`;
  };
  res.send(appPage(req, res, "Journal d'audit", html`
    ${pageHeader("Journal d'audit", { subtitle: 'Traçabilité de toutes les actions sensibles (connexions, modifications, exports, accès aux données personnelles). Le journal ne peut pas être modifié depuis l’interface.',
      actions: html`${btn('Historique des données', '/audit/historique', { icon: 'refresh', tone: 'ghost' })}${btn('Export CSV', `/audit?format=csv&q=${encodeURIComponent(q)}`, { icon: 'download', tone: 'ghost' })}` })}
    <form class="filters" method="get"><input type="search" name="q" value="${q}" placeholder="Action (ex. auth.login_failed), utilisateur, IP…" maxlength="100"><button class="btn btn-secondary">Filtrer</button></form>
    ${card('', rows.length ? html`<table class="table"><thead><tr><th>Date</th><th>Utilisateur</th><th>IP</th><th>Action</th><th>Objet</th><th>Détails</th></tr></thead><tbody>
      ${rows.map((a) => html`<tr><td class="nowrap muted">${fmtDateTime(a.at)}</td><td>${a.user_label}</td><td class="muted">${a.ip ?? ''}</td>
        <td><code class="${/failed|denied|locked|rejected|too_many/.test(a.action) ? 'neg' : ''}">${a.action}</code></td><td>${link(a.entity, a.entity_id)}</td><td class="muted small truncate">${a.details ?? ''}</td></tr>`)}
    </tbody></table>${pagination(req, page, total, 50)}` : empty('Aucune entrée', ''), { flush: true })}`));
});

// Historique automatique de toutes les modifications (table data_history, alimentée par la base)
const HISTORY_TABLES = ['members', 'subscriptions', 'payments', 'donations', 'invoices', 'invoice_lines', 'expenses', 'events', 'event_registrations',
  'member_types', 'users', 'settings', 'bank_accounts', 'payment_requests', 'stock_items', 'stock_moves', 'documents', 'mailings', 'tags', 'member_tags', 'custom_fields'];

r.get('/audit/historique', requirePerm('audit'), async (req, res) => {
  const table = HISTORY_TABLES.includes(qs(req.query.table)) ? qs(req.query.table) : '';
  const rowId = /^\d{1,12}$/.test(qs(req.query.id)) ? qs(req.query.id) : '';
  const page = pageParam(req);
  const where = 'WHERE (? = \'\' OR table_name = ?) AND (? = \'\' OR row_id = ?)';
  const params = [table, table, rowId, rowId];
  const total = await scalar(`SELECT COUNT(*) FROM data_history ${where}`, ...params);
  const rows = await all<{ at: string; table_name: string; row_id: string | null; operation: string; app_user: string | null; old_data: Record<string, unknown> | null; new_data: Record<string, unknown> | null }>(
    `SELECT to_char(at at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS') AS at, table_name, row_id, operation, app_user, old_data, new_data FROM data_history ${where} ORDER BY id DESC LIMIT 50 OFFSET ?`, ...params, (page - 1) * 50);
  const masked = (k: string) => /_enc$/.test(k);
  const diff = (o: Record<string, unknown> | null, n: Record<string, unknown> | null) => {
    const keys = [...new Set([...Object.keys(o ?? {}), ...Object.keys(n ?? {})])].filter((k) => k !== 'updated_at' && JSON.stringify(o?.[k]) !== JSON.stringify(n?.[k]));
    const show = (v: unknown, k: string) => (v === null || v === undefined ? '∅' : masked(k) ? '•••• (chiffré)' : String(typeof v === 'object' ? JSON.stringify(v) : v).slice(0, 80));
    return html`${keys.slice(0, 12).map((k) => html`<div class="small"><code>${k}</code> ${o ? html`<span class="neg">${show(o[k], k)}</span> → ` : ''}<span class="pos">${show(n?.[k], k)}</span></div>`)}${keys.length > 12 ? html`<div class="muted small">… ${keys.length - 12} autres champs</div>` : ''}`;
  };
  res.send(appPage(req, res, 'Historique des données', html`
    ${pageHeader('Historique des données', { crumbs: [["Journal d'audit", '/audit']], subtitle: 'Chaque création, modification et suppression est enregistrée automatiquement par la base de données, avec la valeur avant et après. Cet historique ne peut être ni modifié ni effacé.' })}
    <form class="filters" method="get">
      <select name="table" data-autosubmit><option value="">Toutes les tables</option>${HISTORY_TABLES.map((t) => html`<option value="${t}" ${t === table ? 'selected' : ''}>${t}</option>`)}</select>
      <input type="number" name="id" value="${rowId}" placeholder="Identifiant de la ligne" min="1">
      <button class="btn btn-secondary">Filtrer</button>
    </form>
    ${card('', rows.length ? html`<table class="table"><thead><tr><th>Date (UTC)</th><th>Utilisateur</th><th>Table</th><th>Opération</th><th>Changements</th></tr></thead><tbody>
      ${rows.map((h) => html`<tr><td class="nowrap muted">${fmtDateTime(h.at)}</td><td class="small">${h.app_user ?? html`<span class="muted">système / public</span>`}</td>
        <td><a href="?table=${h.table_name}&id=${h.row_id ?? ''}">${h.table_name} #${h.row_id ?? ''}</a></td>
        <td>${badge({ INSERT: 'Création', UPDATE: 'Modification', DELETE: 'Suppression' }[h.operation] ?? h.operation, h.operation === 'DELETE' ? 'red' : h.operation === 'INSERT' ? 'green' : 'blue')}</td>
        <td>${diff(h.old_data, h.new_data)}</td></tr>`)}
    </tbody></table>${pagination(req, page, total, 50)}` : empty('Aucune modification', ''), { flush: true })}`));
});

export default r;
