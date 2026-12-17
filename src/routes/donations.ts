import { Router, type Request, type Response } from 'express';
import { all, get, nextRef, run, scalar, setting, settings, tx } from '../db/index.ts';
import { audit, can, flash, NotFoundError, requirePerm } from '../lib/auth.ts';
import { isValidNationalId } from '../lib/belgium.ts';
import { sendCsv } from '../lib/csv.ts';
import { COUNTRIES, eur, fmtDate, moneyInput, num, today } from '../lib/format.ts';
import { html } from '../lib/html.ts';
import { queueEmail } from '../lib/mailer.ts';
import { decrypt, encrypt, mask } from '../lib/security.ts';
import { Form, qs } from '../lib/validate.ts';
import { createPaymentRequest, defaultAccount, paymentLink } from '../services/payments.ts';
import { appPage, printPage } from '../views/layout.ts';
import {
  badge, btn, card, checkbox, csrf, empty, field, input, moneyInputField, pageHeader, PAYMENT_METHODS, postBtn, select, stat, statusBadge, textarea, type Tone,
} from '../views/ui.ts';
import { documentsCard } from './documents.ts';

const r = Router();

const STATUS: Record<string, [string, Tone]> = {
  promise: ['Promesse', 'amber'],
  validated: ['Validé', 'blue'],
  paid: ['Payé', 'green'],
  cancelled: ['Annulé', 'gray'],
};

interface Donation {
  id: number; ref: string; member_id: number | null; donor_name: string; donor_company: string | null; donor_company_number: string | null; donor_email: string | null;
  donor_address: string | null; donor_postal_code: string | null; donor_city: string | null; donor_region: string | null; donor_country: string | null;
  donor_national_id_enc: string | null; amount_cents: number; date: string; status: string; project: string | null; note: string | null; anonymous: number; created_at: string;
}

const TAX_MIN = 4000; // 40 € par année civile (Belgique)

r.get('/', requirePerm('finance:read'), async (req, res) => {
  const year = qs(req.query.annee) || today().slice(0, 4);
  const status = qs(req.query.statut);
  const rows = await all<Donation>(
    `SELECT * FROM donations WHERE substr(date,1,4) = ? ${status in STATUS ? 'AND status = ?' : "AND ? = ''"} ORDER BY date DESC, id DESC LIMIT 500`, year, status in STATUS ? status : '');
  const paid = await scalar("SELECT COALESCE(SUM(amount_cents),0) FROM donations WHERE status = 'paid' AND substr(date,1,4) = ?", year);
  const pending = await scalar("SELECT COALESCE(SUM(amount_cents),0) FROM donations WHERE status IN ('promise','validated') AND substr(date,1,4) = ?", year);
  const donors = await scalar("SELECT COUNT(DISTINCT COALESCE(donor_email, donor_name)) FROM donations WHERE status = 'paid' AND substr(date,1,4) = ?", year);
  const years = (await all<{ y: string }>('SELECT DISTINCT substr(date,1,4) AS y FROM donations ORDER BY y DESC')).map((x) => x.y);
  if (!years.includes(year)) years.unshift(year);
  res.send(appPage(req, res, 'Dons', html`
    ${pageHeader('Dons', { subtitle: 'Suivi des dons, promesses et attestations fiscales.',
      actions: html`${btn('Page de don publique', '/soutenir', { icon: 'globe', tone: 'ghost', target: '_blank' })}${btn('Attestations fiscales', `/dons/attestations?annee=${year}`, { icon: 'invoice', tone: 'ghost' })}${can(req.user, 'finance:write') ? btn('Nouveau don', '/dons/nouveau', { icon: 'plus', tone: 'primary' }) : ''}` })}
    <div class="stats">${stat(`Dons encaissés ${year}`, eur(paid), { tone: 'green' })}${stat('Promesses en cours', eur(pending), { tone: 'amber' })}${stat('Donateurs', num(donors))}</div>
    <form class="filters" method="get">${select('annee', years.map((y) => [y, y]), year, { autosubmit: true })}${select('statut', Object.entries(STATUS).map(([k, v]) => [k, v[0]]), status, { empty: 'Tous statuts', autosubmit: true })}</form>
    ${card('', rows.length ? html`<table class="table table-hover"><thead><tr><th>Réf.</th><th>Donateur</th><th>Date</th><th>Projet</th><th>Statut</th><th class="right">Montant</th></tr></thead><tbody>
      ${rows.map((d) => html`<tr data-href="/dons/${d.id}"><td><a href="/dons/${d.id}">${d.ref}</a></td><td>${d.donor_name}${d.anonymous ? html` ${badge('anonyme', 'gray')}` : ''}<div class="muted small">${d.donor_email ?? ''}</div></td>
        <td>${fmtDate(d.date)}</td><td>${d.project ?? '—'}</td><td>${statusBadge(STATUS, d.status)}</td><td class="right">${eur(d.amount_cents)}</td></tr>`)}
    </tbody></table>` : empty('Aucun don', `Aucun don enregistré en ${year}.`), { flush: true })}
  `));
});

async function donationForm(req: Request, res: Response, v: Record<string, string>, errors: Record<string, string> = {}): Promise<string> {
  return appPage(req, res, 'Nouveau don', html`
    ${pageHeader('Enregistrer un don', { crumbs: [['Dons', '/dons']] })}
    <form method="post" class="card card-body stack">${csrf(req)}
      <div class="grid-3">
        ${field('Montant', moneyInputField('amount', v.amount ?? '', true), { required: true, error: errors.amount })}
        ${field('Date', input('date', v.date ?? today(), { type: 'date', required: true }), { error: errors.date })}
        ${field('Statut', select('status', [['paid', 'Payé (encaissé)'], ['validated', 'Validé (à recevoir)'], ['promise', 'Promesse']], v.status ?? 'paid'))}
      </div>
      <div class="grid-2">
        ${field('Nom du donateur', input('donor_name', v.donor_name, { required: true, maxlength: 120 }), { required: true, error: errors.donor_name })}
        ${field('Organisation', input('donor_company', v.donor_company, { maxlength: 120 }))}
      </div>
      <div class="grid-2">${field('E-mail', input('donor_email', v.donor_email, { type: 'email' }), { error: errors.donor_email })}${field('Projet / affectation', input('project', v.project, { maxlength: 120 }))}</div>
      ${field('Adresse', input('donor_address', v.donor_address))}
      <div class="grid-3">${field('Code postal', input('donor_postal_code', v.donor_postal_code, { maxlength: 12 }))}${field('Localité', input('donor_city', v.donor_city, { maxlength: 100 }))}
        ${field('N° de registre national', input('national_id', v.national_id, { maxlength: 20, autocomplete: 'off' }), { error: errors.national_id, hint: 'Requis pour l’attestation fiscale. Chiffré.' })}</div>
      <div class="grid-2">
        ${field('Moyen de paiement (si payé)', select('method', Object.entries(PAYMENT_METHODS).filter(([k]) => k !== 'stripe') as [string, string][], v.method ?? 'transfer'))}
        ${field('Compte', select('account_id', (await all<{ id: number; label: string }>('SELECT id, label FROM bank_accounts WHERE active = 1')).map((a) => [a.id, a.label]), v.account_id))}
      </div>
      ${field('Note', textarea('note', v.note, 2, 500))}
      ${checkbox('anonymous', v.anonymous, 'Don anonyme (ne pas citer le donateur)')}
      <div class="form-actions"><button class="btn btn-primary" type="submit">Enregistrer</button><a class="btn btn-ghost" href="/dons">Annuler</a></div>
    </form>`);
}

r.get('/nouveau', requirePerm('finance:write'), async (req, res) => void res.send(await donationForm(req, res, {})));

r.post('/nouveau', requirePerm('finance:write'), async (req, res) => {
  const f = new Form(req.body);
  const amount = f.money('amount', { required: true, min: 1 });
  const date = f.date('date', { required: true });
  const status = f.oneOf('status', ['paid', 'validated', 'promise'] as const) ?? 'paid';
  const name = f.text('donor_name', { required: true, max: 120 });
  const email = f.email('donor_email');
  const nid = f.text('national_id', { max: 20 });
  if (nid && !isValidNationalId(nid)) f.error('national_id', 'Numéro invalide.');
  if (!f.ok) return void res.status(400).send(await donationForm(req, res, f.body as Record<string, string>, f.errors));
  const member = email ? await get<{ id: number }>('SELECT id FROM members WHERE email = ? AND anonymized_at IS NULL', email) : undefined;
  const id = await tx(async () => {
    const did = (await run(
      `INSERT INTO donations (ref, member_id, donor_name, donor_company, donor_email, donor_address, donor_postal_code, donor_city, donor_national_id_enc, amount_cents, date, status, project, note, anonymous)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      await nextRef('donation', setting('donation_prefix') || 'DON'), member?.id ?? null, name, f.text('donor_company', { max: 120 }), email, f.text('donor_address'),
      f.text('donor_postal_code', { max: 12 }), f.text('donor_city', { max: 100 }), nid ? encrypt(nid.replace(/\D/g, '')) : null, amount, date, status,
      f.text('project', { max: 120 }), f.text('note', { max: 500 }), f.bool('anonymous'),
    )).id;
    if (status === 'paid') {
      const method = f.oneOf('method', Object.keys(PAYMENT_METHODS)) ?? 'transfer';
      await run("INSERT INTO payments (account_id, date, amount_cents, method, label, category, donation_id, member_id, created_by) VALUES (?, ?, ?, ?, ?, 'donation', ?, ?, ?)",
        f.int('account_id') ?? await defaultAccount(method), date, amount, method, `Don ${name}`, did, member?.id ?? null, req.user!.id);
    }
    return did;
  });
  await audit(req, 'donation.created', 'donation', id, { amount });
  flash(res, 'success', 'Don enregistré.');
  res.redirect(`/dons/${id}`);
});

const loadDonation = async (req: Request): Promise<Donation> => {
  const d = await get<Donation>('SELECT * FROM donations WHERE id = ?', Number(req.params.id));
  if (!d) throw new NotFoundError('Don');
  return d;
};

r.get('/attestations', requirePerm('finance:read'), async (req, res) => {
  const year = qs(req.query.annee) || String(Number(today().slice(0, 4)) - 1);
  const s = settings();
  const donors = await all<{ key: string; donor_name: string; donor_email: string | null; total: number; n: number; has_nid: number }>(
    `SELECT LOWER(COALESCE(donor_email, donor_name)) AS key, MAX(donor_name) AS donor_name, MAX(donor_email) AS donor_email, SUM(amount_cents) AS total, COUNT(*) AS n,
       MAX(CASE WHEN donor_national_id_enc IS NOT NULL THEN 1 ELSE 0 END) AS has_nid
     FROM donations WHERE status = 'paid' AND substr(date,1,4) = ? GROUP BY key ORDER BY total DESC`, year);
  res.send(appPage(req, res, 'Attestations fiscales', html`
    ${pageHeader(`Attestations fiscales ${year}`, { crumbs: [['Dons', '/dons']], subtitle: 'Dons cumulés par donateur sur l’année civile (seuil légal : 40 €).',
      actions: btn('Export CSV (Belcotax)', `/dons/attestations.csv?annee=${year}`, { icon: 'download', tone: 'ghost' }) })}
    ${s.org_tax_approved !== '1' ? html`<div class="flash flash-error"><span>L'association n'est pas marquée comme agréée pour délivrer des attestations fiscales (Paramètres &gt; Association). Seul un organisme agréé par le SPF Finances peut délivrer ces attestations.</span></div>` : ''}
    <div class="flash flash-info"><span>Depuis 2024, les attestations (281.71) doivent être introduites électroniquement via Belcotax-on-web et mentionner le numéro de registre national du donateur. Utilisez l'export CSV pour préparer l'envoi.</span></div>
    <form class="filters" method="get">${input('annee', year, { type: 'number', min: 2000, max: 2100 })}<button class="btn btn-secondary">Afficher</button></form>
    ${card('', donors.length ? html`<table class="table"><thead><tr><th>Donateur</th><th>Dons</th><th>N° national</th><th class="right">Total</th><th></th></tr></thead><tbody>
      ${donors.map((d) => html`<tr><td>${d.donor_name}<div class="muted small">${d.donor_email ?? ''}</div></td><td>${d.n}</td><td>${d.has_nid ? badge('présent', 'green') : badge('manquant', 'amber')}</td>
        <td class="right">${eur(d.total)}</td><td class="right">${d.total >= TAX_MIN ? btn('Attestation', `/dons/attestation?annee=${year}&donateur=${encodeURIComponent(d.key)}`, { icon: 'printer', tone: 'ghost', target: '_blank' }) : html`<span class="muted small">&lt; 40 €</span>`}</td></tr>`)}
    </tbody></table>` : empty('Aucun don payé', `Aucun don encaissé en ${year}.`), { flush: true })}`));
});

async function donorDonations(year: string, key: string): Promise<Donation[]> {
  return await all<Donation>("SELECT * FROM donations WHERE status = 'paid' AND substr(date,1,4) = ? AND LOWER(COALESCE(donor_email, donor_name)) = ? ORDER BY date", year, key.toLowerCase());
}

r.get('/attestations.csv', requirePerm('finance:read'), async (req, res) => {
  const year = qs(req.query.annee) || today().slice(0, 4);
  const keys = await all<{ key: string }>("SELECT DISTINCT LOWER(COALESCE(donor_email, donor_name)) AS key FROM donations WHERE status = 'paid' AND substr(date,1,4) = ?", year);
  const rows: unknown[][] = [];
  for (const { key } of keys) {
    const ds = await donorDonations(year, key);
    const total = ds.reduce((s, d) => s + d.amount_cents, 0);
    if (total < TAX_MIN) continue;
    const last = ds[ds.length - 1];
    const nid = ds.map((d) => decrypt(d.donor_national_id_enc)).find(Boolean) ?? '';
    rows.push([last.donor_name, nid, last.donor_address, last.donor_postal_code, last.donor_city, last.donor_country, (total / 100).toFixed(2).replace('.', ','), ds.map((d) => d.ref).join(' ')]);
  }
  await audit(req, 'donation.tax_export', 'donation', null, { year, count: rows.length });
  sendCsv(res, `attestations-fiscales-${year}.csv`, ['Nom', 'N° national', 'Adresse', 'Code postal', 'Localité', 'Pays', 'Montant total', 'Références'], rows);
});

r.get('/attestation', requirePerm('finance:read'), async (req, res) => {
  const year = qs(req.query.annee);
  const ds = await donorDonations(year, qs(req.query.donateur));
  if (!ds.length) throw new NotFoundError('Donateur');
  const total = ds.reduce((s, d) => s + d.amount_cents, 0);
  const d = ds[ds.length - 1];
  const nid = ds.map((x) => decrypt(x.donor_national_id_enc)).find(Boolean) ?? '';
  const o = settings();
  await audit(req, 'donation.tax_certificate', 'donation', d.id, { year });
  res.send(printPage(`Attestation ${year}`, html`<div class="doc">
    <header class="doc-head"><div><h1>${o.org_name}</h1><p>${o.org_legal_form}${o.org_company_number ? ` · BCE ${o.org_company_number}` : ''}</p><p class="muted">${o.org_address}<br>${o.org_postal_code} ${o.org_city}</p></div>
      <div class="right"><h2>Attestation de dons</h2><p>Année ${year}</p><p class="muted small">Modèle 281.71</p></div></header>
    <section class="doc-to"><span class="muted">Donateur</span><strong>${d.donor_name}</strong>${d.donor_company ? html`<span>${d.donor_company}</span>` : ''}<span>${d.donor_address ?? ''}</span><span>${d.donor_postal_code ?? ''} ${d.donor_city ?? ''}</span>${nid ? html`<span>N° national : ${nid}</span>` : html`<span class="neg">N° national manquant</span>`}</section>
    <p>Nous attestons avoir reçu de la personne susmentionnée, durant l'année ${year}, à titre de don(s), sans aucune contrepartie, la somme totale de :</p>
    <p class="price-xl center">${eur(total)}</p>
    <table class="doc-table"><thead><tr><th>Référence</th><th>Date</th><th class="right">Montant</th></tr></thead><tbody>${ds.map((x) => html`<tr><td>${x.ref}</td><td>${fmtDate(x.date)}</td><td class="right">${eur(x.amount_cents)}</td></tr>`)}</tbody></table>
    <p class="muted small">Attestation délivrée en vertu de l'article 145/33 du Code des impôts sur les revenus 1992. ${o.org_tax_approved === '1' ? '' : 'ATTENTION : organisme non marqué comme agréé dans les paramètres.'}</p>
    <div class="signature"><p>Fait à ${o.org_city || '…'}, le ${fmtDate(today())}</p><p>Pour ${o.org_name},</p><div class="sig-line"></div></div>
  </div>`));
});

r.get('/:id', requirePerm('finance:read'), async (req, res) => {
  const d = await loadDonation(req);
  const w = can(req.user, 'finance:write');
  const nid = decrypt(d.donor_national_id_enc);
  const pr = await get<{ token: string; structured_ref: string }>("SELECT token, structured_ref FROM payment_requests WHERE purpose = 'donation' AND ref_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1", d.id);
  const pay = await get<{ date: string; method: string }>('SELECT date, method FROM payments WHERE donation_id = ? LIMIT 1', d.id);
  res.send(appPage(req, res, `Don ${d.ref}`, html`
    ${pageHeader(`${d.donor_name} — ${eur(d.amount_cents)}`, { crumbs: [['Dons', '/dons']], subtitle: html`${d.ref} · ${fmtDate(d.date)} · ${statusBadge(STATUS, d.status)}`,
      actions: w ? html`
        ${d.status !== 'paid' && d.status !== 'cancelled' ? postBtn(req, `/dons/${d.id}/encaisser`, 'Marquer comme encaissé', { tone: 'primary', icon: 'check' }) : ''}
        ${d.status !== 'paid' && d.status !== 'cancelled' && d.donor_email && !pr ? postBtn(req, `/dons/${d.id}/lien`, 'Envoyer un lien de paiement', { icon: 'send' }) : ''}
        ${d.status !== 'paid' && d.status !== 'cancelled' ? postBtn(req, `/dons/${d.id}/annuler`, 'Annuler', { tone: 'ghost', confirm: 'Annuler ce don ?' }) : ''}` : '' })}
    <div class="grid-2-1">
      <div class="stack">
        ${card('Donateur', html`<dl class="kv">
          <dt>Nom</dt><dd>${d.donor_name}${d.donor_company ? ` (${d.donor_company})` : ''}</dd>
          ${d.donor_company_number ? html`<dt>N° BCE</dt><dd>${d.donor_company_number}</dd>` : ''}
          <dt>E-mail</dt><dd>${d.donor_email ?? '—'}</dd>
          <dt>Adresse</dt><dd>${d.donor_address ?? '—'} ${d.donor_postal_code ?? ''} ${d.donor_city ?? ''}${d.donor_region ? ` · ${d.donor_region}` : ''}${d.donor_country && d.donor_country !== 'BE' ? ` (${COUNTRIES[d.donor_country] ?? d.donor_country})` : ''}</dd>
          <dt>N° national</dt><dd>${nid ? html`<code>${mask(nid, 2)}</code>` : '—'}</dd>
          <dt>Fiche adhérent</dt><dd>${d.member_id ? html`<a href="/adherents/${d.member_id}">Voir</a>` : '—'}</dd>
          <dt>Projet</dt><dd>${d.project ?? '—'}</dd><dt>Anonyme</dt><dd>${d.anonymous ? 'Oui' : 'Non'}</dd>
          <dt>Note</dt><dd>${d.note ?? '—'}</dd></dl>`)}
        ${await documentsCard(req, 'donation', d.id, `/dons/${d.id}/documents`)}
      </div>
      ${card('Paiement', pay ? html`<p>Encaissé le <strong>${fmtDate(pay.date)}</strong> (${PAYMENT_METHODS[pay.method]}).</p>`
        : pr ? html`<p>Lien de paiement envoyé.</p><p><code>${pr.structured_ref}</code></p><a class="btn btn-ghost btn-sm" href="${paymentLink(pr.token)}" target="_blank">Ouvrir la page de paiement</a>`
        : html`<p class="muted">Non encaissé.</p>`)}
    </div>`));
});

r.post('/:id/encaisser', requirePerm('finance:write'), async (req, res) => {
  const d = await loadDonation(req);
  if (d.status === 'paid' || d.status === 'cancelled') return void res.redirect(`/dons/${d.id}`);
  await tx(async () => {
    await run("INSERT INTO payments (account_id, date, amount_cents, method, label, category, donation_id, member_id, created_by) VALUES (?, ?, ?, 'transfer', ?, 'donation', ?, ?, ?)",
      await defaultAccount('transfer'), today(), d.amount_cents, `Don ${d.donor_name}`, d.id, d.member_id, req.user!.id);
    await run("UPDATE donations SET status = 'paid' WHERE id = ?", d.id);
    await run("UPDATE payment_requests SET status = 'cancelled' WHERE purpose = 'donation' AND ref_id = ? AND status = 'open'", d.id);
  });
  if (d.donor_email) await queueEmail({ to: d.donor_email, subject: `Merci pour votre don — ${setting('org_name')}`, text: `Bonjour ${d.donor_name},\n\nNous avons bien reçu votre don de ${eur(d.amount_cents)} (réf. ${d.ref}). Un immense merci pour votre générosité !`, kind: 'receipt', memberId: d.member_id });
  await audit(req, 'donation.paid', 'donation', d.id);
  flash(res, 'success', 'Don encaissé.');
  res.redirect(`/dons/${d.id}`);
});

r.post('/:id/lien', requirePerm('finance:write'), async (req, res) => {
  const d = await loadDonation(req);
  if (!d.donor_email || d.status === 'paid') return void res.redirect(`/dons/${d.id}`);
  const pr = await createPaymentRequest({ purpose: 'donation', refId: d.id, memberId: d.member_id, email: d.donor_email, amountCents: d.amount_cents, description: `Don à ${setting('org_name')} — ${d.donor_name}` });
  await queueEmail({ to: d.donor_email, subject: `Votre don à ${setting('org_name')}`, text: `Bonjour ${d.donor_name},\n\nMerci pour votre promesse de don de ${eur(d.amount_cents)}.\nVous pouvez le régler ici : ${paymentLink(pr.token)}\n\nCommunication structurée : ${pr.structured_ref}`, kind: 'system', memberId: d.member_id });
  await audit(req, 'donation.payment_link', 'donation', d.id);
  flash(res, 'success', 'Lien de paiement envoyé.');
  res.redirect(`/dons/${d.id}`);
});

r.post('/:id/annuler', requirePerm('finance:write'), async (req, res) => {
  const d = await loadDonation(req);
  if (d.status !== 'paid') {
    await run("UPDATE donations SET status = 'cancelled' WHERE id = ?", d.id);
    await run("UPDATE payment_requests SET status = 'cancelled' WHERE purpose = 'donation' AND ref_id = ? AND status = 'open'", d.id);
    await audit(req, 'donation.cancelled', 'donation', d.id);
  }
  res.redirect(`/dons/${d.id}`);
});

export { moneyInput };
export default r;
