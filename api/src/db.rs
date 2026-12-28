//! SQLite storage. One file, WAL, foreign keys on; audit is append-only.

use rusqlite::Connection;
use std::path::Path;

pub const SCHEMA_VERSION: i64 = 6;

const SCHEMA: &str = r#"
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- People who sign in (WeChat openid, stored hashed) ------------------------
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  login_key TEXT NOT NULL UNIQUE,          -- sha256("wechat:" || openid) or "dev:<name>"
  display_name TEXT NOT NULL,
  theme TEXT NOT NULL DEFAULT 'companion',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
-- The people an account looks after: exactly one 'self', plus family -------
CREATE TABLE IF NOT EXISTS persons (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  relation TEXT NOT NULL CHECK (relation IN ('self','child','parent','spouse','other')),
  name TEXT NOT NULL DEFAULT '',
  sex TEXT NOT NULL DEFAULT '' CHECK (sex IN ('','female','male')),
  birth_date TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS persons_one_self ON persons(account_id) WHERE relation = 'self';

-- Organisations, departments (科室), projects ------------------------------
CREATE TABLE IF NOT EXISTS orgs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('hospital','clinic','school','company')),
  name TEXT NOT NULL,
  short_code TEXT NOT NULL UNIQUE,
  city TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS org_templates (
  org_id TEXT NOT NULL REFERENCES orgs(id),
  template_code TEXT NOT NULL,
  PRIMARY KEY (org_id, template_code)
);
CREATE TABLE IF NOT EXISTS departments (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  name TEXT NOT NULL,
  short_code TEXT NOT NULL,
  UNIQUE (org_id, short_code)
);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  department_id TEXT REFERENCES departments(id),
  template_code TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','closed')),
  created_at TEXT NOT NULL,
  FOREIGN KEY (org_id, template_code) REFERENCES org_templates(org_id, template_code)
);
CREATE TABLE IF NOT EXISTS practitioners (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  department_id TEXT REFERENCES departments(id),
  account_id TEXT REFERENCES accounts(id),
  name TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  specialty TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_practitioners (
  project_id TEXT NOT NULL REFERENCES projects(id),
  practitioner_id TEXT NOT NULL REFERENCES practitioners(id),
  role TEXT NOT NULL,
  PRIMARY KEY (project_id, practitioner_id)
);
-- Who may administer or invite --------------------------------------------
CREATE TABLE IF NOT EXISTS memberships (
  account_id TEXT NOT NULL REFERENCES accounts(id),
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('org','project')),
  scope_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('org_admin','project_admin','staff','researcher')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (account_id, scope_kind, scope_id, role)
);

-- Onboarding: invitation -> request -> approval -> patient record (建档) ---
CREATE TABLE IF NOT EXISTS invitations (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  project_id TEXT NOT NULL REFERENCES projects(id),
  channel TEXT NOT NULL CHECK (channel IN ('qr','card')),
  created_by TEXT NOT NULL REFERENCES accounts(id),
  practitioner_id TEXT REFERENCES practitioners(id),
  invitee_name TEXT NOT NULL DEFAULT '',
  max_uses INTEGER,
  uses INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS enrollment_requests (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  invitation_id TEXT NOT NULL REFERENCES invitations(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  person_id TEXT NOT NULL REFERENCES persons(id),
  intake TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','withdrawn')),
  note TEXT NOT NULL DEFAULT '',
  decided_by TEXT REFERENCES accounts(id),
  decided_at TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS requests_one_pending ON enrollment_requests(project_id, person_id) WHERE status = 'pending';
CREATE TABLE IF NOT EXISTS patient_records (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  person_id TEXT NOT NULL REFERENCES persons(id),
  record_no TEXT NOT NULL UNIQUE,
  primary_practitioner_id TEXT REFERENCES practitioners(id),
  request_id TEXT NOT NULL REFERENCES enrollment_requests(id),
  intake TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','closed')),
  created_at TEXT NOT NULL,
  UNIQUE (project_id, person_id)
);

-- Self-reported observations (vitals) ------------------------------------
CREATE TABLE IF NOT EXISTS observations (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES persons(id),
  code TEXT NOT NULL,
  value REAL NOT NULL,
  at TEXT NOT NULL,
  recorded_by TEXT NOT NULL REFERENCES accounts(id)
);
CREATE INDEX IF NOT EXISTS observations_by_person ON observations(person_id, code, at);

-- Append-only audit trail -------------------------------------------------
CREATE TABLE IF NOT EXISTS audit (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
);
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS records_no_delete BEFORE DELETE ON patient_records BEGIN SELECT RAISE(ABORT, 'patient records are never deleted'); END;
"#;

/// Schema v2: oncology ePRO (symptom self-report at T0/T1/T2 of each chemotherapy
/// cycle). Ported from the JavaScript study server; one participant per patient
/// record of an `oncology_epro` project. Submissions and revisions are immutable.
const EPRO_SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS epro_config (
  project_id TEXT PRIMARY KEY REFERENCES projects(id),
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS epro_participants (
  record_id TEXT PRIMARY KEY REFERENCES patient_records(id),
  project_id TEXT NOT NULL REFERENCES projects(id),
  code TEXT NOT NULL,
  synthetic INTEGER NOT NULL CHECK (synthetic IN (0,1)),
  consent_version TEXT NOT NULL DEFAULT '',
  consent_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','withdrawn')),
  withdrawn_at TEXT,
  withdraw_reason TEXT NOT NULL DEFAULT '',
  alias TEXT NOT NULL DEFAULT '',
  demographics TEXT NOT NULL DEFAULT '{}',
  clinical TEXT NOT NULL DEFAULT '{}',
  sus_score TEXT NOT NULL DEFAULT '',
  hidden_at TEXT,
  hidden_by TEXT,
  hidden_reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (project_id, code)
);
CREATE TABLE IF NOT EXISTS epro_cycles (
  record_id TEXT NOT NULL REFERENCES epro_participants(record_id),
  cycle_no INTEGER NOT NULL CHECK (cycle_no BETWEEN 1 AND 99),
  infusion_date TEXT NOT NULL,
  outcome TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (record_id, cycle_no)
);
CREATE TABLE IF NOT EXISTS epro_submissions (
  id TEXT PRIMARY KEY,
  record_id TEXT NOT NULL REFERENCES epro_participants(record_id),
  cycle_no INTEGER NOT NULL,
  visit_label TEXT NOT NULL,
  client_id TEXT,
  completed_at TEXT NOT NULL,
  entered_at TEXT NOT NULL,
  entered_by TEXT NOT NULL REFERENCES accounts(id),
  mode TEXT NOT NULL CHECK (mode IN ('electronic','paper','phone')),
  filler TEXT NOT NULL CHECK (filler IN ('self','proxy')),
  duration_sec INTEGER,
  instrument_version TEXT NOT NULL,
  instrument_language TEXT NOT NULL,
  alert_rule_version TEXT NOT NULL,
  responses TEXT NOT NULL,
  UNIQUE (record_id, cycle_no, visit_label)
);
CREATE TABLE IF NOT EXISTS epro_revisions (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL REFERENCES epro_submissions(id),
  responses TEXT NOT NULL,
  reason TEXT NOT NULL,
  edited_by TEXT NOT NULL REFERENCES accounts(id),
  edited_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS epro_verifications (
  submission_id TEXT PRIMARY KEY REFERENCES epro_submissions(id),
  verified_by TEXT NOT NULL REFERENCES accounts(id),
  verified_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS epro_contacts (
  id TEXT PRIMARY KEY,
  record_id TEXT NOT NULL REFERENCES epro_participants(record_id),
  cycle_no INTEGER NOT NULL,
  visit_label TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('push_am','push_pm','phone')),
  reached INTEGER NOT NULL CHECK (reached IN (0,1)),
  note TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL,
  by_account TEXT NOT NULL REFERENCES accounts(id)
);
CREATE TABLE IF NOT EXISTS epro_missed (
  id TEXT PRIMARY KEY,
  record_id TEXT NOT NULL REFERENCES epro_participants(record_id),
  cycle_no INTEGER NOT NULL,
  visit_label TEXT NOT NULL,
  reason TEXT NOT NULL,
  at TEXT NOT NULL,
  by_account TEXT NOT NULL REFERENCES accounts(id),
  UNIQUE (record_id, cycle_no, visit_label)
);
CREATE TABLE IF NOT EXISTS epro_alert_actions (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL REFERENCES epro_submissions(id),
  type TEXT NOT NULL CHECK (type IN ('teleConsult','pathwayUpdate','medicationAdjust','adviceOnly')),
  notes TEXT NOT NULL DEFAULT '',
  follow_up INTEGER NOT NULL CHECK (follow_up IN (0,1)),
  at TEXT NOT NULL,
  by_account TEXT NOT NULL REFERENCES accounts(id)
);
CREATE TABLE IF NOT EXISTS epro_drafts (
  account_id TEXT NOT NULL REFERENCES accounts(id),
  draft_key TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (account_id, draft_key)
);
-- Staff signature PIN: re-entered to sign revisions and study-configuration changes.
CREATE TABLE IF NOT EXISTS staff_pins (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id),
  salt TEXT NOT NULL,
  hash TEXT NOT NULL,
  failures INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  updated_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS epro_submissions_immutable BEFORE UPDATE ON epro_submissions BEGIN SELECT RAISE(ABORT, 'submissions are immutable; add a revision'); END;
CREATE TRIGGER IF NOT EXISTS epro_submissions_no_delete BEFORE DELETE ON epro_submissions BEGIN SELECT RAISE(ABORT, 'submissions are never deleted'); END;
CREATE TRIGGER IF NOT EXISTS epro_revisions_immutable BEFORE UPDATE ON epro_revisions BEGIN SELECT RAISE(ABORT, 'revisions are immutable'); END;
CREATE TRIGGER IF NOT EXISTS epro_revisions_no_delete BEFORE DELETE ON epro_revisions BEGIN SELECT RAISE(ABORT, 'revisions are never deleted'); END;
CREATE TRIGGER IF NOT EXISTS epro_participants_no_delete BEFORE DELETE ON epro_participants BEGIN SELECT RAISE(ABORT, 'participants are hidden or withdrawn, never deleted'); END;
"#;

/// Web sign-in (v3): scan-to-login tickets and staff passwords.
const WEB_AUTH_SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS login_tickets (
  id TEXT PRIMARY KEY,                     -- shown in the QR code
  secret_hash TEXT NOT NULL,               -- only the browser that asked holds the secret
  device TEXT NOT NULL DEFAULT '',         -- the browser, shown on the phone before confirming
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('waiting','scanned','approved','denied','used')),
  account_id TEXT REFERENCES accounts(id), -- who scanned
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS login_tickets_expiry ON login_tickets(expires_at);
CREATE TABLE IF NOT EXISTS staff_passwords (
  username TEXT PRIMARY KEY,
  account_id TEXT NOT NULL UNIQUE REFERENCES accounts(id),
  salt TEXT NOT NULL,
  hash TEXT NOT NULL,
  failures INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  updated_at TEXT NOT NULL
);
"#;

/// v1 databases have a memberships CHECK without 'researcher'; SQLite cannot alter a
/// CHECK, so the table is rebuilt once, keeping every row.
const MEMBERSHIPS_V2: &str = r#"
CREATE TABLE memberships_v2 (
  account_id TEXT NOT NULL REFERENCES accounts(id),
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('org','project')),
  scope_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('org_admin','project_admin','staff','researcher')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (account_id, scope_kind, scope_id, role)
);
INSERT INTO memberships_v2 SELECT account_id, scope_kind, scope_id, role, created_at FROM memberships;
DROP TABLE memberships;
ALTER TABLE memberships_v2 RENAME TO memberships;
"#;

pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(path)?;
    migrate(&conn)?;
    Ok(conn)
}

pub fn open_memory() -> rusqlite::Result<Connection> {
    let conn = Connection::open_in_memory()?;
    migrate(&conn)?;
    Ok(conn)
}

fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(SCHEMA)?;
    let memberships_sql: String = conn.query_row(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'memberships'",
        [],
        |r| r.get(0),
    )?;
    if !memberships_sql.contains("researcher") {
        let tx = conn.unchecked_transaction()?;
        conn.execute_batch(MEMBERSHIPS_V2)?;
        tx.commit()?;
    }
    conn.execute_batch(EPRO_SCHEMA)?;
    conn.execute_batch(WEB_AUTH_SCHEMA)?;
    conn.execute_batch(crate::clinic::SCHEMA)?;
    conn.execute_batch(crate::schedule::SCHEMA)?;
    crate::schedule::migrate(conn)?;
    conn.execute_batch(crate::reminders::SCHEMA)?;
    crate::reminders::migrate(conn)?;
    conn.execute(
        "INSERT INTO meta(key, value) VALUES ('schema_version', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [SCHEMA_VERSION.to_string()],
    )?;
    Ok(())
}

/// Consistent online copy of the database (VACUUM INTO), for backups before deploys.
pub fn backup_to(conn: &Connection, file: &Path) -> rusqlite::Result<()> {
    conn.execute("VACUUM INTO ?1", [file.to_string_lossy()])?;
    Ok(())
}
