-- Socius — schéma v1. Montants en centimes (INTEGER), dates ISO 8601 (TEXT).

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE counters (
  key   TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);

-- ---------------------------------------------------------------- Utilisateurs
CREATE TABLE users (
  id                  INTEGER PRIMARY KEY,
  email               TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name                TEXT NOT NULL,
  password_hash       TEXT,
  role                TEXT NOT NULL CHECK (role IN ('admin','tresorier','secretaire','lecteur','membre')),
  member_id           INTEGER REFERENCES members(id) ON DELETE SET NULL,
  totp_secret_enc     TEXT,
  totp_enabled        INTEGER NOT NULL DEFAULT 0,
  totp_last_step      INTEGER NOT NULL DEFAULT 0,
  active              INTEGER NOT NULL DEFAULT 1,
  failed_logins       INTEGER NOT NULL DEFAULT 0,
  locked_until        TEXT,
  last_login_at       TEXT,
  password_changed_at TEXT,
  created_at          TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX users_member ON users(member_id) WHERE member_id IS NOT NULL;

CREATE TABLE sessions (
  id           TEXT PRIMARY KEY,           -- SHA-256 du jeton (le jeton brut n'est jamais stocké)
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf         TEXT NOT NULL,
  mfa_pending  INTEGER NOT NULL DEFAULT 0,
  ip           TEXT,
  user_agent   TEXT,
  created_at   TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at   TEXT NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE user_tokens (
  id         TEXT PRIMARY KEY,             -- SHA-256 du jeton
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose    TEXT NOT NULL CHECK (purpose IN ('reset','invite')),
  expires_at TEXT NOT NULL,
  used_at    TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------------------------------------------------------------- Adhérents
CREATE TABLE member_types (
  id                    INTEGER PRIMARY KEY,
  label                 TEXT NOT NULL,
  description           TEXT,
  nature                TEXT NOT NULL DEFAULT 'both' CHECK (nature IN ('physique','morale','both')),
  subscription_required INTEGER NOT NULL DEFAULT 1,
  amount_cents          INTEGER NOT NULL DEFAULT 0,
  free_amount           INTEGER NOT NULL DEFAULT 0,
  duration_months       INTEGER NOT NULL DEFAULT 12,
  vote                  INTEGER NOT NULL DEFAULT 1,
  public_signup         INTEGER NOT NULL DEFAULT 1,
  auto_validate         INTEGER NOT NULL DEFAULT 0,
  color                 TEXT NOT NULL DEFAULT '#6366f1',
  active                INTEGER NOT NULL DEFAULT 1,
  created_at            TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE members (
  id                 INTEGER PRIMARY KEY,
  ref                TEXT NOT NULL UNIQUE,
  type_id            INTEGER NOT NULL REFERENCES member_types(id),
  nature             TEXT NOT NULL DEFAULT 'physique' CHECK (nature IN ('physique','morale')),
  civility           TEXT,
  first_name         TEXT,
  last_name          TEXT,
  company            TEXT,
  company_number     TEXT,
  email              TEXT COLLATE NOCASE,
  phone              TEXT,
  mobile             TEXT,
  address            TEXT,
  postal_code        TEXT,
  city               TEXT,
  country            TEXT NOT NULL DEFAULT 'BE',
  birth_date         TEXT,
  national_id_enc    TEXT,
  iban_enc           TEXT,
  status             TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','resigned','excluded')),
  public_profile     INTEGER NOT NULL DEFAULT 0,
  newsletter_consent INTEGER NOT NULL DEFAULT 0,
  gdpr_consent_at    TEXT,
  joined_at          TEXT,
  validated_at       TEXT,
  resigned_at        TEXT,
  subscription_end   TEXT,
  note_private       TEXT,
  note_public        TEXT,
  custom_json        TEXT NOT NULL DEFAULT '{}',
  card_token         TEXT NOT NULL UNIQUE,
  source             TEXT NOT NULL DEFAULT 'admin',
  deletion_requested_at TEXT,
  anonymized_at      TEXT,
  created_at         TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at         TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX members_status ON members(status);
CREATE INDEX members_type ON members(type_id);
CREATE INDEX members_email ON members(email);
CREATE INDEX members_end ON members(subscription_end);

CREATE TABLE tags (
  id    INTEGER PRIMARY KEY,
  label TEXT NOT NULL UNIQUE COLLATE NOCASE,
  color TEXT NOT NULL DEFAULT '#64748b'
);

CREATE TABLE member_tags (
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  tag_id    INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (member_id, tag_id)
);

CREATE TABLE custom_fields (
  id          INTEGER PRIMARY KEY,
  key         TEXT NOT NULL UNIQUE,
  label       TEXT NOT NULL,
  type        TEXT NOT NULL CHECK (type IN ('text','textarea','number','date','select','checkbox')),
  options     TEXT,
  required    INTEGER NOT NULL DEFAULT 0,
  public_form INTEGER NOT NULL DEFAULT 0,
  position    INTEGER NOT NULL DEFAULT 0,
  active      INTEGER NOT NULL DEFAULT 1
);

-- ---------------------------------------------------------------- Trésorerie
CREATE TABLE bank_accounts (
  id                    INTEGER PRIMARY KEY,
  label                 TEXT NOT NULL,
  kind                  TEXT NOT NULL DEFAULT 'bank' CHECK (kind IN ('bank','cash','online')),
  iban                  TEXT,
  bic                   TEXT,
  opening_balance_cents INTEGER NOT NULL DEFAULT 0,
  active                INTEGER NOT NULL DEFAULT 1,
  created_at            TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE payments (
  id              INTEGER PRIMARY KEY,
  account_id      INTEGER REFERENCES bank_accounts(id),
  date            TEXT NOT NULL,
  amount_cents    INTEGER NOT NULL,          -- > 0 recette, < 0 dépense
  method          TEXT NOT NULL CHECK (method IN ('cash','transfer','card','stripe','cheque','bancontact','direct_debit','other')),
  label           TEXT NOT NULL,
  category        TEXT NOT NULL CHECK (category IN ('subscription','donation','event','invoice','expense','other')),
  reference       TEXT,
  member_id       INTEGER REFERENCES members(id) ON DELETE SET NULL,
  donation_id     INTEGER REFERENCES donations(id) ON DELETE SET NULL,
  invoice_id      INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
  expense_id      INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
  registration_id INTEGER REFERENCES event_registrations(id) ON DELETE SET NULL,
  reconciled      INTEGER NOT NULL DEFAULT 0,
  created_by      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX payments_date ON payments(date);
CREATE INDEX payments_account ON payments(account_id);

CREATE TABLE subscriptions (
  id           INTEGER PRIMARY KEY,
  member_id    INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  type_id      INTEGER REFERENCES member_types(id),
  date_start   TEXT NOT NULL,
  date_end     TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  payment_id   INTEGER REFERENCES payments(id) ON DELETE SET NULL,
  receipt_ref  TEXT,
  note         TEXT,
  created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX subscriptions_member ON subscriptions(member_id);

-- Demandes de paiement en ligne / par virement (lien public à jeton aléatoire)
CREATE TABLE payment_requests (
  id                INTEGER PRIMARY KEY,
  token             TEXT NOT NULL UNIQUE,
  purpose           TEXT NOT NULL CHECK (purpose IN ('subscription','donation','event','invoice')),
  ref_id            INTEGER,
  member_id         INTEGER REFERENCES members(id) ON DELETE SET NULL,
  email             TEXT,
  description       TEXT NOT NULL,
  amount_cents      INTEGER NOT NULL,
  structured_ref    TEXT NOT NULL UNIQUE,
  status            TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','paid','cancelled')),
  stripe_session_id TEXT,
  payment_id        INTEGER REFERENCES payments(id) ON DELETE SET NULL,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at           TEXT,
  expires_at        TEXT NOT NULL
);

-- ---------------------------------------------------------------- Dons
CREATE TABLE donations (
  id                  INTEGER PRIMARY KEY,
  ref                 TEXT NOT NULL UNIQUE,
  member_id           INTEGER REFERENCES members(id) ON DELETE SET NULL,
  donor_name          TEXT NOT NULL,
  donor_company       TEXT,
  donor_email         TEXT,
  donor_address       TEXT,
  donor_postal_code   TEXT,
  donor_city          TEXT,
  donor_country       TEXT DEFAULT 'BE',
  donor_national_id_enc TEXT,
  amount_cents        INTEGER NOT NULL,
  date                TEXT NOT NULL,
  status              TEXT NOT NULL DEFAULT 'promise' CHECK (status IN ('promise','validated','paid','cancelled')),
  project             TEXT,
  note                TEXT,
  anonymous           INTEGER NOT NULL DEFAULT 0,
  created_at          TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------------------------------------------------------------- Événements
CREATE TABLE events (
  id                 INTEGER PRIMARY KEY,
  title              TEXT NOT NULL,
  slug               TEXT NOT NULL UNIQUE,
  description        TEXT,
  location           TEXT,
  starts_at          TEXT NOT NULL,
  ends_at            TEXT,
  capacity           INTEGER,
  price_cents        INTEGER NOT NULL DEFAULT 0,
  member_price_cents INTEGER,
  status             TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','closed','cancelled')),
  created_at         TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE event_registrations (
  id           INTEGER PRIMARY KEY,
  event_id     INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  member_id    INTEGER REFERENCES members(id) ON DELETE SET NULL,
  name         TEXT NOT NULL,
  email        TEXT NOT NULL,
  phone        TEXT,
  seats        INTEGER NOT NULL DEFAULT 1,
  amount_cents INTEGER NOT NULL DEFAULT 0,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','cancelled','attended')),
  paid         INTEGER NOT NULL DEFAULT 0,
  note         TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX registrations_event ON event_registrations(event_id);

-- ---------------------------------------------------------------- Facturation & dépenses
CREATE TABLE invoices (
  id               INTEGER PRIMARY KEY,
  ref              TEXT UNIQUE,
  member_id        INTEGER REFERENCES members(id) ON DELETE SET NULL,
  customer_name    TEXT NOT NULL,
  customer_email   TEXT,
  customer_address TEXT,
  customer_vat     TEXT,
  date             TEXT NOT NULL,
  due_date         TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','paid','cancelled')),
  total_ht_cents   INTEGER NOT NULL DEFAULT 0,
  total_vat_cents  INTEGER NOT NULL DEFAULT 0,
  total_ttc_cents  INTEGER NOT NULL DEFAULT 0,
  note             TEXT,
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE invoice_lines (
  id               INTEGER PRIMARY KEY,
  invoice_id       INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  description      TEXT NOT NULL,
  qty              REAL NOT NULL DEFAULT 1,
  unit_price_cents INTEGER NOT NULL,
  vat_rate         REAL NOT NULL DEFAULT 0,
  position         INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE expenses (
  id           INTEGER PRIMARY KEY,
  ref          TEXT NOT NULL UNIQUE,
  supplier     TEXT NOT NULL,
  date         TEXT NOT NULL,
  category     TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  vat_cents    INTEGER NOT NULL DEFAULT 0,
  description  TEXT,
  status       TEXT NOT NULL DEFAULT 'to_pay' CHECK (status IN ('to_pay','paid')),
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------------------------------------------------------------- Inventaire (stock)
CREATE TABLE stock_items (
  id               INTEGER PRIMARY KEY,
  name             TEXT NOT NULL,
  sku              TEXT UNIQUE,
  location         TEXT,
  quantity         INTEGER NOT NULL DEFAULT 0,
  alert_threshold  INTEGER NOT NULL DEFAULT 0,
  unit_value_cents INTEGER NOT NULL DEFAULT 0,
  note             TEXT,
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE stock_moves (
  id         INTEGER PRIMARY KEY,
  item_id    INTEGER NOT NULL REFERENCES stock_items(id) ON DELETE CASCADE,
  qty        INTEGER NOT NULL,
  reason     TEXT NOT NULL,
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------------------------------------------------------------- Documents
CREATE TABLE documents (
  id            INTEGER PRIMARY KEY,
  entity        TEXT NOT NULL CHECK (entity IN ('member','event','expense','invoice','donation','general')),
  entity_id     INTEGER,
  original_name TEXT NOT NULL,
  stored_name   TEXT NOT NULL UNIQUE,
  mime          TEXT NOT NULL,
  size          INTEGER NOT NULL,
  sha256        TEXT NOT NULL,
  uploaded_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX documents_entity ON documents(entity, entity_id);

-- ---------------------------------------------------------------- Communication
CREATE TABLE mailings (
  id               INTEGER PRIMARY KEY,
  subject          TEXT NOT NULL,
  body             TEXT NOT NULL,
  filters_json     TEXT NOT NULL DEFAULT '{}',
  statutory        INTEGER NOT NULL DEFAULT 0,
  status           TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent')),
  recipients_count INTEGER NOT NULL DEFAULT 0,
  sent_at          TEXT,
  created_by       INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE email_outbox (
  id         INTEGER PRIMARY KEY,
  to_email   TEXT NOT NULL,
  subject    TEXT NOT NULL,
  body_text  TEXT NOT NULL,
  kind       TEXT NOT NULL DEFAULT 'system',
  status     TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','failed','logged')),
  attempts   INTEGER NOT NULL DEFAULT 0,
  error      TEXT,
  mailing_id INTEGER REFERENCES mailings(id) ON DELETE SET NULL,
  member_id  INTEGER REFERENCES members(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at    TEXT
);
CREATE INDEX outbox_status ON email_outbox(status);

CREATE TABLE reminders_sent (
  member_id  INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  period_end TEXT NOT NULL,
  offset_days INTEGER NOT NULL,
  sent_at    TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (member_id, period_end, offset_days)
);

-- ---------------------------------------------------------------- Journal d'audit
CREATE TABLE audit_log (
  id         INTEGER PRIMARY KEY,
  at         TEXT NOT NULL DEFAULT (datetime('now')),
  user_id    INTEGER,
  user_label TEXT,
  ip         TEXT,
  action     TEXT NOT NULL,
  entity     TEXT,
  entity_id  INTEGER,
  details    TEXT
);
CREATE INDEX audit_at ON audit_log(at);
CREATE INDEX audit_entity ON audit_log(entity, entity_id);
