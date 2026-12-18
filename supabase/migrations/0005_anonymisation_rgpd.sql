-- =============================================================================
-- Socius (association) : ANONYMISATION des données d'une personne qui demande leur effacement,
-- depuis le portail (compte supprimé là-bas) ou depuis « Supprimer mes données personnelles »
-- dans l'espace membre. Appliqué automatiquement au déploiement ; ré-exécutable.
--
--  1. Liaisons ON DELETE protégées : supprimer une fiche d'adhérent effaçait ses cotisations
--     (CASCADE) et détachait dons, factures, paiements et demandes de paiement (SET NULL). Ces
--     liaisons passent en RESTRICT : la base refuse désormais de supprimer une fiche qui a un
--     historique d'argent ; on l'anonymise.
--  2. Le COMPTE de connexion est anonymisé (gardé, sans donnée personnelle, fermé).
--  3. La FICHE D'ADHÉRENT :
--      - sans cotisation, don, facture ni paiement : anonymisée tout de suite ;
--      - sinon : MINIMUM LÉGAL gardé (nom, prénom, société, n° d'entreprise, adresse : registre
--        des membres et pièces comptables), tout le reste effacé tout de suite (e-mail, téléphones,
--        date de naissance, n° national, IBAN, notes, champs personnalisés, étiquettes,
--        consentements, inscriptions aux événements, e-mails envoyés). La fiche passe
--        « démissionnaire » et est anonymisée automatiquement le 31 décembre de l'année de la
--        dernière pièce (ou de la demande) + N ans (réglage rgpd_conservation_annees, 10 par défaut),
--        par la tâche quotidienne (rgpd_anonymiser_echus).
--     Les dons et factures gardent, comme le veut la loi, l'identité recopiée au moment de leur
--     émission (donor_*, customer_*).
-- Remplace effacer_compte_portail de 0002_effacement_portail.sql.
-- =============================================================================

-- 1. Liaisons protégées
do $$
declare
  r record;
  c text;
begin
  for r in select * from (values ('subscriptions', 'member_id', 'members'), ('donations', 'member_id', 'members'),
                                 ('invoices', 'member_id', 'members'), ('payments', 'member_id', 'members'),
                                 ('payment_requests', 'member_id', 'members')) v(tbl, col, ref) loop
    c := null;
    select con.conname into c
      from pg_constraint con join pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
     where con.contype = 'f' and con.conrelid = r.tbl::regclass and a.attname = r.col and cardinality(con.conkey) = 1
       and con.confdeltype <> 'r';
    if c is not null then
      execute format('alter table %I drop constraint %I', r.tbl, c);
      execute format('alter table %I add constraint %I foreign key (%I) references %I(id) on delete restrict', r.tbl, c, r.col, r.ref);
    end if;
  end loop;
end $$;

-- Durée de conservation légale (années), modifiable dans la table settings
insert into settings (key, value) values ('rgpd_conservation_annees', '10') on conflict (key) do nothing;

create or replace function forbid_change() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE' and tg_table_name in ('audit_log', 'data_history')
     and current_setting('app.effacement_rgpd', true) = 'on' then
    return new;
  end if;
  raise exception 'Table % en ajout seul : modification et suppression interdites', tg_table_name;
end $$;

create or replace function rgpd_garder(j jsonb, cles text[]) returns jsonb
language sql immutable as $$
  select case when j is null or jsonb_typeof(j) <> 'object' then j
              else coalesce((select jsonb_object_agg(e.key, e.value) from jsonb_each(j) e where e.key = any(cles)), '{}'::jsonb) end
$$;

-- Fin de la conservation légale d'une fiche : NULL si aucune pièce n'oblige à la garder
create or replace function membre_fin_conservation(p_member bigint) returns date
language plpgsql stable set search_path = public as $$
declare
  v_ans    int := coalesce((select nullif(btrim(value), '')::int from settings where key = 'rgpd_conservation_annees'), 10);
  v_der    text;
begin
  if not exists (select 1 from subscriptions where member_id = p_member)
     and not exists (select 1 from payments where member_id = p_member)
     and not exists (select 1 from donations where member_id = p_member)
     and not exists (select 1 from invoices where member_id = p_member) then
    return null;
  end if;
  select greatest(
           (select max(coalesce(date_end, date_start)) from subscriptions where member_id = p_member),
           (select max(date) from payments where member_id = p_member),
           (select max(date) from donations where member_id = p_member),
           (select max(date) from invoices where member_id = p_member),
           (select left(coalesce(deletion_requested_at, now_text()), 10) from members where id = p_member))
    into v_der;
  return make_date(left(v_der, 4)::int + v_ans, 12, 31);
end $$;

-- Anonymise une fiche d'adhérent. p_complet = false : garde le minimum légal tant que la
-- conservation court ; true (ou rien à conserver) : anonymisation complète, comme le bouton
-- « Anonymiser » (fichiers des documents de la fiche renvoyés pour suppression du stockage).
create or replace function anonymiser_membre(p_member bigint, p_complet boolean default false) returns jsonb
language plpgsql set search_path = public as $$
declare
  m          record;
  v_fin      date;
  v_fichiers text[] := '{}';
  v_perso    text[] := array['civility', 'email', 'phone', 'mobile', 'birth_date', 'national_id_enc', 'iban_enc',
                             'note_private', 'note_public', 'custom_json', 'public_profile', 'newsletter_consent', 'gdpr_consent_at'];
begin
  select id, ref, anonymized_at into m from members where id = p_member for update;
  if not found or m.anonymized_at is not null then
    return jsonb_build_object('trouve', false);
  end if;
  perform set_config('app.effacement_rgpd', 'on', true);
  v_fin := membre_fin_conservation(p_member);

  -- Ce qui n'est jamais une obligation légale : effacé tout de suite
  update members
     set civility = null, email = null, phone = null, mobile = null, birth_date = null, national_id_enc = null,
         iban_enc = null, public_profile = 0, newsletter_consent = 0, gdpr_consent_at = null, note_private = null,
         note_public = null, custom_json = '{}',
         status = case when status in ('draft', 'active') then 'resigned' else status end,
         resigned_at = coalesce(resigned_at, to_char(now(), 'YYYY-MM-DD')),
         deletion_requested_at = coalesce(deletion_requested_at, now_text()), updated_at = now_text()
   where id = p_member;
  delete from member_tags where member_id = p_member;
  update event_registrations set name = 'Anonyme', email = 'anonyme@invalid', phone = null, note = null where member_id = p_member;
  update email_outbox set to_email = 'anonyme@invalid', body_text = '[supprimé]' where member_id = p_member;
  update data_history set old_data = old_data - v_perso, new_data = new_data - v_perso
   where table_name = 'members' and row_id = p_member::text;
  update data_history set old_data = old_data - array['name', 'email', 'phone', 'note'], new_data = new_data - array['name', 'email', 'phone', 'note']
   where table_name = 'event_registrations'
     and row_id in (select id::text from event_registrations where member_id = p_member);

  if p_complet or v_fin is null then
    -- Plus rien à conserver : identité effacée (comme « Anonymiser »), documents de la fiche supprimés
    update members
       set first_name = 'Anonyme', last_name = ref, company = null, company_number = null, address = null,
           postal_code = null, city = null, region = null, anonymized_at = now_text(), deletion_requested_at = null,
           updated_at = now_text()
     where id = p_member;
    select coalesce(array_agg(stored_name), '{}') into v_fichiers from documents where entity = 'member' and entity_id = p_member;
    delete from documents where entity = 'member' and entity_id = p_member;
    update data_history set old_data = old_data - 'original_name', new_data = new_data - 'original_name'
     where table_name = 'documents' and coalesce(old_data, new_data)->>'entity' = 'member'
       and coalesce(old_data, new_data)->>'entity_id' = p_member::text;
    -- Compte de connexion encore lié (demande antérieure à cette version) : anonymisé aussi
    perform anonymiser_compte(id, 'conservation') from users
      where member_id = p_member and email not like 'supprime-%@compte-supprime.invalid';
    update data_history
       set old_data = rgpd_garder(old_data, array['id', 'ref', 'type_id', 'nature', 'status', 'joined_at', 'validated_at',
                                                 'resigned_at', 'subscription_end', 'source', 'anonymized_at', 'created_at']),
           new_data = rgpd_garder(new_data, array['id', 'ref', 'type_id', 'nature', 'status', 'joined_at', 'validated_at',
                                                 'resigned_at', 'subscription_end', 'source', 'anonymized_at', 'created_at'])
     where table_name = 'members' and row_id = p_member::text;
    insert into audit_log (user_label, action, entity, entity_id, details)
    values ('RGPD', 'gdpr.anonymized', 'member', p_member, json_build_object('documents', cardinality(v_fichiers))::text);
    return jsonb_build_object('trouve', true, 'ref', m.ref, 'fiche', 'anonymisee', 'fichiers', to_jsonb(v_fichiers));
  end if;

  insert into audit_log (user_label, action, entity, entity_id, details)
  values ('RGPD', 'gdpr.minimum_legal', 'member', p_member, json_build_object('conserve_jusqu_au', v_fin)::text);
  return jsonb_build_object('trouve', true, 'ref', m.ref, 'fiche', 'minimum_legal', 'jusqu_au', v_fin, 'fichiers', '[]'::jsonb);
end $$;

-- p_origine : 'portail' (compte supprimé sur le portail) ou 'espace' (lien de l'espace membre)
create or replace function anonymiser_compte(p_user bigint, p_origine text default 'portail') returns jsonb
language plpgsql set search_path = public as $$
declare
  u           record;
  v_member    bigint;
  v_fiche     jsonb;
  v_org       text;
  v_libelle   text := 'Compte supprimé #' || p_user;
  v_nom       text := 'Compte supprimé';
  v_email     text := 'supprime-' || p_user || '@compte-supprime.invalid';
  v_garder    text[] := array['id', 'role', 'member_id', 'active', 'created_at'];
begin
  select id, email, name, member_id into u from users where id = p_user for update;
  if not found or u.email = v_email then
    return jsonb_build_object('trouve', false);
  end if;
  perform set_config('app.effacement_rgpd', 'on', true);

  -- Fiche d'adhérent liée, pas encore anonymisée
  select id into v_member from members
   where anonymized_at is null and (id = u.member_id or email = lower(u.email))
   order by (id = u.member_id) desc nulls last, id limit 1;

  -- E-mails du compte (connexion, mot de passe), compteurs anti-abus, sessions et jetons
  delete from email_outbox where to_email = lower(u.email) and member_id is null;
  delete from rate_limits where strpos(key, lower(u.email)) > 0;
  delete from sessions where user_id = p_user;
  delete from user_tokens where user_id = p_user;

  -- Le compte reste (lien vers la fiche et les opérations qu'il a saisies) sans donnée personnelle
  update users
     set email = v_email, name = v_nom, password_hash = null, totp_secret_enc = null, totp_enabled = 0,
         totp_last_step = 0, active = 0, failed_logins = 0, locked_until = null, last_login_at = null,
         password_changed_at = null
   where id = p_user;

  -- Journaux du compte : les lignes restent, l'identité est remplacée
  update audit_log set user_label = v_libelle, ip = null where user_id = p_user;
  update audit_log
     set details = replace(replace(details, u.email, v_email), to_json(u.name)::text, to_json(v_nom)::text)
   where details is not null and entity = 'user' and entity_id = p_user;
  update data_history set app_user = v_libelle where app_user like '%#' || p_user or strpos(app_user, u.email) > 0;
  update data_history set old_data = rgpd_garder(old_data, v_garder), new_data = rgpd_garder(new_data, v_garder)
   where table_name = 'users' and row_id = p_user::text;

  -- Fiche d'adhérent : minimum légal ou anonymisation complète, et l'association est prévenue
  if v_member is not null then
    v_fiche := anonymiser_membre(v_member, false);
    select nullif(btrim(value), '') into v_org from settings where key = 'org_email';
    if v_org is not null then
      insert into email_outbox (to_email, subject, body_text, kind)
      values (lower(v_org), 'Effacement de données personnelles : ' || (v_fiche->>'ref'),
              'La personne liée à la fiche ' || (v_fiche->>'ref') || ' a demandé l''effacement de ses données'
              || case when p_origine = 'portail' then ' (compte supprimé sur le portail).' else ' (espace membre).' end || chr(10)
              || 'Son compte de connexion est fermé et ses coordonnées ont été effacées. '
              || case when v_fiche->>'fiche' = 'minimum_legal'
                      then 'Seule l''identité exigée par la loi (nom, adresse) est gardée, avec les cotisations, dons et factures, '
                           || 'jusqu''au ' || to_char((v_fiche->>'jusqu_au')::date, 'DD/MM/YYYY') || ' ; la fiche sera ensuite anonymisée automatiquement.'
                      else 'La fiche a été entièrement anonymisée (aucune pièce comptable à conserver).' end,
              'notification');
    end if;
  end if;

  insert into audit_log (user_label, action, entity, entity_id, details)
  values ('RGPD', 'rgpd.anonymisation', 'user', p_user,
          json_build_object('origine', p_origine, 'fiche_membre', v_fiche->>'ref', 'fiche', v_fiche->>'fiche',
                            'conserve_jusqu_au', v_fiche->>'jusqu_au')::text);
  return jsonb_build_object('trouve', true, 'mode', 'anonymise', 'fiche_membre', v_fiche->>'ref',
                            'fiche', v_fiche->>'fiche', 'jusqu_au', v_fiche->>'jusqu_au',
                            'fichiers', coalesce(v_fiche->'fichiers', '[]'::jsonb));
end $$;

-- Appelée par src/lib/portal-deletions.ts pour les comptes supprimés sur le portail
create or replace function effacer_compte_portail(p_user bigint) returns jsonb
language sql set search_path = public as $$ select anonymiser_compte(p_user, 'portail') $$;

-- Tâche quotidienne : anonymise les fiches dont l'effacement a été demandé et dont la conservation
-- légale est échue (ou n'est plus nécessaire). Renvoie les fichiers à supprimer du stockage.
create or replace function rgpd_anonymiser_echus() returns jsonb
language plpgsql set search_path = public as $$
declare
  r          record;
  v_res      jsonb;
  v_nb       int := 0;
  v_fichiers jsonb := '[]'::jsonb;
  v_fin      date;
  v_user     bigint;
begin
  for r in select id, email, phone, mobile, birth_date, national_id_enc, iban_enc, note_private, note_public,
                  custom_json, public_profile, newsletter_consent
             from members where deletion_requested_at is not null and anonymized_at is null order by id loop
    -- Demande faite avant cette version : le compte de connexion est encore ouvert ; il est
    -- anonymisé, et la fiche traitée avec lui (minimum légal ou anonymisation complète)
    select id into v_user from users where member_id = r.id and email not like 'supprime-%@compte-supprime.invalid';
    if v_user is not null then
      v_res := anonymiser_compte(v_user, 'demande');
      if v_res->>'fiche' = 'anonymisee' then
        v_nb := v_nb + 1;
        v_fichiers := v_fichiers || coalesce(v_res->'fichiers', '[]'::jsonb);
      end if;
      continue;
    end if;
    v_fin := membre_fin_conservation(r.id);
    if v_fin is null or v_fin < current_date then
      v_res := anonymiser_membre(r.id, true);
      v_nb := v_nb + 1;
      v_fichiers := v_fichiers || coalesce(v_res->'fichiers', '[]'::jsonb);
    elsif coalesce(r.email, r.phone, r.mobile, r.birth_date, r.national_id_enc, r.iban_enc, r.note_private, r.note_public) is not null
          or r.custom_json not in ('', '{}') or r.public_profile = 1 or r.newsletter_consent = 1 then
      -- Demande encore en conservation mais coordonnées présentes (demande d'avant cette version,
      -- ou saisies depuis) : seul le minimum légal reste
      perform anonymiser_membre(r.id, false);
    end if;
  end loop;
  return jsonb_build_object('anonymisees', v_nb, 'fichiers', v_fichiers);
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function anonymiser_compte(bigint, text), effacer_compte_portail(bigint), anonymiser_membre(bigint, boolean),
      membre_fin_conservation(bigint), rgpd_anonymiser_echus(), rgpd_garder(jsonb, text[]) from anon, authenticated, public;
  end if;
end $$;
