/**
 * Données de démonstration (fictives). Refuse de s'exécuter en production ou sur une base non vide.
 *   npm run seed
 * Compte de démonstration : demo@socius.test — mot de passe : variable DEMO_PASSWORD ou « Demo!Socius-2026 ».
 */
import { config } from '../config.ts';
import { all, nextRef, run, scalar, setSetting, tx } from './index.ts';
import { addDays, addMonths, today } from '../lib/format.ts';
import { encrypt, hashPassword } from '../lib/security.ts';
import { addSubscription, createMember, setMemberStatus } from '../services/members.ts';
import { createPaymentRequest } from '../services/payments.ts';

if (config.isProd) {
  console.error('Refusé : pas de données de démonstration en production.');
  process.exit(1);
}
if (scalar('SELECT COUNT(*) FROM members') > 0 || scalar('SELECT COUNT(*) FROM users') > 0) {
  console.error('La base contient déjà des données. Supprimez le dossier data/ pour repartir de zéro.');
  process.exit(1);
}

// Générateur pseudo-aléatoire déterministe
let seed = 42;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = <T>(a: T[]): T => a[Math.floor(rnd() * a.length)];
const int = (min: number, max: number) => min + Math.floor(rnd() * (max - min + 1));

const FIRST = ['Lucas', 'Emma', 'Louis', 'Olivia', 'Noah', 'Louise', 'Arthur', 'Alice', 'Jules', 'Mila', 'Adam', 'Lina', 'Victor', 'Chloé', 'Nathan', 'Léa', 'Gabriel', 'Camille', 'Hugo', 'Manon', 'Mohamed', 'Sarah', 'Thomas', 'Inès', 'Maxime', 'Julie', 'Antoine', 'Nora', 'Pierre', 'Marie', 'Sofia', 'Elias', 'Anna', 'Youssef', 'Zoé', 'Martin', 'Aya', 'Simon', 'Clara', 'Théo'];
const LAST = ['Peeters', 'Janssens', 'Maes', 'Jacobs', 'Dubois', 'Lambert', 'Dupont', 'Martin', 'Leroy', 'Claes', 'Goossens', 'Wouters', 'Mertens', 'Willems', 'Lemaire', 'Renard', 'Simon', 'Laurent', 'Hermans', 'Michel', 'Desmet', 'Lefèbvre', 'Mathieu', 'Collard', 'Gilson', 'Bertrand', 'Fontaine', 'Henrard', 'El Amrani', 'Benali', 'Nguyen', 'Rossi', 'Fernandes', 'Kabongo', 'Van den Berg'];
const CITIES: [string, string][] = [['1000', 'Bruxelles'], ['1050', 'Ixelles'], ['1060', 'Saint-Gilles'], ['1030', 'Schaerbeek'], ['1180', 'Uccle'], ['1200', 'Woluwe-Saint-Lambert'], ['1080', 'Molenbeek-Saint-Jean'], ['1190', 'Forest'], ['1300', 'Wavre'], ['1348', 'Louvain-la-Neuve'], ['5000', 'Namur'], ['4000', 'Liège'], ['7000', 'Mons']];
const STREETS = ['Rue de la Loi', 'Avenue Louise', 'Chaussée de Waterloo', 'Rue Haute', 'Boulevard Anspach', 'Rue du Midi', 'Avenue de la Couronne', 'Rue des Tanneurs', 'Place Flagey', 'Rue Royale'];

const t = today();
const password = process.env.DEMO_PASSWORD || 'Demo!Socius-2026';

const hash = await hashPassword(password);

tx(() => {
  // --- Paramètres
  const s: Record<string, string> = {
    org_name: 'Les Amis du Quartier', org_legal_form: 'ASBL', org_company_number: '0123.456.749',
    org_address: 'Rue de la Solidarité 12', org_postal_code: '1060', org_city: 'Saint-Gilles', org_country: 'BE',
    org_email: 'contact@amis-du-quartier.test', org_phone: '02 123 45 67', org_website: 'https://amis-du-quartier.test',
    org_iban: 'BE68539007547034', org_bic: 'GKCCBEBB', org_color: '#4f46e5', org_tax_approved: '1', public_directory_enabled: '1',
    signup_intro: "Rejoignez une association de quartier vivante : fêtes, ateliers, potager collectif et entraide. Votre adhésion sera confirmée après réception de votre cotisation.",
    invoice_footer: 'Paiement à 30 jours. Merci pour votre soutien à la vie du quartier !',
  };
  for (const [k, v] of Object.entries(s)) setSetting(k, v);

  // --- Comptes de trésorerie
  const bank = run("INSERT INTO bank_accounts (label, kind, iban, bic, opening_balance_cents) VALUES ('Compte courant', 'bank', 'BE68539007547034', 'GKCCBEBB', 425000)").id;
  const cash = run("INSERT INTO bank_accounts (label, kind, opening_balance_cents) VALUES ('Caisse', 'cash', 15000)").id;
  run("INSERT INTO bank_accounts (label, kind) VALUES ('Paiements en ligne (Stripe)', 'online')");

  // --- Utilisateurs de démonstration
  run("INSERT INTO users (email, name, role, password_hash, password_changed_at) VALUES ('demo@socius.test', 'Camille Démo', 'admin', ?, datetime('now'))", hash);
  run("INSERT INTO users (email, name, role, password_hash, password_changed_at) VALUES ('tresorier@socius.test', 'Thomas Trésorier', 'tresorier', ?, datetime('now'))", hash);
  run("INSERT INTO users (email, name, role, password_hash, password_changed_at) VALUES ('secretaire@socius.test', 'Sarah Secrétaire', 'secretaire', ?, datetime('now'))", hash);

  // --- Types d'adhérent
  const tAdh = run("INSERT INTO member_types (label, description, amount_cents, duration_months, color, auto_validate) VALUES ('Membre adhérent', 'Participez à toutes nos activités et votez à l’assemblée générale.', 2500, 12, '#4f46e5', 1)").id;
  const tSout = run("INSERT INTO member_types (label, description, amount_cents, free_amount, duration_months, color) VALUES ('Membre de soutien', 'Pour aller plus loin dans votre soutien. Montant libre.', 5000, 1, 12, '#ec4899')").id;
  const tEtu = run("INSERT INTO member_types (label, description, amount_cents, duration_months, color, nature, auto_validate) VALUES ('Étudiant / demandeur d’emploi', 'Tarif réduit sur justificatif.', 1000, 12, '#0ea5e9', 'physique', 1)").id;
  const tHon = run("INSERT INTO member_types (label, description, subscription_required, amount_cents, public_signup, color, vote) VALUES ('Membre d’honneur', 'Sur décision du conseil d’administration.', 0, 0, 0, '#f59e0b', 0)").id;
  const tOrg = run("INSERT INTO member_types (label, description, amount_cents, duration_months, color, nature, vote) VALUES ('Organisation partenaire', 'Commerces, écoles et associations du quartier.', 15000, 12, '#10b981', 'morale', 0)").id;

  // --- Catégories et champs personnalisés
  const tags = ['Bénévole', "Conseil d'administration", 'Potager', 'Sponsor'].map((label, i) => run('INSERT INTO tags (label, color) VALUES (?, ?)', label, ['#10b981', '#7c3aed', '#84cc16', '#f59e0b'][i]).id);
  run("INSERT INTO custom_fields (key, label, type, options, public_form, position) VALUES ('taille_tshirt', 'Taille de t-shirt', 'select', 'S\nM\nL\nXL', 1, 1)");
  run("INSERT INTO custom_fields (key, label, type, public_form, position) VALUES ('competences', 'Compétences à partager', 'text', 1, 2)");

  // --- Adhérents
  const persons: number[] = [];
  for (let i = 0; i < 64; i++) {
    const fn = pick(FIRST), ln = pick(LAST);
    const [cp, city] = pick(CITIES);
    const type = i < 40 ? tAdh : i < 50 ? tEtu : i < 58 ? tSout : tHon;
    const joined = addDays(t, -int(20, 900));
    const status = i % 17 === 5 ? 'resigned' : 'active';
    const email = `${fn}.${ln}`.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z.]/g, '') + `${i}@exemple.test`;
    const id = createMember({
      type_id: type, nature: 'physique', civility: pick(['M.', 'Mme', 'Mme', 'M.', null as unknown as string]), first_name: fn, last_name: ln, email,
      phone: `04${int(70, 99)} ${int(10, 99)} ${int(10, 99)} ${int(10, 99)}`, address: `${pick(STREETS)} ${int(1, 180)}`, postal_code: cp, city, country: 'BE',
      birth_date: `${int(1945, 2006)}-${String(int(1, 12)).padStart(2, '0')}-${String(int(1, 28)).padStart(2, '0')}`, status: 'active',
      newsletter_consent: rnd() > 0.25 ? 1 : 0, public_profile: rnd() > 0.7 ? 1 : 0, joined_at: joined, gdpr_consent_at: `${joined} 10:00:00`,
      custom_json: JSON.stringify({ taille_tshirt: pick(['S', 'M', 'L', 'XL']) }), note_public: rnd() > 0.8 ? 'Habitant du quartier depuis 10 ans, passionné de jardinage.' : null,
    });
    persons.push(id);
    if (type !== tHon) {
      // Historique de cotisations depuis la date d'adhésion
      let start = joined;
      const amount = type === tAdh ? 2500 : type === tEtu ? 1000 : int(5, 15) * 1000;
      const skipRenewal = i % 6 === 0;
      while (start <= t) {
        const end = addDays(addMonths(start, 12), -1);
        const method = pick(['transfer', 'transfer', 'transfer', 'cash', 'bancontact']);
        addSubscription({ memberId: id, typeId: type, start, end, amountCents: amount, payment: { method, accountId: method === 'cash' ? cash : bank, date: start, reference: null } });
        start = addDays(end, 1);
        if (skipRenewal && start > addDays(t, -200)) break;
      }
    }
    if (i % 5 === 0) run('INSERT INTO member_tags (member_id, tag_id) VALUES (?, ?)', id, tags[0]);
    if (i < 7) run('INSERT INTO member_tags (member_id, tag_id) VALUES (?, ?)', id, tags[1]);
    if (i % 7 === 2) run('INSERT INTO member_tags (member_id, tag_id) VALUES (?, ?)', id, tags[2]);
    if (i === 3) run('UPDATE members SET national_id_enc = ? WHERE id = ?', encrypt('85073003328'), id);
    if (status === 'resigned') setMemberStatus(id, 'resigned');
  }

  // Organisations partenaires
  for (const [company, cn, contact] of [['Boulangerie du Parvis', '0456.789.183', 'Julien'], ['École communale n°3', '0207.123.456', 'Anne'], ['Librairie La Page', '0811.222.333', 'Sophie']] as const) {
    const [cp, city] = pick(CITIES);
    const id = createMember({ type_id: tOrg, nature: 'morale', company, company_number: cn, first_name: contact, last_name: pick(LAST), email: `contact@${company.toLowerCase().replace(/[^a-z]/g, '')}.test`, address: `${pick(STREETS)} ${int(1, 90)}`, postal_code: cp, city, country: 'BE', status: 'active', joined_at: addDays(t, -int(100, 500)) });
    addSubscription({ memberId: id, typeId: tOrg, start: addDays(t, -int(30, 300)), end: addDays(t, int(60, 330)), amountCents: 15000, payment: { method: 'transfer', accountId: bank, date: addDays(t, -int(30, 300)), reference: null } });
    run('INSERT INTO member_tags (member_id, tag_id) VALUES (?, ?)', id, tags[3]);
  }

  // Demandes d'adhésion en ligne en attente
  for (const [fn, ln] of [['Élise', 'Moreau'], ['Karim', 'Haddad'], ['Jonas', 'De Smet']]) {
    const [cp, city] = pick(CITIES);
    const id = createMember({ type_id: tAdh, first_name: fn, last_name: ln, email: `${fn}.${ln}`.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z.]/g, '') + '@exemple.test', address: `${pick(STREETS)} ${int(1, 99)}`, postal_code: cp, city, status: 'draft', newsletter_consent: 1, gdpr_consent_at: `${t} 09:00:00` }, 'public');
    createPaymentRequest({ purpose: 'subscription', refId: tAdh, memberId: id, email: `${fn.toLowerCase()}@exemple.test`, amountCents: 2500, description: `Cotisation Membre adhérent — ${fn} ${ln}` });
  }

  // --- Dons
  for (let i = 0; i < 18; i++) {
    const date = addDays(t, -int(0, 600));
    const name = `${pick(FIRST)} ${pick(LAST)}`;
    const amount = pick([2000, 2500, 5000, 5000, 10000, 15000, 25000]);
    const status = i < 15 ? 'paid' : 'promise';
    const did = run(`INSERT INTO donations (ref, donor_name, donor_email, donor_address, donor_postal_code, donor_city, donor_national_id_enc, amount_cents, date, status, project) VALUES (?, ?, ?, ?, '1060', 'Saint-Gilles', ?, ?, ?, ?, ?)`,
      nextRef('donation', 'DON'), name, `donateur${i}@exemple.test`, `${pick(STREETS)} ${int(1, 99)}`, i % 3 ? encrypt('90020199876') : null, amount, date, status, pick(['Potager collectif', 'Fête de quartier', null as unknown as string])).id;
    if (status === 'paid') run("INSERT INTO payments (account_id, date, amount_cents, method, label, category, donation_id) VALUES (?, ?, ?, 'transfer', ?, 'donation', ?)", bank, date, amount, `Don ${name}`, did);
  }

  // --- Événements
  const ev = (title: string, slug: string, days: number, hour: string, price: number, memberPrice: number | null, capacity: number | null, status: string, desc: string, location: string) =>
    run('INSERT INTO events (title, slug, description, location, starts_at, ends_at, capacity, price_cents, member_price_cents, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      title, slug, desc, location, `${addDays(t, days)}T${hour}`, `${addDays(t, days)}T${String(Number(hour.slice(0, 2)) + 3).padStart(2, '0')}:00`, capacity, price, memberPrice, status).id;
  const ag = ev('Assemblée générale ordinaire', 'assemblee-generale', 24, '19:00', 0, null, null, 'published', "Ordre du jour :\n1. Approbation des comptes de l'exercice\n2. Budget prévisionnel\n3. Décharge aux administrateurs\n4. Élection du conseil d'administration\n5. Divers", 'Maison de quartier, Rue de la Solidarité 12');
  const fete = ev('Fête de quartier & repas solidaire', 'fete-de-quartier', 45, '12:00', 1500, 1000, 120, 'published', 'Barbecue, musique, animations pour enfants et marché des producteurs locaux. Le prix comprend le repas et une boisson.', 'Parc de Forest');
  const atelier = ev('Atelier compost & potager', 'atelier-compost', -20, '14:00', 500, 0, 20, 'closed', 'Apprenez à composter et à préparer votre potager pour la saison.', 'Potager collectif');
  ev('Repair café', 'repair-cafe', 70, '10:00', 0, null, 30, 'draft', 'Venez réparer vos objets avec nos bénévoles.', 'Maison de quartier');
  for (const [eid, n, price] of [[ag, 22, 0], [fete, 37, 1500], [atelier, 16, 500]] as const) {
    for (let i = 0; i < n; i++) {
      const memberId = rnd() > 0.4 ? pick(persons) : null;
      const seats = eid === fete ? int(1, 4) : 1;
      const paid = price === 0 || rnd() > 0.2;
      const rid = run('INSERT INTO event_registrations (event_id, member_id, name, email, seats, amount_cents, status, paid) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        eid, memberId, `${pick(FIRST)} ${pick(LAST)}`, `participant${eid}-${i}@exemple.test`, seats, price * seats, eid === atelier ? 'attended' : paid ? 'confirmed' : 'pending', paid ? 1 : 0).id;
      if (paid && price) run("INSERT INTO payments (account_id, date, amount_cents, method, label, category, registration_id, member_id) VALUES (?, ?, ?, 'bancontact', 'Inscription événement', 'event', ?, ?)", bank, addDays(t, -int(1, 30)), price * seats, rid, memberId);
    }
  }

  // --- Facture sponsor
  const inv = run("INSERT INTO invoices (ref, customer_name, customer_email, customer_address, customer_vat, date, due_date, status) VALUES (?, 'Brasserie de la Senne SA', 'compta@brasserie.test', 'Rue Anatole France 1\n1030 Schaerbeek', 'BE0123456749', ?, ?, 'sent')",
    nextRef('invoice', 'FA'), addDays(t, -12), addDays(t, 18)).id;
  run("INSERT INTO invoice_lines (invoice_id, description, qty, unit_price_cents, vat_rate) VALUES (?, 'Sponsoring Fête de quartier — logo sur affiches et stand', 1, 75000, 21)", inv);
  run('UPDATE invoices SET total_ht_cents = 75000, total_vat_cents = 15750, total_ttc_cents = 90750 WHERE id = ?', inv);
  createPaymentRequest({ purpose: 'invoice', refId: inv, email: 'compta@brasserie.test', amountCents: 90750, description: 'Facture sponsoring — Les Amis du Quartier', validDays: 365 });

  // --- Dépenses
  for (const [supplier, cat, amount, days, paid] of [['Commune de Saint-Gilles', 'Loyer & charges', 45000, 40, 1], ['Brico Plan-it', 'Matériel', 18990, 25, 1], ['Imprimerie Graphix', 'Communication', 32000, 10, 0], ['Ethias', 'Assurances', 28500, 120, 1], ['Colruyt', 'Événements', 12345, 22, 1]] as const) {
    const eid = run('INSERT INTO expenses (ref, supplier, date, category, amount_cents, status) VALUES (?, ?, ?, ?, ?, ?)', nextRef('expense', 'DEP'), supplier, addDays(t, -days), cat, amount, paid ? 'paid' : 'to_pay').id;
    if (paid) run("INSERT INTO payments (account_id, date, amount_cents, method, label, category, expense_id) VALUES (?, ?, ?, 'transfer', ?, 'expense', ?)", bank, addDays(t, -days + 2), -amount, `${supplier} (${cat})`, eid);
  }
  run("INSERT INTO payments (account_id, date, amount_cents, method, label, category) VALUES (?, ?, 250000, 'transfer', 'Subside communal — cohésion sociale', 'other')", bank, addDays(t, -60));

  // --- Inventaire
  for (const [name, sku, loc, qty, thr, val] of [['Tables pliantes', 'TAB-01', 'Cave', 24, 5, 3500], ['Chaises', 'CHA-01', 'Cave', 80, 20, 900], ['T-shirts bénévoles (M)', 'TS-M', 'Bureau', 6, 10, 800], ['Sono portable', 'SONO', 'Bureau', 1, 0, 45000], ['Gobelets réutilisables', 'GOB', 'Cave', 350, 100, 60]] as const) {
    const id = run('INSERT INTO stock_items (name, sku, location, quantity, alert_threshold, unit_value_cents) VALUES (?, ?, ?, ?, ?, ?)', name, sku, loc, qty, thr, val).id;
    run("INSERT INTO stock_moves (item_id, qty, reason) VALUES (?, ?, 'Stock initial')", id, qty);
  }

  // --- E-mailing brouillon
  run(`INSERT INTO mailings (subject, body, filters_json, statutory) VALUES ('Convocation à l’assemblée générale', ?, '{"statuses":["active"],"types":[],"tags":[],"sub":""}', 1)`,
    "Bonjour {{prenom}},\n\nNous avons le plaisir de vous convier à l'assemblée générale ordinaire de {{association}}.\n\nOrdre du jour :\n1. Approbation des comptes\n2. Budget\n3. Élections\n\nInscription : rendez-vous dans votre espace membre ({{espace_membre}}).\n\nAu plaisir de vous y voir !\nLe conseil d'administration");

  run("INSERT INTO audit_log (user_label, action, details) VALUES ('Système', 'seed.demo_data', 'Données de démonstration créées')");
});

console.log(`\nDonnées de démonstration créées : ${all('SELECT id FROM members').length} adhérents, ${scalar('SELECT COUNT(*) FROM subscriptions')} cotisations, ${scalar('SELECT COUNT(*) FROM donations')} dons.`);
console.log('Comptes : demo@socius.test (admin), tresorier@socius.test, secretaire@socius.test — mot de passe : voir src/db/seed.ts (DEMO_PASSWORD).');
process.exit(0);
