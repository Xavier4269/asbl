import { all } from '../db/index.ts';
import { isValidCompanyNumber, formatCompanyNumber, isValidIban, normalizeIban, isValidNationalId } from '../lib/belgium.ts';
import { COUNTRIES } from '../lib/format.ts';
import { html, type SafeHtml } from '../lib/html.ts';
import type { PortalContact } from '../lib/portal-sso.ts';
import { encrypt } from '../lib/security.ts';
import type { Form } from '../lib/validate.ts';
import type { CustomField, Member, MemberType } from '../services/members.ts';
import { checkbox, field, input, prefillBox, regionInput, select, textarea } from './ui.ts';

export type Mode = 'admin' | 'public' | 'portal';

export const CIVILITIES: [string, string][] = [['', '—'], ['M.', 'M.'], ['Mme', 'Mme'], ['Mx', 'Mx']];
/** Choix « Je suis » : adhésion et don. */
export const NATURES: [string, string][] = [['physique', 'Une personne'], ['morale', 'Une organisation (personne morale)']];
export const countryOptions = Object.entries(COUNTRIES) as [string, string][];

/** Champs personnalisés (fiches personnalisables). */
export function customInputs(fields: CustomField[], values: Record<string, unknown>, errors: Record<string, string>): SafeHtml {
  return html`${fields.map((cf) => {
    const name = `cf_${cf.key}`;
    const v = values[cf.key];
    let control;
    switch (cf.type) {
      case 'textarea': control = textarea(name, v, 3, 2000); break;
      case 'number': control = input(name, v, { inputmode: 'decimal', required: !!cf.required }); break;
      case 'date': control = input(name, v, { type: 'date', required: !!cf.required }); break;
      case 'select': control = select(name, (cf.options || '').split('\n').map((o) => o.trim()).filter(Boolean).map((o) => [o, o]), v, { empty: '—', required: !!cf.required }); break;
      case 'checkbox': return html`<div class="field">${checkbox(name, v, cf.label)}</div>`;
      default: control = input(name, v, { required: !!cf.required });
    }
    return field(cf.label, control, { required: !!cf.required, error: errors[name] });
  })}`;
}

export function parseCustom(f: Form, fields: CustomField[], previous: Record<string, unknown> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = { ...previous };
  for (const cf of fields) {
    const name = `cf_${cf.key}`;
    if (cf.type === 'checkbox') out[cf.key] = f.bool(name);
    else if (cf.type === 'number') out[cf.key] = f.number(name, { required: !!cf.required });
    else if (cf.type === 'date') out[cf.key] = f.date(name, { required: !!cf.required });
    else if (cf.type === 'select') {
      const opts = (cf.options || '').split('\n').map((o) => o.trim()).filter(Boolean);
      out[cf.key] = f.oneOf(name, opts, { required: !!cf.required });
    } else out[cf.key] = f.text(name, { required: !!cf.required, max: cf.type === 'textarea' ? 2000 : 200 });
  }
  return out;
}

/** Formulaire de fiche adhérent, partagé entre back-office, adhésion publique et espace membre. */
export async function memberFields(opts: {
  mode: Mode;
  m: Partial<Member> & { national_id?: string; iban?: string };
  types: MemberType[];
  errors: Record<string, string>;
  fields: CustomField[];
  tagIds?: number[];
  /** Adhésion publique ouverte depuis le portail : coordonnées proposées, écrites seulement au clic. */
  prefill?: PortalContact | null;
}): Promise<SafeHtml> {
  const { mode, m, errors } = opts;
  const e = (k: string) => errors[k];
  // Adhésion publique : adresse complète et un numéro de téléphone (fixe ou GSM) obligatoires
  const pub = mode === 'public';
  // Le bloc organisation n'apparaît que pour une personne morale (choix « Je suis ») ; l'espace membre
  // n'a pas ce choix et l'affiche toujours : obligatoire seulement si la fiche est celle d'une organisation
  const companyRequired = mode !== 'portal' || m.nature === 'morale';
  const custom = JSON.parse(m.custom_json || '{}') as Record<string, unknown>;
  const tags = mode === 'admin' ? await all<{ id: number; label: string }>('SELECT id, label FROM tags ORDER BY label') : [];

  return html`
    ${mode !== 'portal' ? html`<fieldset class="form-section"><legend>Adhésion</legend><div class="grid-2">
      ${field("Type d'adhésion", select('type_id', opts.types.map((t) => [t.id, t.label]), m.type_id, { required: true }), { required: true, error: e('type_id') })}
      ${field('Je suis', select('nature', NATURES, m.nature ?? 'physique', { required: true }), { required: true, error: e('nature') })}
    </div></fieldset>` : ''}

    <fieldset class="form-section"><legend>Identité</legend>
      <div class="grid-3">
        ${field('Civilité', select('civility', CIVILITIES, m.civility ?? ''))}
        ${field('Prénom', input('first_name', m.first_name, { required: true, autocomplete: 'given-name', maxlength: 100 }), { required: true, error: e('first_name') })}
        ${field('Nom', input('last_name', m.last_name, { required: true, autocomplete: 'family-name', maxlength: 100 }), { required: true, error: e('last_name') })}
      </div>
      <div class="grid-2" data-nature="morale">
        ${field('Organisation / raison sociale', input('company', m.company, { autocomplete: 'organization' }), { required: companyRequired, error: e('company'), hint: 'Obligatoire pour une personne morale.' })}
        ${field("N° d'entreprise (BCE)", input('company_number', m.company_number, { placeholder: '0123.456.789', maxlength: 20 }), { error: e('company_number') })}
      </div>
      <div class="grid-2">
        ${field('Date de naissance', input('birth_date', m.birth_date, { type: 'date', autocomplete: 'bday' }), { error: e('birth_date') })}
        ${mode === 'admin' ? field('N° de registre national', input('national_id', m.national_id ?? '', { placeholder: '85.07.30-033.28', maxlength: 20, autocomplete: 'off' }), { error: e('national_id'), hint: 'Chiffré. Requis pour les attestations fiscales.' }) : ''}
      </div>
    </fieldset>

    <fieldset class="form-section"><legend>Coordonnées</legend>
      ${mode === 'public' && opts.prefill ? prefillBox(
        'Vous êtes inscrit(e) sur le portail : vous pouvez reprendre les coordonnées que vous y avez saisies.',
        'Remplir avec mes coordonnées du portail',
        { first_name: opts.prefill.first_name, last_name: opts.prefill.last_name, email: opts.prefill.email, phone: opts.prefill.mobile || opts.prefill.phone, address: opts.prefill.address, postal_code: opts.prefill.postal_code, city: opts.prefill.city, country: opts.prefill.country },
      ) : ''}
      ${pub ? html`<div class="grid-2">
        ${field('E-mail', input('email', m.email, { type: 'email', required: true, autocomplete: 'email', maxlength: 254 }), { required: true, error: e('email') })}
        ${field('Téléphone / GSM', input('phone', m.phone || m.mobile, { type: 'tel', required: true, autocomplete: 'tel', maxlength: 30 }), { required: true, error: e('phone') })}
      </div>` : html`<div class="grid-3">
        ${field('E-mail', input('email', m.email, { type: 'email', required: mode !== 'admin', autocomplete: 'email', maxlength: 254 }), { required: mode !== 'admin', error: e('email') })}
        ${field('Téléphone', input('phone', m.phone, { type: 'tel', autocomplete: 'tel', maxlength: 30 }), { error: e('phone') })}
        ${field('GSM', input('mobile', m.mobile, { type: 'tel', maxlength: 30 }), { error: e('mobile') })}
      </div>`}
      ${field('Adresse', input('address', m.address, { required: pub, autocomplete: 'street-address' }), { required: pub, error: e('address') })}
      <div class="grid-2">
        ${field('Code postal', input('postal_code', m.postal_code, { required: pub, autocomplete: 'postal-code', maxlength: 12 }), { required: pub, error: e('postal_code') })}
        ${field('Localité', input('city', m.city, { required: pub, autocomplete: 'address-level2', maxlength: 100 }), { required: pub, error: e('city') })}
      </div>
      <div class="grid-2">
        ${field('Région', regionInput('region', m.region), { error: e('region') })}
        ${field('Pays', select('country', countryOptions, m.country ?? 'BE', { required: pub }), { required: pub, error: e('country') })}
      </div>
      ${mode !== 'public' ? field('IBAN (domiciliation / remboursements)', input('iban', m.iban ?? '', { placeholder: 'BE68 5390 0754 7034', maxlength: 40, autocomplete: 'off' }), { error: e('iban'), hint: 'Chiffré au repos.' }) : ''}
    </fieldset>

    ${opts.fields.length ? html`<fieldset class="form-section"><legend>Informations complémentaires</legend><div class="grid-2">${customInputs(opts.fields, custom, errors)}</div></fieldset>` : ''}

    <fieldset class="form-section"><legend>Préférences</legend>
      ${checkbox('newsletter_consent', m.newsletter_consent, "J'accepte de recevoir les actualités et lettres d'information", 'Vous pouvez retirer ce consentement à tout moment.')}
      ${checkbox('public_profile', m.public_profile, "Apparaître dans l'annuaire public des membres", 'Seuls le nom, la ville et la présentation publique sont affichés.')}
      ${field('Présentation publique', textarea('note_public', m.note_public, 3, 1000), { hint: "Affichée dans l'annuaire si vous l'acceptez." })}
    </fieldset>

    ${mode === 'admin' ? html`<fieldset class="form-section"><legend>Gestion interne</legend>
      ${tags.length ? field('Catégories', html`<div class="chips">${tags.map((t) => html`<label class="chip-check"><input type="checkbox" name="tags" value="${t.id}" ${opts.tagIds?.includes(t.id) ? 'checked' : ''}><span>${t.label}</span></label>`)}</div>`) : ''}
      ${field('Note privée', textarea('note_private', m.note_private, 3, 5000), { hint: 'Visible uniquement par les gestionnaires.' })}
    </fieldset>` : ''}
  `;
}

/** Lit et valide le formulaire d'adhérent. */
export function parseMember(f: Form, mode: Mode, types: MemberType[], fields: CustomField[], previous?: Partial<Member>) {
  const data: Partial<Member> & { type_id?: number } = {};
  if (mode !== 'portal') {
    const typeId = f.int('type_id', { required: true });
    const type = types.find((t) => t.id === typeId);
    if (!type) f.error('type_id', "Type d'adhésion invalide.");
    data.type_id = typeId ?? undefined;
    data.nature = f.oneOf('nature', ['physique', 'morale'] as const, { required: true }) ?? 'physique';
    if (type && type.nature !== 'both' && type.nature !== data.nature) {
      f.error('nature', type.nature === 'morale' ? 'Ce type est réservé aux personnes morales.' : 'Ce type est réservé aux personnes physiques.');
    }
  }
  data.civility = f.oneOf('civility', ['M.', 'Mme', 'Mx']);
  data.first_name = f.text('first_name', { required: true, max: 100 });
  data.last_name = f.text('last_name', { required: true, max: 100 });
  data.company = f.text('company', { max: 150 });
  const nature = data.nature ?? previous?.nature;
  if (nature === 'morale' && !data.company) f.error('company', 'Obligatoire pour une personne morale.');
  const cn = f.text('company_number', { max: 20 });
  if (cn && !isValidCompanyNumber(cn)) f.error('company_number', "Numéro d'entreprise invalide.");
  data.company_number = cn ? formatCompanyNumber(cn) : null;
  data.email = f.email('email', { required: mode !== 'admin' });
  const pub = mode === 'public';
  data.phone = f.text('phone', { required: pub, max: 30 });
  // Adhésion publique : un seul champ « Téléphone / GSM », enregistré dans phone
  data.mobile = pub ? null : f.text('mobile', { max: 30 });
  if (pub && data.phone && (/[^\d\s+().\/-]/.test(data.phone) || data.phone.replace(/\D/g, '').length < 8)) f.error('phone', 'Numéro de téléphone invalide.');
  data.address = f.text('address', { required: pub, max: 200 });
  data.postal_code = f.text('postal_code', { required: pub, max: 12 });
  data.city = f.text('city', { required: pub, max: 100 });
  data.region = f.text('region', { max: 100 });
  data.country = f.oneOf('country', Object.keys(COUNTRIES), { required: pub }) ?? 'BE';
  data.birth_date = f.date('birth_date');
  if (data.birth_date && (data.birth_date > new Date().toISOString().slice(0, 10) || data.birth_date < '1900-01-01')) f.error('birth_date', 'Date de naissance invalide.');
  data.newsletter_consent = f.bool('newsletter_consent') ? 1 : 0;
  data.public_profile = f.bool('public_profile') ? 1 : 0;
  data.note_public = f.text('note_public', { max: 1000 });

  if (mode === 'admin') {
    data.note_private = f.text('note_private', { max: 5000 });
    const nid = f.text('national_id', { max: 20 });
    if (nid && !nid.includes('•') && !isValidNationalId(nid)) f.error('national_id', 'Numéro de registre national invalide.');
    if (nid && !nid.includes('•')) data.national_id_enc = encrypt(nid.replace(/\D/g, ''));
    else if (!nid) data.national_id_enc = null;
  }
  if (mode !== 'public') {
    const iban = f.text('iban', { max: 40 });
    if (iban && !iban.includes('•') && !isValidIban(iban)) f.error('iban', 'IBAN invalide.');
    if (iban && !iban.includes('•')) data.iban_enc = encrypt(normalizeIban(iban));
    else if (!iban) data.iban_enc = null;
  }
  const prevCustom = previous?.custom_json ? (JSON.parse(previous.custom_json) as Record<string, unknown>) : {};
  data.custom_json = JSON.stringify(parseCustom(f, fields, prevCustom));
  return data;
}
