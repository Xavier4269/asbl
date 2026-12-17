-- =============================================================================
-- Socius (association) : n° d'entreprise (BCE) du donateur, quand le don en ligne
-- est fait par une organisation (« Je suis : une organisation »). Facultatif.
-- L'organisation elle-même va dans donor_company, qui existe déjà.
-- Appliqué automatiquement au déploiement (npm run migrate) ; ré-exécutable sans risque.
-- =============================================================================

alter table donations add column if not exists donor_company_number text;
