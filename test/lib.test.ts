import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

// Base isolée pour les tests
process.env.DATA_DIR = `./data-test-${process.pid}`;
process.env.DATABASE_URL ??= 'postgres://test@localhost:5432/test'; // jamais connecté : ces tests n'utilisent pas la base

const { escapeHtml, html, raw } = await import('../src/lib/html.ts');
const { parseMoney, addMonths, addDays, isDate } = await import('../src/lib/format.ts');
const { structuredRef, isValidStructuredRef, isValidIban, isValidCompanyNumber, isValidNationalId, epcPayload } = await import('../src/lib/belgium.ts');
const sec = await import('../src/lib/security.ts');
const { toCsv, parseCsv } = await import('../src/lib/csv.ts');
const { verifyWebhookSignature } = await import('../src/lib/stripe.ts');

test('html échappe toutes les interpolations', () => {
  const evil = '<script>alert("x")</script>';
  assert.equal(html`<p>${evil}</p>`.value, '<p>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;</p>');
  assert.equal(html`<a title="${"' onmouseover='x"}">`.value, '<a title="&#39; onmouseover=&#39;x">');
  assert.equal(html`${raw('<b>ok</b>')}`.value, '<b>ok</b>');
  assert.equal(html`${[1, '<i>']}`.value, '1&lt;i&gt;');
  assert.equal(escapeHtml('`'), '&#96;');
});

test('montants', () => {
  assert.equal(parseMoney('25'), 2500);
  assert.equal(parseMoney('12,50'), 1250);
  assert.equal(parseMoney('1 234,56'), 123456);
  assert.equal(parseMoney('1.234,56'), 123456);
  assert.ok(Number.isNaN(parseMoney('12,345')));
  assert.ok(Number.isNaN(parseMoney('abc')));
});

test('dates', () => {
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(addDays(addMonths('2026-03-15', 12), -1), '2027-03-14');
  assert.ok(isDate('2024-02-29'));
  assert.ok(!isDate('2023-02-29'));
});

test('communication structurée belge', () => {
  const ref = structuredRef(1_000_000_014);
  assert.match(ref, /^\+\+\+\d{3}\/\d{4}\/\d{5}\+\+\+$/);
  assert.ok(isValidStructuredRef(ref));
  assert.equal(structuredRef(97), '+++000/0000/09797+++'); // modulo 0 -> 97
  assert.ok(!isValidStructuredRef('+++000/0000/09796+++'));
});

test('IBAN, BCE, registre national', () => {
  assert.ok(isValidIban('BE68 5390 0754 7034'));
  assert.ok(!isValidIban('BE68 5390 0754 7035'));
  assert.ok(isValidIban('FR1420041010050500013M02606'));
  assert.ok(isValidCompanyNumber('0123.456.749'));
  assert.ok(!isValidCompanyNumber('0123.456.748'));
  assert.ok(isValidNationalId('85.07.30-033.28'));
  assert.ok(!isValidNationalId('85.07.30-033.29'));
  assert.ok(epcPayload({ name: 'ASBL', iban: 'BE68539007547034', amountCents: 2500, communication: '+++000/0000/09797+++' }).includes('EUR25.00'));
});

test('mots de passe : scrypt et politique', async () => {
  const h = await sec.hashPassword('Une phrase de passe solide !');
  assert.match(h, /^scrypt\$/);
  assert.ok(await sec.verifyPassword('Une phrase de passe solide !', h));
  assert.ok(!(await sec.verifyPassword('mauvais', h)));
  assert.ok(!(await sec.verifyPassword('x', null)));
  assert.ok(sec.passwordPolicyError('court'));
  assert.ok(sec.passwordPolicyError('azertyuiop'));
  assert.ok(sec.passwordPolicyError('MarieDupont-2026!', ['Dupont']));
  assert.equal(sec.passwordPolicyError('Jardin!Potager-Solidaire9'), null);
});

test('chiffrement AES-GCM authentifié', () => {
  const c = sec.encrypt('85073003328')!;
  assert.notEqual(c, '85073003328');
  assert.equal(sec.decrypt(c), '85073003328');
  assert.notEqual(sec.encrypt('x'), sec.encrypt('x')); // IV aléatoire
  const tampered = c.slice(0, -4) + (c.endsWith('AAAA') ? 'BBBB' : 'AAAA');
  assert.throws(() => sec.decrypt(tampered));
  assert.equal(sec.mask('BE68539007547034'), 'BE68 •••• 7034');
});

test('TOTP (RFC 6238) et anti-rejeu', () => {
  // Vecteur RFC 6238 (SHA-1, secret "12345678901234567890", T=59s -> 94287082, 6 derniers chiffres)
  const secret = sec.base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(sec.totpAt(secret, 1), '287082');
  const now = 1_700_000_000_000;
  const step = Math.floor(now / 30_000);
  const code = sec.totpAt(secret, step);
  assert.equal(sec.verifyTotp(secret, code, 0, now), step);
  assert.equal(sec.verifyTotp(secret, code, step, now), null); // déjà utilisé
  assert.equal(sec.verifyTotp(secret, '000000', 0, now) === step, false);
  assert.equal(sec.base32Decode(secret).toString(), '12345678901234567890');
});

test('CSV : neutralisation des formules et analyse', () => {
  const out = toCsv(['a', 'b'], [['=HYPERLINK("x")', 'texte; avec "guillemets"']]);
  assert.ok(out.includes(`'=HYPERLINK`));
  assert.ok(out.includes('"texte; avec ""guillemets"""'));
  assert.deepEqual(parseCsv('nom;prenom\r\n"Dupont; fils";Jean\n'), [['nom', 'prenom'], ['Dupont; fils', 'Jean']]);
  assert.deepEqual(parseCsv('a,b\n1,"x,y"'), [['a', 'b'], ['1', 'x,y']]);
});

test('signature des webhooks Stripe', () => {
  const secret = 'whsec_test';
  const body = Buffer.from('{"id":"evt_1"}');
  const t = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', secret).update(`${t}.`).update(body).digest('hex');
  assert.ok(verifyWebhookSignature(body, `t=${t},v1=${sig}`, secret));
  assert.ok(!verifyWebhookSignature(Buffer.from('{"id":"evt_2"}'), `t=${t},v1=${sig}`, secret));
  assert.ok(!verifyWebhookSignature(body, `t=${t - 1000},v1=${sig}`, secret)); // trop ancien
  assert.ok(!verifyWebhookSignature(body, undefined, secret));
});

test('coordonnées du portail → champs de la fiche adhérent', async () => {
  const { contactFromPortal } = await import('../src/lib/portal-sso.ts');
  assert.deepEqual(
    contactFromPortal('jean@exemple.be', { nom: 'J. Dupont', prenom: 'Jean', nom_famille: 'Dupont', telephone: '+32470123456', adresse_rue: ' Rue Haute 12 ', adresse_code_postal: '1000', adresse_ville: 'Bruxelles', adresse_pays: 'be' }),
    { name: 'Jean Dupont', first_name: 'Jean', last_name: 'Dupont', email: 'jean@exemple.be', phone: '', mobile: '+32470123456', address: 'Rue Haute 12', postal_code: '1000', city: 'Bruxelles', country: 'BE' },
  );
  const fixe = contactFromPortal('a@b.fr', { nom: 'Anne Martin', telephone: '+3222345678', adresse_pays: 'JP' });
  assert.equal(fixe.name, 'Anne Martin'); // sans prénom ni nom séparés : nom complet du profil
  assert.deepEqual([fixe.first_name, fixe.last_name], ['Anne', 'Martin']); // découpé pour le formulaire
  assert.equal(fixe.phone, '+3222345678');
  assert.equal(fixe.mobile, '');
  assert.equal(fixe.country, 'OTHER'); // pays absent de la liste Socius
  assert.deepEqual(contactFromPortal('x@y.be', { telephone: 42, adresse_rue: null }), { name: '', first_name: '', last_name: '', email: 'x@y.be', phone: '', mobile: '', address: '', postal_code: '', city: '', country: '' });
});

test.after(async () => {
  const { rmSync } = await import('node:fs');
  
  rmSync(process.env.DATA_DIR!, { recursive: true, force: true });
});
