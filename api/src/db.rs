//! SQLite storage. One file, WAL, foreign keys on; audit is append-only.

use rusqlite::Connection;
use std::path::Path;

pub const SCHEMA_VERSION: i64 = 1;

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
  role TEXT NOT NULL CHECK (role IN ('org_admin','project_admin','staff')),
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
