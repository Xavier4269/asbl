# Socius — gestion d'association (ASBL)

Application web sécurisée de gestion d'association, inspirée du module « Adhérents » de Dolibarr et de l'ergonomie des outils SaaS modernes. Pensée pour les ASBL belges (communication structurée, registre des membres du CSA, attestations fiscales 281.71), elle convient aussi aux autres associations.

## Démarrage rapide

Prérequis : **Node.js 24 ou plus récent**. Aucune base de données à installer : SQLite est intégré à Node.

```powershell
npm install
npm run seed      # données de démonstration (facultatif)
npm start         # http://localhost:3000
```

Comptes de démonstration créés par `npm run seed` : `demo@socius.test` (administrateur), `tresorier@socius.test`, `secretaire@socius.test`. Le mot de passe est défini dans [src/db/seed.ts](src/db/seed.ts) (variable `DEMO_PASSWORD`).

Pour une vraie installation (sans données de démonstration) :

```powershell
npm run create-admin -- vous@votre-asbl.be "Prénom Nom"
```

La commande affiche un lien d'activation pour choisir le mot de passe.

## Fonctionnalités

| Domaine | Fonctions |
|---|---|
| **Adhérents** | Fiches personnes physiques et morales, statuts (à valider, validé, résilié, exclu), catégories (tags), champs personnalisés, recherche et filtres, import et export CSV, étiquettes d'adresse, carte de membre imprimable avec QR code de vérification, documents joints, historique |
| **Types d'adhérent** | Montant, montant libre, durée, droit de vote, ouverture au public, validation automatique |
| **Cotisations** | Période glissante ou année civile, reçus imprimables, suivi « à jour / expire / en retard » |
| **Relances** | Rappels automatiques avant et après échéance (J-30, J-7, J+7…), avec lien de paiement, sans doublon |
| **Adhésion en ligne** | Formulaire public : fiche créée et pré-remplie automatiquement, consentement RGPD, anti-spam, paiement immédiat |
| **Espace membre** | Profil modifiable, cotisations et reçus, renouvellement en ligne, carte, inscriptions, export et suppression de ses données |
| **Paiements** | Stripe (Bancontact, cartes), virement avec communication structurée `+++xxx/xxxx/xxxxx+++` et QR code EPC, rapprochement automatique d'un extrait bancaire CSV |
| **Trésorerie** | Comptes (banque, caisse, en ligne), écritures, rapprochement, recettes et dépenses par nature, export CSV |
| **Dons** | Promesses et dons, page de don publique, attestations fiscales (seuil de 40 €), export pour Belcotax |
| **Factures** | Brouillon, numérotation continue à la validation, TVA multi-taux, PDF, envoi et paiement en ligne |
| **Dépenses** | Fournisseurs, catégories, justificatifs, paiement |
| **Événements** | Agenda public, inscriptions, capacité, tarif membre, paiement, présences, export, message aux inscrits |
| **Inventaire** | Articles, emplacements, seuils d'alerte, mouvements de stock |
| **E-mailings** | Envois ciblés (statut, type, catégorie, cotisation), variables de personnalisation, communications statutaires, désinscription en un clic, journal des e-mails |
| **Registre des membres** | Registre légal (art. 9:3 CSA), imprimable et exportable |
| **Statistiques** | Entrées et sorties, taux de renouvellement, répartition par type, âge et localité, recettes par année |
| **Administration** | Paramètres, utilisateurs et rôles, journal d'audit, sauvegarde |

## Sécurité

- **Authentification** : mots de passe hachés avec scrypt (12 caractères minimum, refus des mots de passe courants ou contenant le nom), verrouillage après 5 échecs, limitation de débit, double authentification TOTP (pouvant être rendue obligatoire pour les gestionnaires), anti-rejeu des codes.
- **Sessions** : jeton aléatoire opaque dont seule l'empreinte est stockée. Cookie `HttpOnly`, `SameSite=Lax` et `Secure`/`__Host-` en HTTPS. Expiration après inactivité et au bout de 12 h, nouveau jeton à la connexion, liste et révocation des sessions.
- **Autorisations** : rôles administrateur, trésorier, secrétaire, lecture seule et membre, vérifiés côté serveur sur chaque route.
- **CSRF** : jeton par session (ou dérivé HMAC pour les visiteurs) et contrôle de l'en-tête `Origin` sur chaque requête POST.
- **XSS** : gabarits échappés par défaut et Content-Security-Policy stricte (aucun script en ligne).
- **En-têtes** : HSTS, X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy, COOP/CORP.
- **Données sensibles** : numéro de registre national, IBAN et secrets 2FA chiffrés (AES-256-GCM). Ils sont masqués à l'affichage, et chaque consultation en clair est journalisée.
- **Fichiers** : liste blanche d'extensions et vérification de la signature binaire. Stockage hors du dossier web sous un nom aléatoire, téléchargement forcé en pièce jointe et isolé (`sandbox`).
- **Paiements** : signature des webhooks Stripe vérifiée, contrôle du montant et de la devise, traitement idempotent. Aucune donnée de carte ne transite par l'application.
- **RGPD** : consentements horodatés, export des données (JSON), demande de suppression depuis l'espace membre, anonymisation qui conserve les pièces comptables légales, politique de confidentialité générée.
- **Traçabilité** : journal d'audit des connexions, modifications, exports et accès aux données sensibles.
- **Exports** : neutralisation des formules dans les CSV (injection CSV).

## Mise en production

1. Copiez `.env.example` en `.env`, puis renseignez `NODE_ENV=production`, `BASE_URL=https://…` et une `SECRET_KEY` aléatoire (la commande pour la générer figure dans le fichier).
2. Placez l'application derrière un reverse proxy HTTPS (Caddy, nginx) avec `TRUST_PROXY=1`.
3. Configurez SMTP pour l'envoi réel des e-mails (sans SMTP, ils restent dans le journal).
4. Stripe (facultatif) : renseignez `STRIPE_SECRET_KEY` et `STRIPE_WEBHOOK_SECRET`, puis déclarez le webhook `https://votre-domaine/webhooks/stripe`.
5. Planifiez `npm run backup` chaque jour et **sauvegardez `SECRET_KEY` séparément** : sans elle, les données chiffrées sont illisibles.
6. Activez « 2FA obligatoire pour les gestionnaires » dans Paramètres › Sécurité.

## Développement

```powershell
npm run dev        # rechargement automatique
npm run typecheck  # vérification TypeScript
npm test           # tests unitaires
```

Architecture : Node.js (TypeScript exécuté nativement), Express 5 et SQLite intégré (`node:sqlite`). Le rendu se fait côté serveur, sans framework front-end. Seules quatre dépendances sont utilisées à l'exécution (express, multer, nodemailer, qrcode).

```
src/
  server.ts          en-têtes de sécurité, routes, tâches de fond
  config.ts          configuration (.env)
  db/                schéma SQL, migrations, données de démonstration, sauvegarde
  lib/               sécurité, authentification, validation, e-mails, Stripe, outils belges
  services/          logique métier (adhérents, cotisations, paiements)
  routes/            un fichier par module
  views/             mise en page, composants, graphiques SVG
  jobs/reminders.ts  relances automatiques
public/              CSS et JavaScript
test/                tests unitaires
```
