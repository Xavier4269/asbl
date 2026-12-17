-- =============================================================================
-- Socius (association) : région, facultative, sur la fiche adhérent et sur les dons.
-- Saisie dans les formulaires d'adhésion et de don en ligne (et la fiche adhérent).
-- Appliqué automatiquement au déploiement (npm run migrate) ; ré-exécutable sans risque.
-- =============================================================================

alter table members add column if not exists region text;
alter table donations add column if not exists donor_region text;
