//! Domain logic over one SQLite connection. Synchronous and deterministic when
//! built with a fixed clock and sequential ids, so tests replay exactly.

use crate::catalog::{self, FieldDef};
use crate::error::{ApiError, ApiResult};
use crate::model::*;
use rand::RngCore;
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::cell::Cell;
use time::format_description::well_known::Rfc3339;
use time::{Date, Duration, OffsetDateTime};

pub const SESSION_DAYS: i64 = 30;
/// Portal persona themes, then the mini-program's warm companion themes (design B).
pub const THEMES: [&str; 8] = [
    "companion",
    "atelier",
    "bloom",
    "almanac",
    "peach",
    "sky",
    "honey",
    "dawn",
];

pub enum Clock {
    System,
    /// Starts at the given instant and advances one second per reading.
    Fixed(Cell<OffsetDateTime>),
}

pub enum Ids {
    Random,
    Seq(Cell<u64>),
}

pub struct Core {
    pub conn: Connection,
    clock: Clock,
    ids: Ids,
}

pub fn sha256(s: &str) -> String {
    hex::encode(Sha256::digest(s.as_bytes()))
}

pub fn mask_phone(p: &str) -> String {
    if p.len() == 11 {
        format!("{}****{}", &p[..3], &p[7..])
    } else if p.is_empty() {
        String::new()
    } else {
        "****".into()
    }
}

fn valid_phone(p: &str) -> bool {
    p.len() == 11 && p.starts_with('1') && p.bytes().all(|b| b.is_ascii_digit())
}

fn parse_date(s: &str) -> Option<Date> {
    let fmt = time::macros::format_description!("[year]-[month]-[day]");
    Date::parse(s, &fmt).ok()
}

impl Core {
    pub fn new(conn: Connection, clock: Clock, ids: Ids) -> Self {
        Self { conn, clock, ids }
    }

    pub fn deterministic(conn: Connection, start: OffsetDateTime) -> Self {
        Self::new(conn, Clock::Fixed(Cell::new(start)), Ids::Seq(Cell::new(0)))
    }

    // ---- clock, ids, secrets ----------------------------------------------

    pub fn now(&self) -> OffsetDateTime {
        match &self.clock {
            Clock::System => OffsetDateTime::now_utc(),
            Clock::Fixed(c) => {
                let t = c.get();
                c.set(t + Duration::seconds(1));
                t
            }
        }
    }

    /// Move a fixed (test) clock forward; the system clock is left alone.
    pub fn advance_clock(&self, by: Duration) {
        if let Clock::Fixed(c) = &self.clock {
            c.set(c.get() + by);
        }
    }

    pub fn stamp(&self) -> String {
        self.now().format(&Rfc3339).expect("rfc3339")
    }

    fn next_seq(c: &Cell<u64>) -> u64 {
        let n = c.get() + 1;
        c.set(n);
        n
    }

    pub fn new_id(&self, prefix: &str) -> String {
        match &self.ids {
            Ids::Random => {
                let mut b = [0u8; 8];
                rand::rng().fill_bytes(&mut b);
                format!("{prefix}_{}", hex::encode(b))
            }
            Ids::Seq(c) => format!("{prefix}_{:04}", Self::next_seq(c)),
        }
    }

    /// 20 lowercase hex characters: short enough for a QR `scene`, 80 bits of entropy.
    pub fn new_secret(&self) -> String {
        match &self.ids {
            Ids::Random => {
                let mut b = [0u8; 10];
                rand::rng().fill_bytes(&mut b);
                hex::encode(b)
            }
            Ids::Seq(c) => format!("{:020x}", 0xc0ffee_u64 * 1000 + Self::next_seq(c)),
        }
    }

    pub fn audit(
        &self,
        actor: &str,
        action: &str,
        entity: &str,
        entity_id: &str,
        detail: &str,
    ) -> ApiResult<()> {
        self.conn.execute(
            "INSERT INTO audit (at, actor, action, entity, entity_id, detail) VALUES (?1,?2,?3,?4,?5,?6)",
            params![self.stamp(), actor, action, entity, entity_id, detail],
        )?;
        Ok(())
    }

    // ---- accounts and sessions --------------------------------------------

    /// Sign in with a stable login key; first sign-in creates the account and its empty self profile.
    pub fn login(&self, login_key: &str, default_name: &str) -> ApiResult<Session> {
        let tx = self.conn.unchecked_transaction()?;
        let existing: Option<String> = self
            .conn
            .query_row(
                "SELECT id FROM accounts WHERE login_key = ?1",
                [login_key],
                |r| r.get(0),
            )
            .optional()?;
        let account_id = match existing {
            Some(id) => id,
            None => {
                let id = self.new_id("acc");
                let now = self.stamp();
                self.conn.execute(
                    // New accounts start in the warm 暖桃 theme of the mini-program (design B).
                    "INSERT INTO accounts (id, login_key, display_name, theme, created_at) VALUES (?1,?2,?3,'peach',?4)",
                    params![id, login_key, default_name, now],
                )?;
                self.conn.execute(
                    "INSERT INTO persons (id, account_id, relation, created_at) VALUES (?1,?2,'self',?3)",
                    params![self.new_id("per"), id, now],
                )?;
                self.audit(&id, "account.create", "account", &id, "")?;
                id
            }
        };
        let session = self.issue_session(&account_id, Duration::days(SESSION_DAYS))?;
        tx.commit()?;
        Ok(session)
    }

    /// A new bearer session for an existing account. The token is returned once and
    /// stored only as its hash.
    pub(crate) fn issue_session(&self, account_id: &str, ttl: Duration) -> ApiResult<Session> {
        let token = self.new_secret() + &self.new_secret();
        let now = self.now();
        let expires = (now + ttl).format(&Rfc3339).expect("rfc3339");
        self.conn.execute(
            "INSERT INTO sessions (token_hash, account_id, created_at, expires_at) VALUES (?1,?2,?3,?4)",
            params![sha256(&token), account_id, now.format(&Rfc3339).expect("rfc3339"), expires],
        )?;
        Ok(Session {
            token,
            expires_at: expires,
            me: self.me(account_id)?,
        })
    }

    pub fn account_for_token(&self, token: &str) -> ApiResult<String> {
        let row: Option<(String, String)> = self
            .conn
            .query_row(
                "SELECT account_id, expires_at FROM sessions WHERE token_hash = ?1",
                [sha256(token)],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let (account, expires) = row.ok_or_else(ApiError::unauthorized)?;
        let exp =
            OffsetDateTime::parse(&expires, &Rfc3339).map_err(|_| ApiError::unauthorized())?;
        if exp <= self.now() {
            return Err(ApiError::unauthorized());
        }
        Ok(account)
    }

    pub fn logout(&self, token: &str) -> ApiResult<()> {
        self.conn.execute(
            "DELETE FROM sessions WHERE token_hash = ?1",
            [sha256(token)],
        )?;
        Ok(())
    }

    fn person_row(r: &Row) -> rusqlite::Result<PersonView> {
        Ok(PersonView {
            id: r.get(0)?,
            relation: r.get(1)?,
            name: r.get(2)?,
            sex: r.get(3)?,
            birth_date: r.get(4)?,
            phone: r.get(5)?,
            theme: r.get(6)?,
        })
    }

    const PERSON_COLS: &'static str = "id, relation, name, sex, birth_date, phone, theme";

    pub fn persons(&self, account: &str) -> ApiResult<Vec<PersonView>> {
        let mut st = self.conn.prepare(&format!(
            "SELECT {} FROM persons WHERE account_id = ?1 ORDER BY relation != 'self', created_at, id",
            Self::PERSON_COLS
        ))?;
        let rows = st
            .query_map([account], Self::person_row)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    fn own_person(&self, account: &str, person_id: Option<&str>) -> ApiResult<PersonView> {
        let persons = self.persons(account)?;
        match person_id {
            None => persons
                .into_iter()
                .find(|p| p.relation == "self")
                .ok_or_else(|| ApiError::not_found("本人档案")),
            Some(id) => persons
                .into_iter()
                .find(|p| p.id == id)
                .ok_or_else(|| ApiError::not_found("家庭成员")),
        }
    }

    fn missing_fields(p: &PersonView) -> Vec<String> {
        let mut m = Vec::new();
        if p.name.trim().is_empty() {
            m.push("name".into());
        }
        if p.sex.is_empty() {
            m.push("sex".into());
        }
        if p.birth_date.is_empty() {
            m.push("birth_date".into());
        }
        if p.relation == "self" && p.phone.is_empty() {
            m.push("phone".into());
        }
        m
    }

    fn brief(p: &PersonView) -> PersonBrief {
        PersonBrief {
            id: p.id.clone(),
            relation: p.relation.clone(),
            name: p.name.clone(),
            sex: p.sex.clone(),
            birth_date: p.birth_date.clone(),
            phone_masked: mask_phone(&p.phone),
            theme: p.theme.clone(),
        }
    }

    fn account_view(&self, account: &str) -> ApiResult<AccountView> {
        Ok(self.conn.query_row(
            "SELECT id, display_name, theme FROM accounts WHERE id = ?1",
            [account],
            |r| {
                Ok(AccountView {
                    id: r.get(0)?,
                    display_name: r.get(1)?,
                    theme: r.get(2)?,
                })
            },
        )?)
    }

    pub fn roles(&self, account: &str) -> ApiResult<Vec<RoleView>> {
        let mut st = self.conn.prepare(
            "SELECT m.scope_kind, m.scope_id, m.role,
                    COALESCE(o1.id, o2.id), COALESCE(o1.name, o2.name), p.name
               FROM memberships m
               LEFT JOIN orgs o1 ON m.scope_kind = 'org' AND o1.id = m.scope_id
               LEFT JOIN projects p ON m.scope_kind = 'project' AND p.id = m.scope_id
               LEFT JOIN orgs o2 ON o2.id = p.org_id
              WHERE m.account_id = ?1
              ORDER BY m.scope_kind, m.scope_id, m.role",
        )?;
        let rows = st
            .query_map([account], |r| {
                Ok(RoleView {
                    scope_kind: r.get(0)?,
                    scope_id: r.get(1)?,
                    role: r.get(2)?,
                    org_id: r.get(3)?,
                    org_name: r.get(4)?,
                    project_name: r.get(5)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn me(&self, account: &str) -> ApiResult<MeView> {
        let persons = self.persons(account)?;
        let self_person = persons
            .iter()
            .find(|p| p.relation == "self")
            .cloned()
            .ok_or_else(|| ApiError::not_found("本人档案"))?;
        let missing = Self::missing_fields(&self_person);
        Ok(MeView {
            account: self.account_view(account)?,
            profile_complete: missing.is_empty(),
            missing_fields: missing,
            self_person,
            persons,
            roles: self.roles(account)?,
        })
    }

    fn check_person_fields(
        name: &str,
        sex: &str,
        birth_date: &str,
        phone: &str,
        phone_required: bool,
        today: Date,
    ) -> ApiResult<()> {
        let n = name.trim();
        if n.is_empty() || n.chars().count() > 40 {
            return Err(ApiError::bad("bad_name", "请填写姓名（最多 40 字）"));
        }
        if !["female", "male"].contains(&sex) {
            return Err(ApiError::bad("bad_sex", "请选择性别"));
        }
        match parse_date(birth_date) {
            Some(d) if d <= today && d.year() >= 1900 => {}
            _ => return Err(ApiError::bad("bad_birth_date", "请填写有效的出生日期")),
        }
        if (phone_required || !phone.is_empty()) && !valid_phone(phone) {
            return Err(ApiError::bad("bad_phone", "请填写 11 位手机号"));
        }
        Ok(())
    }

    pub fn update_profile(&self, account: &str, b: &ProfileBody) -> ApiResult<MeView> {
        let today = self.now().date();
        Self::check_person_fields(&b.name, &b.sex, &b.birth_date, &b.phone, true, today)?;
        let me = self.own_person(account, None)?;
        let tx = self.conn.unchecked_transaction()?;
        self.conn.execute(
            "UPDATE persons SET name = ?2, sex = ?3, birth_date = ?4, phone = ?5 WHERE id = ?1",
            params![me.id, b.name.trim(), b.sex, b.birth_date, b.phone],
        )?;
        self.conn.execute(
            "UPDATE accounts SET display_name = ?2 WHERE id = ?1",
            params![account, b.name.trim()],
        )?;
        self.audit(account, "profile.update", "person", &me.id, "")?;
        tx.commit()?;
        self.me(account)
    }

    pub fn add_person(&self, account: &str, b: &PersonBody) -> ApiResult<PersonView> {
        if !["child", "parent", "spouse", "other"].contains(&b.relation.as_str()) {
            return Err(ApiError::bad("bad_relation", "请选择家庭关系"));
        }
        Self::check_person_fields(
            &b.name,
            &b.sex,
            &b.birth_date,
            &b.phone,
            false,
            self.now().date(),
        )?;
        let count: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM persons WHERE account_id = ?1",
            [account],
            |r| r.get(0),
        )?;
        if count >= 8 {
            return Err(ApiError::conflict(
                "too_many_persons",
                "最多管理 8 位家庭成员",
            ));
        }
        let id = self.new_id("per");
        self.conn.execute(
            "INSERT INTO persons (id, account_id, relation, name, sex, birth_date, phone, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
            params![id, account, b.relation, b.name.trim(), b.sex, b.birth_date, b.phone, self.stamp()],
        )?;
        self.audit(account, "person.add", "person", &id, &b.relation)?;
        self.own_person(account, Some(&id))
    }

    pub fn set_theme(&self, account: &str, theme: &str) -> ApiResult<AccountView> {
        if !THEMES.contains(&theme) {
            return Err(ApiError::bad("bad_theme", "未知主题"));
        }
        self.conn.execute(
            "UPDATE accounts SET theme = ?2 WHERE id = ?1",
            params![account, theme],
        )?;
        self.account_view(account)
    }

    /// A family member's own theme (empty: follow the account's theme).
    pub fn set_person_theme(
        &self,
        account: &str,
        person_id: &str,
        theme: &str,
    ) -> ApiResult<PersonView> {
        if !theme.is_empty() && !THEMES.contains(&theme) {
            return Err(ApiError::bad("bad_theme", "未知主题"));
        }
        let person = self.own_person(account, Some(person_id))?;
        self.conn.execute(
            "UPDATE persons SET theme = ?2 WHERE id = ?1",
            params![person.id, theme],
        )?;
        self.own_person(account, Some(person_id))
    }

    // ---- orgs, projects, care teams ---------------------------------------

    pub fn project_view(&self, project_id: &str) -> ApiResult<ProjectView> {
        let row = self
            .conn
            .query_row(
                "SELECT p.id, p.name, p.status, p.template_code, o.id, o.kind, o.name, o.city, d.id, d.name
                   FROM projects p JOIN orgs o ON o.id = p.org_id
                   LEFT JOIN departments d ON d.id = p.department_id
                  WHERE p.id = ?1",
                [project_id],
                |r| {
                    let dept_id: Option<String> = r.get(8)?;
                    let dept_name: Option<String> = r.get(9)?;
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        OrgView { id: r.get(4)?, kind: r.get(5)?, name: r.get(6)?, city: r.get(7)? },
                        dept_id.zip(dept_name).map(|(id, name)| DepartmentView { id, name }),
                    ))
                },
            )
            .optional()?
            .ok_or_else(|| ApiError::not_found("项目"))?;
        let (id, name, status, template_code, org, department) = row;
        let tpl = catalog::template(&template_code);
        Ok(ProjectView {
            id,
            name,
            status,
            template_name: tpl
                .and_then(|t| t.names.get("zh").cloned())
                .unwrap_or_default(),
            care_line: tpl.map(|t| t.care_line.clone()).unwrap_or_default(),
            template_code,
            org,
            department,
        })
    }

    pub fn care_team(&self, project_id: &str) -> ApiResult<Vec<PractitionerView>> {
        let mut st = self.conn.prepare(
            "SELECT pr.id, pr.name, pr.title, pr.specialty, d.name, pp.role
               FROM project_practitioners pp
               JOIN practitioners pr ON pr.id = pp.practitioner_id
               LEFT JOIN departments d ON d.id = pr.department_id
              WHERE pp.project_id = ?1
              ORDER BY CASE pp.role WHEN 'doctor' THEN 0 WHEN 'hygienist' THEN 1 WHEN 'nurse' THEN 2 ELSE 3 END, pr.name",
        )?;
        let rows = st
            .query_map([project_id], |r| {
                Ok(PractitionerView {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    title: r.get(2)?,
                    specialty: r.get(3)?,
                    department: r.get(4)?,
                    role: r.get(5)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn directory(&self, org_id: &str) -> ApiResult<DirectoryView> {
        let org = self
            .conn
            .query_row(
                "SELECT id, kind, name, city FROM orgs WHERE id = ?1",
                [org_id],
                |r| {
                    Ok(OrgView {
                        id: r.get(0)?,
                        kind: r.get(1)?,
                        name: r.get(2)?,
                        city: r.get(3)?,
                    })
                },
            )
            .optional()?
            .ok_or_else(|| ApiError::not_found("机构"))?;
        let mut st = self
            .conn
            .prepare("SELECT id, name FROM departments WHERE org_id = ?1 ORDER BY short_code")?;
        let departments = st
            .query_map([org_id], |r| {
                Ok(DepartmentView {
                    id: r.get(0)?,
                    name: r.get(1)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let mut st = self.conn.prepare("SELECT id FROM projects WHERE org_id = ?1 AND status = 'active' ORDER BY created_at, id")?;
        let ids = st
            .query_map([org_id], |r| r.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        let projects = ids
            .iter()
            .map(|id| {
                Ok(ProjectEntry {
                    project: self.project_view(id)?,
                    care_team: self.care_team(id)?,
                })
            })
            .collect::<ApiResult<Vec<_>>>()?;
        Ok(DirectoryView {
            org,
            departments,
            projects,
        })
    }

    /// The strongest role an account holds over a project: org_admin > project_admin > staff.
    pub fn project_role(&self, account: &str, project_id: &str) -> ApiResult<Option<String>> {
        let role: Option<String> = self
            .conn
            .query_row(
                "SELECT m.role FROM memberships m JOIN projects p ON p.id = ?2
                  WHERE m.account_id = ?1
                    AND ((m.scope_kind = 'org' AND m.scope_id = p.org_id) OR (m.scope_kind = 'project' AND m.scope_id = p.id))
                  ORDER BY CASE m.role WHEN 'org_admin' THEN 0 WHEN 'project_admin' THEN 1 WHEN 'staff' THEN 2 ELSE 3 END LIMIT 1",
                params![account, project_id],
                |r| r.get(0),
            )
            .optional()?;
        Ok(role)
    }

    fn is_admin(role: &Option<String>) -> bool {
        matches!(role.as_deref(), Some("org_admin") | Some("project_admin"))
    }

    pub fn managed_projects(&self, account: &str) -> ApiResult<Vec<ManagedProject>> {
        let mut st = self.conn.prepare(
            "SELECT DISTINCT p.id FROM projects p JOIN memberships m ON m.account_id = ?1
               AND ((m.scope_kind = 'org' AND m.scope_id = p.org_id) OR (m.scope_kind = 'project' AND m.scope_id = p.id))
             WHERE p.status = 'active' ORDER BY p.org_id, p.created_at, p.id",
        )?;
        let ids = st
            .query_map([account], |r| r.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        ids.iter()
            .map(|id| {
                let role = self.project_role(account, id)?;
                let admin = Self::is_admin(&role);
                let can_invite = !matches!(role.as_deref(), None | Some("researcher"));
                let pending: i64 = self.conn.query_row(
                    "SELECT COUNT(*) FROM enrollment_requests WHERE project_id = ?1 AND status = 'pending'",
                    [id],
                    |r| r.get(0),
                )?;
                Ok(ManagedProject {
                    project: self.project_view(id)?,
                    my_role: role.unwrap_or_default(),
                    can_approve: admin,
                    can_invite,
                    can_invite_qr: admin,
                    pending_count: if admin { pending } else { 0 },
                    care_team: self.care_team(id)?,
                })
            })
            .collect()
    }

    fn practitioner_for_account(
        &self,
        account: &str,
        project_id: &str,
    ) -> ApiResult<Option<String>> {
        Ok(self
            .conn
            .query_row(
                "SELECT pr.id FROM practitioners pr JOIN project_practitioners pp ON pp.practitioner_id = pr.id
                  WHERE pr.account_id = ?1 AND pp.project_id = ?2",
                params![account, project_id],
                |r| r.get(0),
            )
            .optional()?)
    }

    fn on_care_team(&self, project_id: &str, practitioner_id: &str) -> ApiResult<bool> {
        let n: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM project_practitioners WHERE project_id = ?1 AND practitioner_id = ?2",
            params![project_id, practitioner_id],
            |r| r.get(0),
        )?;
        Ok(n > 0)
    }

    fn practitioner_view(
        &self,
        project_id: &str,
        practitioner_id: &str,
    ) -> ApiResult<Option<PractitionerView>> {
        Ok(self
            .care_team(project_id)?
            .into_iter()
            .find(|p| p.id == practitioner_id))
    }

    // ---- invitations ------------------------------------------------------

    pub fn create_invitation(
        &self,
        account: &str,
        project_id: &str,
        b: &InviteBody,
    ) -> ApiResult<InvitationCreated> {
        let project = self.project_view(project_id)?;
        let role = self.project_role(account, project_id)?;
        if matches!(role.as_deref(), None | Some("researcher")) {
            return Err(ApiError::forbidden("只有本项目的医护或管理员可以邀请"));
        }
        if project.status != "active" {
            return Err(ApiError::conflict("project_inactive", "项目暂停受理"));
        }
        let (max_default, ttl_default) = match b.channel.as_str() {
            "card" => (Some(1), 24 * 7),
            "qr" => {
                if !Self::is_admin(&role) {
                    return Err(ApiError::forbidden("项目二维码由机构或项目管理员生成"));
                }
                (None, 24 * 90)
            }
            _ => return Err(ApiError::bad("bad_channel", "邀请方式只能是 qr 或 card")),
        };
        let max_uses = b.max_uses.or(max_default);
        if let Some(m) = max_uses
            && !(1..=1000).contains(&m)
        {
            return Err(ApiError::bad("bad_max_uses", "使用次数须为 1–1000"));
        }
        let ttl = b.ttl_hours.unwrap_or(ttl_default);
        if !(1..=24 * 90).contains(&ttl) {
            return Err(ApiError::bad("bad_ttl", "有效期须为 1 小时到 90 天"));
        }
        let practitioner_id = match &b.practitioner_id {
            Some(p) => {
                if !self.on_care_team(project_id, p)? {
                    return Err(ApiError::bad(
                        "bad_practitioner",
                        "该医生不在本项目服务团队",
                    ));
                }
                Some(p.clone())
            }
            None => self.practitioner_for_account(account, project_id)?,
        };
        let invitee = b.invitee_name.trim();
        if invitee.chars().count() > 40 {
            return Err(ApiError::bad("bad_name", "受邀人称呼最多 40 字"));
        }
        let token = self.new_secret();
        let id = self.new_id("inv");
        let now = self.now();
        let expires = (now + Duration::hours(ttl))
            .format(&Rfc3339)
            .expect("rfc3339");
        let tx = self.conn.unchecked_transaction()?;
        self.conn.execute(
            "INSERT INTO invitations (id, token_hash, project_id, channel, created_by, practitioner_id, invitee_name, max_uses, expires_at, created_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
            params![id, sha256(&token), project_id, b.channel, account, practitioner_id, invitee, max_uses, expires, now.format(&Rfc3339).expect("rfc3339")],
        )?;
        self.audit(account, "invitation.create", "invitation", &id, &b.channel)?;
        tx.commit()?;
        let inviter = match &practitioner_id {
            Some(p) => self
                .practitioner_view(project_id, p)?
                .map(|v| format!("{}{}", v.name, v.title)),
            None => None,
        }
        .unwrap_or_else(|| project.org.name.clone());
        let title = if invitee.is_empty() {
            format!("{}邀请您加入「{}」", inviter, project.name)
        } else {
            format!("{invitee}，{inviter}邀请您加入「{}」", project.name)
        };
        let subtitle = match &project.department {
            Some(d) => format!("{} · {}", project.org.name, d.name),
            None => project.org.name.clone(),
        };
        Ok(InvitationCreated {
            id,
            channel: b.channel.clone(),
            expires_at: expires,
            max_uses,
            share: ShareCard {
                path: format!("/pages/invite/invite?t={token}"),
                scene: format!("t={token}"),
                title,
                subtitle,
            },
            token,
        })
    }

    fn invitation_by_token(&self, token: &str) -> ApiResult<InvitationRow> {
        self.conn
            .query_row(
                "SELECT id, project_id, channel, created_by, practitioner_id, invitee_name, max_uses, uses, expires_at, revoked_at
                   FROM invitations WHERE token_hash = ?1",
                [sha256(token.trim())],
                |r| {
                    Ok(InvitationRow {
                        id: r.get(0)?,
                        project_id: r.get(1)?,
                        channel: r.get(2)?,
                        created_by: r.get(3)?,
                        practitioner_id: r.get(4)?,
                        invitee_name: r.get(5)?,
                        max_uses: r.get(6)?,
                        uses: r.get(7)?,
                        expires_at: r.get(8)?,
                        revoked_at: r.get(9)?,
                    })
                },
            )
            .optional()?
            .ok_or_else(|| ApiError::not_found("邀请"))
    }

    fn invitation_problem(
        &self,
        inv: &InvitationRow,
        project: &ProjectView,
    ) -> Option<&'static str> {
        let expired = OffsetDateTime::parse(&inv.expires_at, &Rfc3339)
            .map(|t| t <= self.now())
            .unwrap_or(true);
        if inv.revoked_at.is_some() {
            Some("邀请已撤回")
        } else if expired {
            Some("邀请已过期，请联系医护重新分享")
        } else if inv.max_uses.is_some_and(|m| inv.uses >= m) {
            Some("邀请已被使用")
        } else if project.status != "active" {
            Some("项目暂停受理")
        } else {
            None
        }
    }

    fn inviter_name(&self, inv: &InvitationRow, project: &ProjectView) -> ApiResult<String> {
        if let Some(p) = &inv.practitioner_id
            && let Some(v) = self.practitioner_view(&project.id, p)?
        {
            return Ok(format!("{}{}", v.name, v.title));
        }
        let name: String = self.conn.query_row(
            "SELECT display_name FROM accounts WHERE id = ?1",
            [&inv.created_by],
            |r| r.get(0),
        )?;
        Ok(if name.is_empty() {
            project.org.name.clone()
        } else {
            name
        })
    }

    /// `scene` for a printable QR poster; only staff of the project, only while the invitation is valid.
    pub fn qr_scene(&self, account: &str, token: &str) -> ApiResult<String> {
        let inv = self.invitation_by_token(token)?;
        let project = self.project_view(&inv.project_id)?;
        if self.project_role(account, &project.id)?.is_none() {
            return Err(ApiError::forbidden(
                "只有本项目的医护或管理员可以生成二维码",
            ));
        }
        if let Some(problem) = self.invitation_problem(&inv, &project) {
            return Err(ApiError::gone("invitation_invalid", problem));
        }
        Ok(format!("t={}", token.trim()))
    }

    pub fn preview(&self, token: &str, viewer: Option<&str>) -> ApiResult<InvitationPreview> {
        let inv = self.invitation_by_token(token)?;
        let project = self.project_view(&inv.project_id)?;
        let problem = self.invitation_problem(&inv, &project);
        let tpl = catalog::template(&project.template_code)
            .ok_or_else(|| ApiError::not_found("项目模板"))?;
        let mine = match viewer {
            None => None,
            Some(account) => Some(
                self.persons(account)?
                    .iter()
                    .map(|p| {
                        Ok(MineEntry {
                            person_id: p.id.clone(),
                            person_name: p.name.clone(),
                            request: self.latest_request(&project.id, &p.id)?,
                            record: self.record_for(&project.id, &p.id)?,
                        })
                    })
                    .collect::<ApiResult<Vec<_>>>()?,
            ),
        };
        Ok(InvitationPreview {
            channel: inv.channel.clone(),
            valid: problem.is_none(),
            reason: problem.map(str::to_string),
            inviter_name: self.inviter_name(&inv, &project)?,
            practitioner: match &inv.practitioner_id {
                Some(p) => self.practitioner_view(&project.id, p)?,
                None => None,
            },
            invitee_name: inv.invitee_name.clone(),
            profile_fields: catalog::templates().profile_fields.clone(),
            intake: tpl.intake.clone(),
            notice: tpl.notice.get("zh").cloned().unwrap_or_default(),
            project,
            mine,
        })
    }

    pub fn revoke_invitation(&self, account: &str, invitation_id: &str) -> ApiResult<()> {
        let (project_id, created_by): (String, String) = self
            .conn
            .query_row(
                "SELECT project_id, created_by FROM invitations WHERE id = ?1",
                [invitation_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .ok_or_else(|| ApiError::not_found("邀请"))?;
        if created_by != account && !Self::is_admin(&self.project_role(account, &project_id)?) {
            return Err(ApiError::forbidden("只能撤回自己发出的邀请"));
        }
        self.conn.execute(
            "UPDATE invitations SET revoked_at = ?2 WHERE id = ?1 AND revoked_at IS NULL",
            params![invitation_id, self.stamp()],
        )?;
        self.audit(
            account,
            "invitation.revoke",
            "invitation",
            invitation_id,
            "",
        )
    }

    // ---- enrollment requests and records (建档) ----------------------------

    fn validate_intake(
        fields: &[FieldDef],
        given: &Map<String, Value>,
    ) -> ApiResult<Map<String, Value>> {
        let mut out = Map::new();
        for key in given.keys() {
            if !fields.iter().any(|f| &f.key == key) {
                return Err(ApiError::bad("bad_intake", format!("未知字段：{key}")));
            }
        }
        for f in fields {
            let label = f.label.get("zh").cloned().unwrap_or_else(|| f.key.clone());
            let v = given
                .get(&f.key)
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if v.is_empty() {
                if f.required {
                    return Err(ApiError::bad("intake_required", format!("请填写{label}")));
                }
                continue;
            }
            let ok = match f.kind.as_str() {
                "select" => f.options.iter().any(|o| o.value == v),
                "date" => parse_date(v).is_some(),
                "phone" => valid_phone(v),
                // A required yes/no (such as consent) must be yes.
                "bool" => v == "true" || (!f.required && v == "false"),
                _ => v.chars().count() <= 200,
            };
            if !ok {
                return Err(ApiError::bad("bad_intake", format!("{label}填写有误")));
            }
            out.insert(f.key.clone(), Value::String(v.to_string()));
        }
        Ok(out)
    }

    pub fn accept(&self, account: &str, token: &str, b: &AcceptBody) -> ApiResult<RequestView> {
        let inv = self.invitation_by_token(token)?;
        let project = self.project_view(&inv.project_id)?;
        if let Some(problem) = self.invitation_problem(&inv, &project) {
            return Err(ApiError::gone("invitation_invalid", problem));
        }
        let person = self.own_person(account, b.person_id.as_deref())?;
        let missing = Self::missing_fields(&person);
        if !missing.is_empty() {
            return Err(ApiError::bad(
                "profile_incomplete",
                format!("请先完善个人资料：{}", missing.join(", ")),
            ));
        }
        if self.record_for(&project.id, &person.id)?.is_some() {
            return Err(ApiError::conflict("already_enrolled", "已在本项目建档"));
        }
        if let Some(r) = self.latest_request(&project.id, &person.id)?
            && r.status == "pending"
        {
            return Ok(r);
        }
        let tpl = catalog::template(&project.template_code)
            .ok_or_else(|| ApiError::not_found("项目模板"))?;
        let intake = Self::validate_intake(&tpl.intake, &b.intake)?;
        let id = self.new_id("req");
        let tx = self.conn.unchecked_transaction()?;
        self.conn.execute(
            "INSERT INTO enrollment_requests (id, project_id, invitation_id, account_id, person_id, intake, status, created_at)
             VALUES (?1,?2,?3,?4,?5,?6,'pending',?7)",
            params![id, project.id, inv.id, account, person.id, Value::Object(intake).to_string(), self.stamp()],
        )?;
        self.conn.execute(
            "UPDATE invitations SET uses = uses + 1 WHERE id = ?1",
            [&inv.id],
        )?;
        self.audit(
            account,
            "request.create",
            "enrollment_request",
            &id,
            &inv.channel,
        )?;
        tx.commit()?;
        self.request_view(&id)
    }

    pub fn request_view(&self, id: &str) -> ApiResult<RequestView> {
        let row = self
            .conn
            .query_row(
                "SELECT r.id, r.status, r.project_id, r.person_id, r.intake, r.note, r.created_at, r.decided_at, r.invitation_id
                   FROM enrollment_requests r WHERE r.id = ?1",
                [id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                        r.get::<_, Option<String>>(7)?,
                        r.get::<_, String>(8)?,
                    ))
                },
            )
            .optional()?
            .ok_or_else(|| ApiError::not_found("建档申请"))?;
        let (
            id,
            status,
            project_id,
            person_id,
            intake,
            note,
            created_at,
            decided_at,
            invitation_id,
        ) = row;
        let project = self.project_view(&project_id)?;
        let person = self.conn.query_row(
            &format!("SELECT {} FROM persons WHERE id = ?1", Self::PERSON_COLS),
            [&person_id],
            Self::person_row,
        )?;
        let inv = self.conn.query_row(
            "SELECT id, project_id, channel, created_by, practitioner_id, invitee_name, max_uses, uses, expires_at, revoked_at FROM invitations WHERE id = ?1",
            [&invitation_id],
            |r| {
                Ok(InvitationRow {
                    id: r.get(0)?,
                    project_id: r.get(1)?,
                    channel: r.get(2)?,
                    created_by: r.get(3)?,
                    practitioner_id: r.get(4)?,
                    invitee_name: r.get(5)?,
                    max_uses: r.get(6)?,
                    uses: r.get(7)?,
                    expires_at: r.get(8)?,
                    revoked_at: r.get(9)?,
                })
            },
        )?;
        let record = if status == "approved" {
            self.record_for(&project_id, &person_id)?
        } else {
            None
        };
        Ok(RequestView {
            id,
            status,
            inviter_name: self.inviter_name(&inv, &project)?,
            channel: inv.channel,
            person: Self::brief(&person),
            intake: serde_json::from_str(&intake)?,
            project,
            note,
            created_at,
            decided_at,
            record,
        })
    }

    fn latest_request(&self, project_id: &str, person_id: &str) -> ApiResult<Option<RequestView>> {
        let id: Option<String> = self
            .conn
            .query_row(
                "SELECT id FROM enrollment_requests WHERE project_id = ?1 AND person_id = ?2 ORDER BY created_at DESC, id DESC LIMIT 1",
                params![project_id, person_id],
                |r| r.get(0),
            )
            .optional()?;
        id.map(|id| self.request_view(&id)).transpose()
    }

    fn record_row(r: &Row) -> rusqlite::Result<RecordView> {
        Ok(RecordView {
            id: r.get(0)?,
            record_no: r.get(1)?,
            status: r.get(2)?,
            project_id: r.get(3)?,
            person_id: r.get(4)?,
            primary_practitioner_id: r.get(5)?,
            created_at: r.get(6)?,
        })
    }

    const RECORD_COLS: &'static str =
        "id, record_no, status, project_id, person_id, primary_practitioner_id, created_at";

    fn record_for(&self, project_id: &str, person_id: &str) -> ApiResult<Option<RecordView>> {
        Ok(self
            .conn
            .query_row(
                &format!(
                    "SELECT {} FROM patient_records WHERE project_id = ?1 AND person_id = ?2",
                    Self::RECORD_COLS
                ),
                params![project_id, person_id],
                Self::record_row,
            )
            .optional()?)
    }

    pub fn my_requests(&self, account: &str) -> ApiResult<Vec<RequestView>> {
        let mut st = self.conn.prepare("SELECT id FROM enrollment_requests WHERE account_id = ?1 ORDER BY created_at DESC, id DESC")?;
        let ids = st
            .query_map([account], |r| r.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        ids.iter().map(|id| self.request_view(id)).collect()
    }

    pub fn admin_requests(&self, account: &str, status: &str) -> ApiResult<Vec<RequestView>> {
        if !["pending", "approved", "rejected", "withdrawn"].contains(&status) {
            return Err(ApiError::bad("bad_status", "未知状态"));
        }
        let mut st = self.conn.prepare(
            "SELECT DISTINCT r.id, r.created_at FROM enrollment_requests r
               JOIN projects p ON p.id = r.project_id
               JOIN memberships m ON m.account_id = ?1 AND m.role IN ('org_admin','project_admin')
                AND ((m.scope_kind = 'org' AND m.scope_id = p.org_id) OR (m.scope_kind = 'project' AND m.scope_id = p.id))
              WHERE r.status = ?2 ORDER BY r.created_at, r.id",
        )?;
        let ids = st
            .query_map(params![account, status], |r| r.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        ids.iter().map(|id| self.request_view(id)).collect()
    }

    fn pending_request(&self, id: &str) -> ApiResult<(String, String, String, String)> {
        let (project_id, person_id, status, account): (String, String, String, String) = self
            .conn
            .query_row(
                "SELECT project_id, person_id, status, account_id FROM enrollment_requests WHERE id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?
            .ok_or_else(|| ApiError::not_found("建档申请"))?;
        if status != "pending" {
            return Err(ApiError::conflict("not_pending", "该申请已处理"));
        }
        Ok((project_id, person_id, status, account))
    }

    /// Approve a request: creates the patient record (建档) with a readable record number.
    pub fn approve(
        &self,
        account: &str,
        request_id: &str,
        b: &ApproveBody,
    ) -> ApiResult<RequestView> {
        let (project_id, person_id, _, _) = self.pending_request(request_id)?;
        if !Self::is_admin(&self.project_role(account, &project_id)?) {
            return Err(ApiError::forbidden("只有机构或项目管理员可以确认建档"));
        }
        let invited_by: Option<String> = self.conn.query_row(
            "SELECT i.practitioner_id FROM enrollment_requests r JOIN invitations i ON i.id = r.invitation_id WHERE r.id = ?1",
            [request_id],
            |r| r.get(0),
        )?;
        let practitioner = match &b.practitioner_id {
            Some(p) if !self.on_care_team(&project_id, p)? => {
                return Err(ApiError::bad(
                    "bad_practitioner",
                    "该医生不在本项目服务团队",
                ));
            }
            Some(p) => Some(p.clone()),
            None => invited_by,
        };
        let now = self.now();
        let stamp = now.format(&Rfc3339).expect("rfc3339");
        let (org_code, dept_code): (String, Option<String>) = self.conn.query_row(
            "SELECT o.short_code, d.short_code FROM projects p JOIN orgs o ON o.id = p.org_id
               LEFT JOIN departments d ON d.id = p.department_id WHERE p.id = ?1",
            [&project_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let tx = self.conn.unchecked_transaction()?;
        let year = now.year();
        let seq: i64 = self.conn.query_row(
            "SELECT COUNT(*) + 1 FROM patient_records WHERE project_id = ?1 AND substr(created_at, 1, 4) = ?2",
            params![project_id, year.to_string()],
            |r| r.get(0),
        )?;
        let record_no = format!(
            "{}-{}-{}-{:04}",
            org_code,
            dept_code.unwrap_or_else(|| "GEN".into()),
            year,
            seq
        );
        let intake: String = self.conn.query_row(
            "SELECT intake FROM enrollment_requests WHERE id = ?1",
            [request_id],
            |r| r.get(0),
        )?;
        let record_id = self.new_id("rec");
        self.conn.execute(
            "INSERT INTO patient_records (id, project_id, person_id, record_no, primary_practitioner_id, request_id, intake, created_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
            params![record_id, project_id, person_id, record_no, practitioner, request_id, intake, stamp],
        )?;
        self.conn.execute(
            "UPDATE enrollment_requests SET status = 'approved', decided_by = ?2, decided_at = ?3 WHERE id = ?1",
            params![request_id, account, stamp],
        )?;
        self.audit(
            account,
            "record.create",
            "patient_record",
            &record_id,
            &record_no,
        )?;
        let (template, consent_at): (String, String) = self.conn.query_row(
            "SELECT p.template_code, r.created_at FROM enrollment_requests r JOIN projects p ON p.id = r.project_id WHERE r.id = ?1",
            [request_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        if template == crate::epro::TEMPLATE {
            self.epro_enroll(account, &project_id, &record_id, &consent_at)?;
        }
        tx.commit()?;
        self.request_view(request_id)
    }

    pub fn reject(&self, account: &str, request_id: &str, reason: &str) -> ApiResult<RequestView> {
        let (project_id, _, _, _) = self.pending_request(request_id)?;
        if !Self::is_admin(&self.project_role(account, &project_id)?) {
            return Err(ApiError::forbidden("只有机构或项目管理员可以处理建档申请"));
        }
        let reason = reason.trim();
        if reason.is_empty() || reason.chars().count() > 200 {
            return Err(ApiError::bad(
                "bad_reason",
                "请填写不通过原因（最多 200 字）",
            ));
        }
        self.conn.execute(
            "UPDATE enrollment_requests SET status = 'rejected', note = ?2, decided_by = ?3, decided_at = ?4 WHERE id = ?1",
            params![request_id, reason, account, self.stamp()],
        )?;
        self.audit(
            account,
            "request.reject",
            "enrollment_request",
            request_id,
            "",
        )?;
        self.request_view(request_id)
    }

    pub fn withdraw(&self, account: &str, request_id: &str) -> ApiResult<RequestView> {
        let (_, _, _, owner) = self.pending_request(request_id)?;
        if owner != account {
            return Err(ApiError::not_found("建档申请"));
        }
        self.conn.execute(
            "UPDATE enrollment_requests SET status = 'withdrawn', decided_by = ?2, decided_at = ?3 WHERE id = ?1",
            params![request_id, account, self.stamp()],
        )?;
        self.audit(
            account,
            "request.withdraw",
            "enrollment_request",
            request_id,
            "",
        )?;
        self.request_view(request_id)
    }

    // ---- self-focused home ------------------------------------------------

    pub fn add_observation(
        &self,
        account: &str,
        person_id: &str,
        b: &ObservationBody,
    ) -> ApiResult<Reading> {
        let person = self.own_person(account, Some(person_id))?;
        let v =
            catalog::vital(&b.code).ok_or_else(|| ApiError::bad("unknown_vital", "未知指标"))?;
        if !b.value.is_finite() || b.value < v.min || b.value > v.max {
            return Err(ApiError::bad(
                "vital_out_of_bounds",
                format!("{}须在 {}–{} {} 之间", v.name, v.min, v.max, v.unit),
            ));
        }
        let f = 10f64.powi(v.decimals as i32);
        let value = (b.value * f).round() / f;
        let at = self.stamp();
        self.conn.execute(
            "INSERT INTO observations (id, person_id, code, value, at, recorded_by) VALUES (?1,?2,?3,?4,?5,?6)",
            params![self.new_id("obs"), person.id, v.code, value, at, account],
        )?;
        Ok(Self::reading(v, value, at))
    }

    fn reading(v: &catalog::Vital, value: f64, at: String) -> Reading {
        let status = match (v.low, v.high) {
            (None, None) => "unrated",
            (Some(lo), _) if value < lo => "low",
            (_, Some(hi)) if value > hi => "high",
            _ => "in_range",
        };
        Reading {
            code: v.code.clone(),
            name: v.name.clone(),
            unit: v.unit.clone(),
            value,
            at,
            status: status.into(),
        }
    }

    pub fn health_status(&self, person_id: &str) -> ApiResult<HealthStatus> {
        let mut readings = Vec::new();
        for v in catalog::vitals() {
            let last: Option<(f64, String)> = self
                .conn
                .query_row(
                    "SELECT value, at FROM observations WHERE person_id = ?1 AND code = ?2 ORDER BY at DESC, id DESC LIMIT 1",
                    params![person_id, v.code],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            if let Some((value, at)) = last {
                readings.push(Self::reading(v, value, at));
            }
        }
        let flagged: Vec<String> = readings
            .iter()
            .filter(|r| r.status == "low" || r.status == "high")
            .map(|r| {
                format!(
                    "{}{}",
                    r.name,
                    if r.status == "high" {
                        "偏高"
                    } else {
                        "偏低"
                    }
                )
            })
            .collect();
        let (level, headline) = if readings.is_empty() {
            (
                "unknown",
                "还没有健康记录，先记一次血压或体重吧".to_string(),
            )
        } else if flagged.is_empty() {
            ("good", "已记录的指标都在目标范围内".to_string())
        } else {
            (
                "watch",
                format!("{} 项需要关注：{}", flagged.len(), flagged.join("、")),
            )
        };
        Ok(HealthStatus {
            level: level.into(),
            headline,
            readings,
        })
    }

    pub fn home(&self, account: &str, person_id: Option<&str>) -> ApiResult<HomeView> {
        let person = self.own_person(account, person_id)?;
        let persons = self.persons(account)?;
        let mut st = self.conn.prepare(&format!(
            "SELECT {} FROM patient_records WHERE person_id = ?1 AND status = 'active' ORDER BY created_at, id",
            Self::RECORD_COLS
        ))?;
        let records = st
            .query_map([&person.id], Self::record_row)?
            .collect::<Result<Vec<_>, _>>()?;
        let care = records
            .into_iter()
            .map(|record| {
                let mut care_team = self.care_team(&record.project_id)?;
                if let Some(primary) = &record.primary_practitioner_id {
                    care_team.sort_by_key(|p| &p.id != primary);
                }
                let project = self.project_view(&record.project_id)?;
                let action = if project.template_code == crate::epro::TEMPLATE {
                    self.epro_action(&record.id)?
                } else {
                    None
                };
                Ok(CareEntry {
                    next_appointment: self.next_appointment(&record.id)?,
                    action,
                    project,
                    care_team,
                    record,
                })
            })
            .collect::<ApiResult<Vec<_>>>()?;
        let mut st = self.conn.prepare(
            "SELECT id FROM enrollment_requests WHERE person_id = ?1 AND status = 'pending' ORDER BY created_at, id",
        )?;
        let pending_ids = st
            .query_map([&person.id], |r| r.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        let pending = pending_ids
            .iter()
            .map(|id| self.request_view(id))
            .collect::<ApiResult<Vec<_>>>()?;
        let is_staff: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM memberships WHERE account_id = ?1",
            [account],
            |r| r.get(0),
        )?;
        Ok(HomeView {
            profile_complete: Self::missing_fields(&person).is_empty(),
            status: self.health_status(&person.id)?,
            theme: if person.theme.is_empty() {
                self.account_view(account)?.theme
            } else {
                person.theme.clone()
            },
            persons: persons.iter().map(Self::brief).collect(),
            person,
            care,
            pending,
            is_staff: is_staff > 0,
        })
    }

    // ---- administration (CLI and seed) ------------------------------------

    pub fn grant(
        &self,
        actor: &str,
        account: &str,
        scope_kind: &str,
        scope_id: &str,
        role: &str,
    ) -> ApiResult<()> {
        self.conn.execute(
            "INSERT OR IGNORE INTO memberships (account_id, scope_kind, scope_id, role, created_at) VALUES (?1,?2,?3,?4,?5)",
            params![account, scope_kind, scope_id, role, self.stamp()],
        )?;
        self.audit(
            actor,
            "membership.grant",
            scope_kind,
            scope_id,
            &format!("{account}:{role}"),
        )
    }
}

struct InvitationRow {
    id: String,
    project_id: String,
    channel: String,
    created_by: String,
    practitioner_id: Option<String>,
    invitee_name: String,
    max_uses: Option<i64>,
    uses: i64,
    expires_at: String,
    revoked_at: Option<String>,
}
