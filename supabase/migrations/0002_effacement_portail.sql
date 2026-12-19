-- =============================================================================
-- Socius (association) : effacement d'une personne qui a supprimé son compte sur le portail.
-- Appliqué automatiquement au déploiement (npm run migrate) ; ré-exécutable sans risque.
--
--  - Le COMPTE de connexion est supprimé (sessions et jetons suivent) et l'identité qui s'y
--    rattache est retirée des journaux.
--  - La FICHE D'ADHÉRENT liée (users.member_id, ou même adresse e-mail) n'est PAS effacée
--    automatiquement : cotisations, dons, reçus fiscaux et registre des membres doivent être
--    conservés. Elle reçoit une demande de suppression RGPD, exactement comme « Demander la
--    suppression de mes données » dans l'espace membre : badge RGPD, filtre de la liste des
--    adhérents, e-mail à l'adresse de l'association. L'association vérifie ses obligations puis
--    clique « Anonymiser » (anonymizeMember : données personnelles effacées, comptabilité gardée).
-- Appelée par src/lib/portal-deletions.ts.
-- =============================================================================

-- Journaux en ajout seul : seule l'anonymisation RGPD (effacer_compte_portail) peut y
-- remplacer une identité. La suppression de lignes reste interdite dans tous les cas.
create or replace function forbid_change() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE' and tg_table_name in ('audit_log', 'data_history')
     and current_setting('app.effacement_rgpd', true) = 'on' then
    return new;
  end if;
  raise exception 'Table % en ajout seul : modification et suppression interdites', tg_table_name;
end $$;

-- Ne garde que certaines clés d'un objet JSON (historique d'un compte effacé)
create or replace function rgpd_garder(j jsonb, cles text[]) returns jsonb
language sql immutable as $$
  select case when j is null or jsonb_typeof(j) <> 'object' then j
              else coalesce((select jsonb_object_agg(e.key, e.value) from jsonb_each(j) e where e.key = any(cles)), '{}'::jsonb) end
$$;

create or replace function effacer_compte_portail(p_user bigint) returns jsonb
language plpgsql set search_path = public as $$
declare
  u           record;
  m           record;
  v_libelle   text := 'Compte supprimé #' || p_user;
  v_garder    text[] := array['id', 'role', 'member_id', 'active', 'totp_enabled', 'created_at'];
  v_org       text;
begin
  select id, email, name, member_id into u from users where id = p_user for update;
  if not found then
    return jsonb_build_object('trouve', false);
  end if;
  perform set_config('app.effacement_rgpd', 'on', true);

  -- Fiche d'adhérent liée, pas encore anonymisée
  select id, ref, deletion_requested_at into m from members
   where anonymized_at is null and (id = u.member_id or email = lower(u.email))
   order by (id = u.member_id) desc nulls last, id limit 1;

  -- E-mails du compte (connexion, mot de passe) ; ceux de la fiche suivent l'anonymisation de la fiche
  delete from email_outbox where to_email = lower(u.email) and member_id is null;
  delete from rate_limits where strpos(key, lower(u.email)) > 0;

  -- Le compte (sessions et jetons suivent)
  delete from users where id = p_user;

  -- Journaux du compte : les lignes restent, l'identité est remplacée
  update audit_log set user_label = v_libelle, ip = null where user_id = p_user;
  update audit_log
     set details = replace(replace(details, u.email, 'supprime-' || p_user || '@compte-supprime.invalid'),
                           to_json(u.name)::text, to_json('Compte supprimé'::text)::text)
   where details is not null and entity = 'user' and entity_id = p_user;
  update data_history set app_user = v_libelle where app_user like '%#' || p_user or strpos(app_user, u.email) > 0;
  update data_history set old_data = rgpd_garder(old_data, v_garder), new_data = rgpd_garder(new_data, v_garder)
   where table_name = 'users' and row_id = p_user::text;

  -- Fiche d'adhérent : demande de suppression transmise à l'association
  if m.id is not null and m.deletion_requested_at is null then
    update members set deletion_requested_at = now_text() where id = m.id;
    insert into audit_log (user_label, action, entity, entity_id, details)
    values ('Portail', 'gdpr.deletion_requested', 'member', m.id, '{"origine":"compte supprimé sur le portail"}');
    select nullif(btrim(value), '') into v_org from settings where key = 'org_email';
    if v_org is not null then
      insert into email_outbox (to_email, subject, body_text, kind)
      values (lower(v_org), 'Demande de suppression de données : ' || m.ref,
              'La personne liée à la fiche ' || m.ref || ' a supprimé son compte sur le portail.' || chr(10) ||
              'Son compte de connexion a été supprimé. La fiche d''adhérent est marquée « RGPD » : vérifiez les '
              || 'obligations légales (cotisations, reçus fiscaux, registre) puis anonymisez-la.',
              'notification');
    end if;
  end if;

  insert into audit_log (user_label, action, entity, entity_id, details)
  values ('Portail', 'rgpd.effacement_portail', 'user', p_user,
          json_build_object('mode', 'supprime', 'fiche_membre', m.ref)::text);
  return jsonb_build_object('trouve', true, 'mode', 'supprime', 'fiche_membre', m.ref);
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function effacer_compte_portail(bigint), rgpd_garder(jsonb, text[]) from anon, authenticated, public;
  end if;
end $$;
