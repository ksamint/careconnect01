//! Web portal sign-in: scan a QR code with the mini-program, or a staff password.

mod common;
use common::{Client, golden};
use serde_json::json;

/// Test-only password; real ones are set by an operator through stdin.
const PW: &str = "correct horse battery";

fn account_id(core: &careconnect_api::core::Core, login: &str) -> String {
    core.conn
        .query_row(
            "SELECT id FROM accounts WHERE login_key = ?1",
            [format!("dev:{login}")],
            |r| r.get(0),
        )
        .unwrap()
}

#[tokio::test]
async fn web_sign_in() {
    let mut c = Client::with(|core| {
        let gm = account_id(core, "admin_gm");
        core.set_password("cli", &gm, "admin_gm", PW).unwrap();
        // Patients have no memberships, so no password.
        let e = core.login("dev:zhao", "").unwrap();
        let err = core
            .set_password("cli", &e.me.account.id, "zhao", PW)
            .unwrap_err();
        assert_eq!(err.code, "forbidden");
    });

    // ---- scan to sign in: a patient opens the web portal ----
    let t = c
        .ok("web asks for a ticket", "POST", "/auth/tickets", None, None)
        .await;
    let id = t["id"].as_str().unwrap().to_string();
    let secret = t["secret"].as_str().unwrap().to_string();
    assert_eq!(t["qr"], format!("careconnect:login:{id}"));
    let poll = format!("/auth/tickets/{id}/poll");
    let w = c
        .ok(
            "web polls (waiting)",
            "POST",
            &poll,
            None,
            Some(json!({ "secret": secret })),
        )
        .await;
    assert_eq!(w["status"], "waiting");
    c.err(
        "poll with a wrong secret",
        "POST",
        &poll,
        None,
        Some(json!({ "secret": "0".repeat(40) })),
        404,
        "not_found",
    )
    .await;
    c.err(
        "scan needs the app's sign-in",
        "POST",
        &format!("/auth/tickets/{id}/scan"),
        None,
        None,
        401,
        "unauthorized",
    )
    .await;

    let zhao = c.login("zhao").await;
    let s = c
        .ok(
            "app scans",
            "POST",
            &format!("/auth/tickets/{id}/scan"),
            Some(&zhao),
            None,
        )
        .await;
    assert_eq!(s["status"], "scanned");
    assert_eq!(s["device"], "未知系统 · 浏览器");
    let w = c
        .ok(
            "web polls (scanned)",
            "POST",
            &poll,
            None,
            Some(json!({ "secret": secret })),
        )
        .await;
    assert_eq!(w["status"], "scanned");
    let other = c.login("someone_else").await;
    c.err(
        "another account cannot approve",
        "POST",
        &format!("/auth/tickets/{id}/approve"),
        Some(&other),
        None,
        409,
        "ticket_used",
    )
    .await;
    c.ok(
        "app confirms",
        "POST",
        &format!("/auth/tickets/{id}/approve"),
        Some(&zhao),
        None,
    )
    .await;
    let w = c
        .ok(
            "web polls (approved)",
            "POST",
            &poll,
            None,
            Some(json!({ "secret": secret })),
        )
        .await;
    assert_eq!(w["status"], "approved");
    let web = w["session"]["token"].as_str().unwrap().to_string();
    // 12-hour web session.
    assert!(
        w["session"]["expires_at"]
            .as_str()
            .unwrap()
            .starts_with("2026-12-01T21:00")
    );
    let again = c
        .ok(
            "a ticket gives one session",
            "POST",
            &poll,
            None,
            Some(json!({ "secret": secret })),
        )
        .await;
    assert_eq!(again["status"], "used");
    assert!(again["session"].is_null());
    let me = c
        .ok("web session works", "GET", "/me", Some(&web), None)
        .await;
    assert!(me["roles"].as_array().unwrap().is_empty());

    // Refusing on the phone.
    let t2 = c
        .ok("second ticket", "POST", "/auth/tickets", None, None)
        .await;
    let id2 = t2["id"].as_str().unwrap();
    c.ok(
        "app refuses",
        "POST",
        &format!("/auth/tickets/{id2}/deny"),
        Some(&zhao),
        None,
    )
    .await;
    let d = c
        .ok(
            "web sees the refusal",
            "POST",
            &format!("/auth/tickets/{id2}/poll"),
            None,
            Some(json!({ "secret": t2["secret"] })),
        )
        .await;
    assert_eq!(d["status"], "denied");
    c.err(
        "unknown ticket",
        "POST",
        "/auth/tickets/../scan",
        Some(&zhao),
        None,
        404,
        "not_found",
    )
    .await;

    // ---- staff password ----
    let s = c
        .ok(
            "admin signs in with a password",
            "POST",
            "/auth/password",
            None,
            Some(json!({ "username": "Admin_GM", "password": PW })),
        )
        .await;
    let admin = s["token"].as_str().unwrap().to_string();
    assert_eq!(s["me"]["roles"][0]["role"], "org_admin");
    let projects = c
        .ok(
            "admin's projects",
            "GET",
            "/staff/projects",
            Some(&admin),
            None,
        )
        .await;
    assert_eq!(projects.as_array().unwrap().len(), 2);
    c.err(
        "unknown username looks the same",
        "POST",
        "/auth/password",
        None,
        Some(json!({ "username": "nobody", "password": PW })),
        401,
        "bad_credentials",
    )
    .await;
    for i in 1..=5 {
        c.err(
            &format!("wrong password {i}"),
            "POST",
            "/auth/password",
            None,
            Some(json!({ "username": "admin_gm", "password": "wrong password" })),
            401,
            "bad_credentials",
        )
        .await;
    }
    c.err(
        "locked after five",
        "POST",
        "/auth/password",
        None,
        Some(json!({ "username": "admin_gm", "password": PW })),
        423,
        "password_locked",
    )
    .await;
    c.err(
        "patients have no password to change",
        "PUT",
        "/auth/password",
        Some(&zhao),
        Some(json!({ "current": PW, "new": "another long one" })),
        403,
        "forbidden",
    )
    .await;

    golden(&c, "webauth.json", "api/tests/webauth.rs");
}

#[tokio::test]
async fn password_change() {
    let mut c = Client::with(|core| {
        let he = account_id(core, "doctor_he");
        core.set_password("cli", &he, "doctor_he", PW).unwrap();
    });
    let s = c
        .ok(
            "sign in",
            "POST",
            "/auth/password",
            None,
            Some(json!({ "username": "doctor_he", "password": PW })),
        )
        .await;
    let t = s["token"].as_str().unwrap().to_string();
    c.err(
        "too short",
        "PUT",
        "/auth/password",
        Some(&t),
        Some(json!({ "current": PW, "new": "short" })),
        400,
        "weak_password",
    )
    .await;
    c.err(
        "wrong current",
        "PUT",
        "/auth/password",
        Some(&t),
        Some(json!({ "current": "not it at all", "new": "a brand new phrase" })),
        403,
        "wrong_password",
    )
    .await;
    c.ok(
        "change",
        "PUT",
        "/auth/password",
        Some(&t),
        Some(json!({ "current": PW, "new": "a brand new phrase" })),
    )
    .await;
    c.err(
        "old password no longer works",
        "POST",
        "/auth/password",
        None,
        Some(json!({ "username": "doctor_he", "password": PW })),
        401,
        "bad_credentials",
    )
    .await;
    c.ok(
        "new password works",
        "POST",
        "/auth/password",
        None,
        Some(json!({ "username": "doctor_he", "password": "a brand new phrase" })),
    )
    .await;
}
