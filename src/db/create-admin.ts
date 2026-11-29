/**
 * Crée un compte administrateur et affiche un lien d'activation (valable 7 jours)
 * pour choisir le mot de passe. Aucun mot de passe ne transite en clair.
 *
 *   npm run create-admin -- admin@monasbl.be "Prénom Nom"
 */
import { get, run } from './index.ts';
import { EMAIL_RE } from '../lib/validate.ts';
import { issueUserToken } from '../routes/auth.ts';

const [email, ...nameParts] = process.argv.slice(2);
const name = nameParts.join(' ').trim() || 'Administrateur';

if (!email || !EMAIL_RE.test(email)) {
  console.error('Usage : npm run create-admin -- adresse@email.be "Prénom Nom"');
  process.exit(1);
}

const existing = await get<{ id: number; role: string }>('SELECT id, role FROM users WHERE email = ?', email.toLowerCase());
let id: number;
if (existing) {
  await run("UPDATE users SET role = 'admin', active = 1, member_id = NULL WHERE id = ?", existing.id);
  id = existing.id;
  console.log(`Compte existant promu administrateur : ${email}`);
} else {
  id = (await run("INSERT INTO users (email, name, role) VALUES (?, ?, 'admin')", email.toLowerCase(), name)).id;
  console.log(`Administrateur créé : ${email}`);
}
console.log(`\nOuvrez ce lien pour choisir le mot de passe (valable 7 jours) :\n${await issueUserToken(id, 'invite')}\n`);
process.exit(0);
