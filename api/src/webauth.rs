//! Web portal sign-in.
//!
//! **Scan to sign in (everyone).** The browser asks for a ticket and shows its QR code
//! (`careconnect:login:<id>`). The person scans it with the mini-program, where they are
//! already signed in, and confirms. The browser, which alone holds the ticket's secret,
//! polls and receives a 12-hour web session for that account. A ticket lives two minutes
//! and gives at most one session.
//!
//! **Password (staff only).** An operator sets a username and password for an account
//! that holds a membership, with `careconnect-api set-password` (the password is read
//! from stdin and stored as a PBKDF2 hash). Five wrong passwords lock the username for
//! 15 minutes.

use crate::core::{Core, sha256};
use crate::error::{ApiError, ApiResult};
use crate::model::Session;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use time::format_description::well_known::Rfc3339;
use time::{Duration, OffsetDateTime};

pub const TICKET_SECONDS: i64 = 120;
pub const WEB_SESSION_HOURS: i64 = 12;
pub const QR_PREFIX: &str = "careconnect:login:";
const LIVE_TICKET_CAP: i64 = 2_000;
const PASSWORD_ITERATIONS: u32 = 210_000;
const PASSWORD_MAX_FAILURES: i64 = 5;
const PASSWORD_LOCK_MINUTES: i64 = 15;

#[derive(Debug, Serialize)]
pub struct NewTicket {
    pub id: String,
    /// Kept by the browser that asked; required to collect the session.
    pub secret: String,
    /// What the QR code encodes.
    pub qr: String,
    pub expires_at: String,
    pub poll_ms: u32,
}

#[derive(Debug, Serialize)]
pub struct TicketPoll {
    /// waiting, scanned, approved, denied, expired or used
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session: Option<Session>,
}

#[derive(Debug, Serialize)]
pub struct TicketView {
    pub id: String,
    pub status: String,
    /// e.g. "Windows · Chrome"
    pub device: String,
    pub created_at: String,
    pub expires_at: String,
}

#[derive(Debug, Deserialize)]
pub struct PollBody {
    pub secret: String,
}

#[derive(Debug, Deserialize)]
pub struct PasswordLogin {
    pub username: String,
    pub password: String,
}

#[derive(Debug, Deserialize)]
pub struct PasswordChange {
    pub current: String,
    pub new: String,
}

fn stamp(t: OffsetDateTime) -> String {
    t.format(&Rfc3339).expect("rfc3339")
}

fn parse(t: &str) -> Option<OffsetDateTime> {
    OffsetDateTime::parse(t, &Rfc3339).ok()
}

fn hash_password(salt: &str, password: &str) -> String {
    let mut out = [0u8; 32];
    pbkdf2::pbkdf2_hmac::<Sha256>(
        password.as_bytes(),
        salt.as_bytes(),
        PASSWORD_ITERATIONS,
        &mut out,
    );
    hex::encode(out)
}

/// Constant-time comparison of two hex digests.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len()
        && a.bytes()
            .zip(b.bytes())
            .fold(0u8, |acc, (x, y)| acc | (x ^ y))
            == 0
}

fn valid_username(u: &str) -> bool {
    (3..=32).contains(&u.len())
        && u.bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b"_.-".contains(&c))
}

fn check_new_password(p: &str) -> ApiResult<()> {
    if p.chars().count() < 10 || p.len() > 128 {
        return Err(ApiError::bad("weak_password", "密码须为 10 到 128 个字符"));
    }
    Ok(())
}

/// A short, plain label for a browser: "Windows · Chrome". Never the full user agent.
pub fn device_label(ua: &str) -> String {
    let os = [
        ("Windows", "Windows"),
        ("Mac OS X", "Mac"),
        ("Android", "Android"),
        ("iPhone", "iPhone"),
        ("iPad", "iPad"),
        ("Linux", "Linux"),
    ]
    .iter()
    .find(|(k, _)| ua.contains(k))
    .map_or("未知系统", |(_, v)| v);
    let browser = [
        ("MicroMessenger", "微信"),
        ("Edg/", "Edge"),
        ("Firefox/", "Firefox"),
        ("Chrome/", "Chrome"),
        ("Safari/", "Safari"),
    ]
    .iter()
    .find(|(k, _)| ua.contains(k))
    .map_or("浏览器", |(_, v)| v);
    format!("{os} · {browser}")
}

pub struct PasswordRecord {
    username: String,
    account: String,
    salt: String,
    hash: String,
    failures: i64,
}

/// Step 2 of a password sign-in, outside the database lock: the slow hash. An unknown
/// username costs the same work, so timing does not reveal which usernames exist.
pub fn verify_password(rec: Option<&PasswordRecord>, password: &str) -> bool {
    match rec {
        Some(r) if password.len() <= 128 => same(&hash_password(&r.salt, password), &r.hash),
        _ => {
            let _ = hash_password("0000000000", password);
            false
        }
    }
}

fn ticket_id_ok(id: &str) -> bool {
    id.len() == 20 && id.bytes().all(|c| c.is_ascii_hexdigit())
}

impl Core {
    // ---- scan to sign in ----------------------------------------------------

    /// `user_agent` is shown on the phone before the person confirms, so a QR code
    /// someone else put in front of them (to sign *their* browser in) is easier to spot.
    pub fn create_ticket(&self, user_agent: &str) -> ApiResult<NewTicket> {
        let now = self.now();
        self.conn.execute(
            "DELETE FROM login_tickets WHERE expires_at < ?1",
            [stamp(now - Duration::hours(1))],
        )?;
        let live: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM login_tickets WHERE expires_at > ?1",
            [stamp(now)],
            |r| r.get(0),
        )?;
        if live >= LIVE_TICKET_CAP {
            return Err(ApiError::new(503, "busy", "登录人数较多，请稍后重试"));
        }
        let id = self.new_secret();
        let secret = self.new_secret() + &self.new_secret();
        let expires = stamp(now + Duration::seconds(TICKET_SECONDS));
        self.conn.execute(
            "INSERT INTO login_tickets (id, secret_hash, device, created_at, expires_at, status) VALUES (?1,?2,?3,?4,?5,'waiting')",
            params![id, sha256(&secret), device_label(user_agent), stamp(now), expires],
        )?;
        Ok(NewTicket {
            qr: format!("{QR_PREFIX}{id}"),
            id,
            secret,
            expires_at: expires,
            poll_ms: 1500,
        })
    }

    /// (secret hash, status, scanning account, expired)
    fn ticket(&self, id: &str) -> ApiResult<(String, String, Option<String>, bool)> {
        if !ticket_id_ok(id) {
            return Err(ApiError::not_found("登录码"));
        }
        let row: Option<(String, String, String, Option<String>)> = self
            .conn
            .query_row(
                "SELECT secret_hash, status, expires_at, account_id FROM login_tickets WHERE id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        let (secret_hash, status, expires, account) =
            row.ok_or_else(|| ApiError::not_found("登录码"))?;
        let expired = parse(&expires).is_none_or(|e| e <= self.now());
        Ok((secret_hash, status, account, expired))
    }

    /// The browser's poll. Approval is turned into a session exactly once.
    pub fn poll_ticket(&self, id: &str, secret: &str) -> ApiResult<TicketPoll> {
        let (secret_hash, status, account, expired) = self.ticket(id)?;
        if !same(&secret_hash, &sha256(secret)) {
            return Err(ApiError::not_found("登录码"));
        }
        let done = |s: &str| {
            Ok(TicketPoll {
                status: s.into(),
                session: None,
            })
        };
        match status.as_str() {
            "used" | "denied" => done(&status),
            _ if expired => done("expired"),
            "approved" => {
                let account = account.ok_or_else(|| ApiError::not_found("登录码"))?;
                let tx = self.conn.unchecked_transaction()?;
                let changed = self.conn.execute(
                    "UPDATE login_tickets SET status = 'used' WHERE id = ?1 AND status = 'approved'",
                    [id],
                )?;
                if changed != 1 {
                    return done("used");
                }
                let session = self.issue_session(&account, Duration::hours(WEB_SESSION_HOURS))?;
                self.audit(&account, "web.login", "ticket", id, "scan")?;
                tx.commit()?;
                Ok(TicketPoll {
                    status: "approved".into(),
                    session: Some(session),
                })
            }
            _ => done(&status),
        }
    }

    /// The mini-program opened the scanned code: mark it scanned so the browser can say so.
    pub fn scan_ticket(&self, account: &str, id: &str) -> ApiResult<TicketView> {
        let (_, status, owner, expired) = self.ticket(id)?;
        if expired {
            return Err(ApiError::new(
                410,
                "ticket_expired",
                "登录码已过期，请在网页上刷新",
            ));
        }
        match (status.as_str(), owner.as_deref()) {
            ("waiting", _) => {
                self.conn.execute(
                    "UPDATE login_tickets SET status = 'scanned', account_id = ?2 WHERE id = ?1 AND status = 'waiting'",
                    params![id, account],
                )?;
            }
            ("scanned", Some(o)) if o == account => {}
            _ => {
                return Err(ApiError::conflict("ticket_used", "这个登录码已被使用"));
            }
        }
        self.ticket_view(id, "scanned")
    }

    /// Confirm (or refuse) signing in on the web. Only the account that scanned may decide.
    pub fn decide_ticket(&self, account: &str, id: &str, approve: bool) -> ApiResult<TicketView> {
        self.scan_ticket(account, id)?;
        let status = if approve { "approved" } else { "denied" };
        let tx = self.conn.unchecked_transaction()?;
        let changed = self.conn.execute(
            "UPDATE login_tickets SET status = ?3, decided_at = ?4 WHERE id = ?1 AND account_id = ?2 AND status = 'scanned'",
            params![id, account, status, self.stamp()],
        )?;
        if changed != 1 {
            return Err(ApiError::conflict("ticket_used", "这个登录码已被使用"));
        }
        self.audit(account, &format!("web.ticket.{status}"), "ticket", id, "")?;
        tx.commit()?;
        self.ticket_view(id, status)
    }

    fn ticket_view(&self, id: &str, status: &str) -> ApiResult<TicketView> {
        Ok(self.conn.query_row(
            "SELECT device, created_at, expires_at FROM login_tickets WHERE id = ?1",
            [id],
            |r| {
                Ok(TicketView {
                    id: id.into(),
                    status: status.into(),
                    device: r.get(0)?,
                    created_at: r.get(1)?,
                    expires_at: r.get(2)?,
                })
            },
        )?)
    }

    // ---- staff passwords ----------------------------------------------------

    /// Operator command: give a staff account a username and password.
    pub fn set_password(
        &self,
        actor: &str,
        account: &str,
        username: &str,
        password: &str,
    ) -> ApiResult<()> {
        if !valid_username(username) {
            return Err(ApiError::bad(
                "bad_username",
                "用户名为 3–32 位小写字母、数字或 _ . -",
            ));
        }
        check_new_password(password)?;
        let staff: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM memberships WHERE account_id = ?1",
            [account],
            |r| r.get(0),
        )?;
        if staff == 0 {
            return Err(ApiError::forbidden("只有机构人员可以设置网页密码"));
        }
        let taken: Option<String> = self
            .conn
            .query_row(
                "SELECT account_id FROM staff_passwords WHERE username = ?1",
                [username],
                |r| r.get(0),
            )
            .optional()?;
        if taken.is_some_and(|a| a != account) {
            return Err(ApiError::conflict("username_taken", "用户名已被使用"));
        }
        let salt = self.new_secret();
        let tx = self.conn.unchecked_transaction()?;
        self.conn.execute(
            "DELETE FROM staff_passwords WHERE account_id = ?1",
            [account],
        )?;
        self.conn.execute(
            "INSERT INTO staff_passwords (username, account_id, salt, hash, failures, locked_until, updated_at) VALUES (?1,?2,?3,?4,0,NULL,?5)",
            params![username, account, salt, hash_password(&salt, password), self.stamp()],
        )?;
        self.audit(actor, "password.set", "account", account, username)?;
        tx.commit()?;
        Ok(())
    }

    /// Step 1 of a password sign-in, under the database lock: find the username and
    /// refuse a locked one. `None` means no such username.
    pub fn password_record(&self, username: &str) -> ApiResult<Option<PasswordRecord>> {
        let username = username.trim().to_lowercase();
        if !valid_username(&username) {
            return Ok(None);
        }
        let row: Option<(String, String, String, i64, Option<String>)> = self
            .conn
            .query_row(
                "SELECT account_id, salt, hash, failures, locked_until FROM staff_passwords WHERE username = ?1",
                [&username],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()?;
        let Some((account, salt, hash, failures, locked)) = row else {
            return Ok(None);
        };
        if locked
            .as_deref()
            .and_then(parse)
            .is_some_and(|u| u > self.now())
        {
            return Err(ApiError::new(
                423,
                "password_locked",
                "密码错误次数过多，请 15 分钟后再试",
            ));
        }
        Ok(Some(PasswordRecord {
            username,
            account,
            salt,
            hash,
            failures,
        }))
    }

    /// Step 3, under the lock again: count a failure or open the web session.
    pub fn finish_password_login(
        &self,
        rec: Option<PasswordRecord>,
        matched: bool,
    ) -> ApiResult<Session> {
        let wrong = || ApiError::new(401, "bad_credentials", "用户名或密码不正确");
        let Some(rec) = rec else {
            return Err(wrong());
        };
        if matched {
            let tx = self.conn.unchecked_transaction()?;
            self.conn.execute(
                "UPDATE staff_passwords SET failures = 0, locked_until = NULL WHERE username = ?1",
                [&rec.username],
            )?;
            let session = self.issue_session(&rec.account, Duration::hours(WEB_SESSION_HOURS))?;
            self.audit(
                &rec.account,
                "web.login",
                "account",
                &rec.account,
                "password",
            )?;
            tx.commit()?;
            return Ok(session);
        }
        let failures = rec.failures + 1;
        let lock = (failures >= PASSWORD_MAX_FAILURES)
            .then(|| stamp(self.now() + Duration::minutes(PASSWORD_LOCK_MINUTES)));
        self.conn.execute(
            "UPDATE staff_passwords SET failures = failures + 1, locked_until = ?2 WHERE username = ?1",
            params![rec.username, lock],
        )?;
        if lock.is_some() {
            self.conn.execute(
                "UPDATE staff_passwords SET failures = 0 WHERE username = ?1",
                [&rec.username],
            )?;
        }
        self.audit(&rec.account, "password.wrong", "account", &rec.account, "")?;
        Err(wrong())
    }

    /// All three steps in one call (tests, CLI and password change).
    pub fn login_password(&self, b: &PasswordLogin) -> ApiResult<Session> {
        let rec = self.password_record(&b.username)?;
        let matched = verify_password(rec.as_ref(), &b.password);
        self.finish_password_login(rec, matched)
    }

    /// A signed-in staff member changes their own password.
    pub fn change_password(&self, account: &str, b: &PasswordChange) -> ApiResult<()> {
        let username: Option<String> = self
            .conn
            .query_row(
                "SELECT username FROM staff_passwords WHERE account_id = ?1",
                [account],
                |r| r.get(0),
            )
            .optional()?;
        let username =
            username.ok_or_else(|| ApiError::forbidden("这个账号没有网页密码，请联系管理员"))?;
        self.login_password(&PasswordLogin {
            username: username.clone(),
            password: b.current.clone(),
        })
        .map_err(|e| {
            if e.code == "bad_credentials" {
                ApiError::new(403, "wrong_password", "当前密码不正确")
            } else {
                e
            }
        })
        .and_then(|s| self.logout(&s.token))?;
        self.set_password(account, account, &username, &b.new)
    }

    pub fn password_username(&self, account: &str) -> ApiResult<Option<String>> {
        Ok(self
            .conn
            .query_row(
                "SELECT username FROM staff_passwords WHERE account_id = ?1",
                [account],
                |r| r.get(0),
            )
            .optional()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn usernames_and_passwords() {
        assert!(valid_username("admin_gm"));
        assert!(!valid_username("Admin"));
        assert!(!valid_username("ab"));
        assert!(check_new_password("short").is_err());
        assert!(check_new_password("long enough pass").is_ok());
        assert!(same("abcd", "abcd") && !same("abcd", "abce") && !same("ab", "abc"));
        assert!(ticket_id_ok("0123456789abcdef0123") && !ticket_id_ok("../x"));
        assert_eq!(
            device_label(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 Edg/131.0"
            ),
            "Windows · Edge"
        );
        assert_eq!(device_label(""), "未知系统 · 浏览器");
    }

    #[test]
    fn tickets_expire_after_two_minutes() {
        let core = Core::deterministic(
            crate::db::open_memory().unwrap(),
            time::macros::datetime!(2026-12-01 09:00 UTC),
        );
        let me = core.login("dev:p", "").unwrap().me.account.id;
        let t = core.create_ticket("").unwrap();
        core.advance_clock(Duration::seconds(TICKET_SECONDS + 1));
        assert_eq!(
            core.poll_ticket(&t.id, &t.secret).unwrap().status,
            "expired"
        );
        assert_eq!(
            core.scan_ticket(&me, &t.id).unwrap_err().code,
            "ticket_expired"
        );
        // An approved ticket that is collected late still gives nothing.
        let t = core.create_ticket("").unwrap();
        core.decide_ticket(&me, &t.id, true).unwrap();
        core.advance_clock(Duration::seconds(TICKET_SECONDS + 1));
        let p = core.poll_ticket(&t.id, &t.secret).unwrap();
        assert!(p.status == "expired" && p.session.is_none());
    }
}
