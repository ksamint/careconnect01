//! End-to-end onboarding over HTTP with a fixed clock and sequential ids.
//! Writes every response to `tests/golden/flow.json`; the TS clients replay
//! that file against their type guards, so both sides share one contract.
//! Set UPDATE_GOLDEN=1 to rewrite it after an intended change.

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use careconnect_api::core::Core;
use careconnect_api::http::{AppState, AuthConfig, router};
use careconnect_api::{db, seed};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use time::macros::datetime;
use tower::ServiceExt;

struct Client {
    app: Router,
    log: Vec<Value>,
}

impl Client {
    fn new() -> Self {
        let core = Core::deterministic(db::open_memory().unwrap(), datetime!(2026-12-01 09:00 UTC));
        seed::seed_demo(&core).unwrap();
        let app = router(AppState::new(
            core,
            AuthConfig {
                dev_login: true,
                wechat: None,
            },
        ));
        Self {
            app,
            log: Vec::new(),
        }
    }

    async fn call(
        &mut self,
        name: &str,
        method: &str,
        path: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> (u16, Value) {
        let mut req = Request::builder()
            .method(method)
            .uri(format!("/api/v1{path}"));
        if let Some(t) = token {
            req = req.header("authorization", format!("Bearer {t}"));
        }
        let req = match &body {
            Some(b) => req
                .header("content-type", "application/json")
                .body(Body::from(b.to_string()))
                .unwrap(),
            None => req.body(Body::empty()).unwrap(),
        };
        let res = self.app.clone().oneshot(req).await.unwrap();
        let status = res.status().as_u16();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let value: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        self.log.push(json!({ "name": name, "method": method, "path": path, "body": body, "status": status, "response": value }));
        (status, value)
    }

    async fn ok(
        &mut self,
        name: &str,
        method: &str,
        path: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> Value {
        let (status, v) = self.call(name, method, path, token, body).await;
        assert_eq!(status, 200, "{name}: {v}");
        v["data"].clone()
    }

    #[allow(clippy::too_many_arguments)]
    async fn err(
        &mut self,
        name: &str,
        method: &str,
        path: &str,
        token: Option<&str>,
        body: Option<Value>,
        want: u16,
        code: &str,
    ) {
        let (status, v) = self.call(name, method, path, token, body).await;
        assert_eq!(
            (status, v["error"]["code"].as_str().unwrap_or("")),
            (want, code),
            "{name}: {v}"
        );
    }

    async fn login(&mut self, code: &str) -> String {
        let d = self
            .ok(
                &format!("login {code}"),
                "POST",
                "/auth/dev",
                None,
                Some(json!({ "code": code })),
            )
            .await;
        d["token"].as_str().unwrap().to_string()
    }
}

#[tokio::test]
async fn onboarding_flow() {
    let mut c = Client::new();
    let health = c.ok("health", "GET", "/health", None, None).await;
    assert_eq!(health["auth"]["dev"], true);
    let tpl = c.ok("templates", "GET", "/templates", None, None).await;
    assert_eq!(tpl["templates"].as_array().unwrap().len(), 5);

    // A doctor on the dental project opens the mini-program and shares a card.
    let doctor = c.login("doctor_lin").await;
    let projects = c
        .ok(
            "staff projects (doctor)",
            "GET",
            "/staff/projects",
            Some(&doctor),
            None,
        )
        .await;
    assert_eq!(projects.as_array().unwrap().len(), 1);
    assert_eq!(projects[0]["my_role"], "staff");
    assert_eq!(projects[0]["can_approve"], false);
    c.err(
        "doctor cannot make a QR poster",
        "POST",
        "/projects/prj_rh_dental/invitations",
        Some(&doctor),
        Some(json!({ "channel": "qr" })),
        403,
        "forbidden",
    )
    .await;
    c.err(
        "doctor cannot invite to another project",
        "POST",
        "/projects/prj_rh_gp/invitations",
        Some(&doctor),
        Some(json!({ "channel": "card" })),
        403,
        "forbidden",
    )
    .await;
    let card = c
        .ok(
            "doctor shares a card",
            "POST",
            "/projects/prj_rh_dental/invitations",
            Some(&doctor),
            Some(json!({ "channel": "card", "invitee_name": "王女士" })),
        )
        .await;
    assert_eq!(card["max_uses"], 1);
    assert_eq!(
        card["share"]["title"],
        "王女士，林知远主治医师邀请您加入「口腔健康管理」"
    );
    let token = card["token"].as_str().unwrap().to_string();
    assert!(card["share"]["scene"].as_str().unwrap().len() <= 32);
    assert_eq!(
        card["share"]["path"],
        format!("/pages/invite/invite?t={token}")
    );

    // The invited person opens the card before and after signing in.
    let p = c
        .ok(
            "preview (anonymous)",
            "GET",
            &format!("/invite/{token}"),
            None,
            None,
        )
        .await;
    assert_eq!(
        (p["valid"].as_bool(), p["mine"].is_null()),
        (Some(true), true)
    );
    assert_eq!(p["practitioner"]["name"], "林知远");
    assert_eq!(p["project"]["department"]["name"], "口腔科");
    let wang = c.login("wang").await;
    let me = c
        .ok("me (new account)", "GET", "/me", Some(&wang), None)
        .await;
    assert_eq!(me["profile_complete"], false);
    let home0 = c
        .ok("home before 建档", "GET", "/home", Some(&wang), None)
        .await;
    assert_eq!(home0["status"]["level"], "unknown");
    assert_eq!(home0["care"].as_array().unwrap().len(), 0);

    c.err(
        "accept needs a profile",
        "POST",
        &format!("/invite/{token}/accept"),
        Some(&wang),
        Some(json!({ "intake": { "chief_concern": "checkup" } })),
        400,
        "profile_incomplete",
    )
    .await;
    c.err("bad phone", "PUT", "/me/profile", Some(&wang), Some(json!({ "name": "王丽", "sex": "female", "birth_date": "1978-05-02", "phone": "12345" })), 400, "bad_phone").await;
    c.ok("complete profile", "PUT", "/me/profile", Some(&wang), Some(json!({ "name": "王丽", "sex": "female", "birth_date": "1978-05-02", "phone": "13812345678" }))).await;
    c.err(
        "intake required",
        "POST",
        &format!("/invite/{token}/accept"),
        Some(&wang),
        Some(json!({ "intake": {} })),
        400,
        "intake_required",
    )
    .await;
    c.err(
        "intake option",
        "POST",
        &format!("/invite/{token}/accept"),
        Some(&wang),
        Some(json!({ "intake": { "chief_concern": "nope" } })),
        400,
        "bad_intake",
    )
    .await;
    let req = c
        .ok(
            "accept invitation",
            "POST",
            &format!("/invite/{token}/accept"),
            Some(&wang),
            Some(json!({ "intake": { "chief_concern": "pain", "allergies": "青霉素" } })),
        )
        .await;
    assert_eq!(req["status"], "pending");
    assert_eq!(req["person"]["phone_masked"], "138****5678");
    assert_eq!(req["inviter_name"], "林知远主治医师");
    let req_id = req["id"].as_str().unwrap().to_string();

    // A single-use card cannot be reused by someone else.
    let li = c.login("li").await;
    c.err(
        "used card",
        "POST",
        &format!("/invite/{token}/accept"),
        Some(&li),
        Some(json!({ "intake": { "chief_concern": "checkup" } })),
        410,
        "invitation_invalid",
    )
    .await;
    let pending_home = c
        .ok("home while pending", "GET", "/home", Some(&wang), None)
        .await;
    assert_eq!(pending_home["pending"].as_array().unwrap().len(), 1);

    // The doctor cannot approve; the project admin can, and 建档 is done.
    let queue0 = c
        .ok(
            "doctor sees no queue",
            "GET",
            "/staff/requests",
            Some(&doctor),
            None,
        )
        .await;
    assert_eq!(queue0, json!([]));
    c.err(
        "doctor cannot approve",
        "POST",
        &format!("/requests/{req_id}/approve"),
        Some(&doctor),
        None,
        403,
        "forbidden",
    )
    .await;
    let pa = c.login("pa_dental").await;
    let queue = c
        .ok(
            "admin queue",
            "GET",
            "/staff/requests?status=pending",
            Some(&pa),
            None,
        )
        .await;
    assert_eq!(queue.as_array().unwrap().len(), 1);
    let approved = c
        .ok(
            "approve → 建档",
            "POST",
            &format!("/requests/{req_id}/approve"),
            Some(&pa),
            None,
        )
        .await;
    assert_eq!(approved["status"], "approved");
    assert_eq!(approved["record"]["record_no"], "RH-KQ-2026-0001");
    assert_eq!(approved["record"]["primary_practitioner_id"], "pr_lin");
    c.err(
        "approve twice",
        "POST",
        &format!("/requests/{req_id}/approve"),
        Some(&pa),
        None,
        409,
        "not_pending",
    )
    .await;

    // Home: self-focused status first, then the care team of each project.
    c.err(
        "vital bounds",
        "POST",
        "/persons/per_0000/observations",
        Some(&wang),
        Some(json!({ "code": "bp_sys", "value": 120 })),
        404,
        "not_found",
    )
    .await;
    let self_id = me["self_person"]["id"].as_str().unwrap().to_string();
    c.err(
        "vital out of bounds",
        "POST",
        &format!("/persons/{self_id}/observations"),
        Some(&wang),
        Some(json!({ "code": "bp_sys", "value": 400 })),
        400,
        "vital_out_of_bounds",
    )
    .await;
    c.ok(
        "log bp_sys",
        "POST",
        &format!("/persons/{self_id}/observations"),
        Some(&wang),
        Some(json!({ "code": "bp_sys", "value": 146 })),
    )
    .await;
    c.ok(
        "log weight",
        "POST",
        &format!("/persons/{self_id}/observations"),
        Some(&wang),
        Some(json!({ "code": "weight", "value": 58.26 })),
    )
    .await;
    c.ok(
        "set theme",
        "PUT",
        "/me/theme",
        Some(&wang),
        Some(json!({ "theme": "atelier" })),
    )
    .await;
    let home = c
        .ok("home after 建档", "GET", "/home", Some(&wang), None)
        .await;
    assert_eq!(home["theme"], "atelier");
    assert_eq!(home["status"]["level"], "watch");
    assert_eq!(home["status"]["headline"], "1 项需要关注：收缩压偏高");
    assert_eq!(home["care"][0]["record"]["record_no"], "RH-KQ-2026-0001");
    assert_eq!(home["care"][0]["care_team"][0]["name"], "林知远");
    assert_eq!(home["care"][0]["care_team"].as_array().unwrap().len(), 2);
    assert_eq!(home["pending"].as_array().unwrap().len(), 0);
    c.err(
        "already enrolled",
        "POST",
        &format!("/invite/{token}/accept"),
        Some(&wang),
        Some(json!({ "intake": { "chief_concern": "pain" } })),
        410,
        "invitation_invalid",
    )
    .await;

    // An org admin prints a QR poster for the GP project; a family member joins through it.
    let admin = c.login("admin_renhe").await;
    let managed = c
        .ok(
            "org admin projects",
            "GET",
            "/staff/projects",
            Some(&admin),
            None,
        )
        .await;
    assert_eq!(managed.as_array().unwrap().len(), 3);
    let qr = c
        .ok(
            "org admin QR poster",
            "POST",
            "/projects/prj_rh_gp/invitations",
            Some(&admin),
            Some(json!({ "channel": "qr" })),
        )
        .await;
    assert!(qr["max_uses"].is_null());
    let qr_token = qr["token"].as_str().unwrap().to_string();
    let child = c
        .ok("add family member", "POST", "/me/persons", Some(&wang), Some(json!({ "relation": "child", "name": "王小雨", "sex": "female", "birth_date": "2017-09-01" })))
        .await;
    let child_id = child["id"].as_str().unwrap().to_string();
    let p2 = c
        .ok(
            "preview QR (signed in)",
            "GET",
            &format!("/invite/{qr_token}"),
            Some(&wang),
            None,
        )
        .await;
    assert_eq!(p2["mine"].as_array().unwrap().len(), 2);
    let r2 = c
        .ok(
            "child joins via QR",
            "POST",
            &format!("/invite/{qr_token}/accept"),
            Some(&wang),
            Some(json!({ "person_id": child_id, "intake": { "conditions": "none" } })),
        )
        .await;
    let r2_id = r2["id"].as_str().unwrap().to_string();
    c.err(
        "reject needs reason",
        "POST",
        &format!("/requests/{r2_id}/reject"),
        Some(&admin),
        Some(json!({ "reason": " " })),
        400,
        "bad_reason",
    )
    .await;
    let rej = c
        .ok(
            "reject",
            "POST",
            &format!("/requests/{r2_id}/reject"),
            Some(&admin),
            Some(json!({ "reason": "请到全科门诊现场核验" })),
        )
        .await;
    assert_eq!(rej["status"], "rejected");
    let r3 = c
        .ok(
            "re-apply via QR",
            "POST",
            &format!("/invite/{qr_token}/accept"),
            Some(&wang),
            Some(json!({ "person_id": child_id, "intake": { "conditions": "none" } })),
        )
        .await;
    let r3_id = r3["id"].as_str().unwrap().to_string();
    let school = c.login("admin_mingde").await;
    c.err(
        "school admin cannot approve hospital",
        "POST",
        &format!("/requests/{r3_id}/approve"),
        Some(&school),
        None,
        403,
        "forbidden",
    )
    .await;
    c.err(
        "bad practitioner",
        "POST",
        &format!("/requests/{r3_id}/approve"),
        Some(&admin),
        Some(json!({ "practitioner_id": "pr_lin" })),
        400,
        "bad_practitioner",
    )
    .await;
    let a3 = c
        .ok(
            "approve with doctor",
            "POST",
            &format!("/requests/{r3_id}/approve"),
            Some(&admin),
            Some(json!({ "practitioner_id": "pr_he" })),
        )
        .await;
    assert_eq!(a3["record"]["record_no"], "RH-QK-2026-0001");
    let child_home = c
        .ok(
            "child home",
            "GET",
            &format!("/home?person_id={child_id}"),
            Some(&wang),
            None,
        )
        .await;
    assert_eq!(child_home["care"][0]["project"]["template_code"], "general");
    let mine = c
        .ok("my requests", "GET", "/me/requests", Some(&wang), None)
        .await;
    assert_eq!(mine.as_array().unwrap().len(), 3);

    // Directory of an org: departments, projects and their doctors.
    let dir = c
        .ok("directory", "GET", "/orgs/org_renhe/directory", None, None)
        .await;
    assert_eq!(dir["departments"].as_array().unwrap().len(), 3);
    assert_eq!(dir["projects"].as_array().unwrap().len(), 3);

    // Other people cannot see or touch what is not theirs.
    c.err("no token", "GET", "/home", None, None, 401, "unauthorized")
        .await;
    c.err(
        "bad token",
        "GET",
        "/home",
        Some("nope"),
        None,
        401,
        "unauthorized",
    )
    .await;
    c.err(
        "other person's home",
        "GET",
        &format!("/home?person_id={child_id}"),
        Some(&li),
        None,
        404,
        "not_found",
    )
    .await;
    c.ok("logout", "POST", "/auth/logout", Some(&li), None)
        .await;
    c.err(
        "after logout",
        "GET",
        "/me",
        Some(&li),
        None,
        401,
        "unauthorized",
    )
    .await;

    let golden = serde_json::to_string_pretty(
        &json!({ "generated_by": "api/tests/flow.rs", "calls": c.log }),
    )
    .unwrap()
        + "\n";
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/golden/flow.json");
    if std::env::var("UPDATE_GOLDEN").as_deref() == Ok("1") || !std::path::Path::new(path).exists()
    {
        std::fs::create_dir_all(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/golden")).unwrap();
        std::fs::write(path, golden).unwrap();
    } else {
        let want = std::fs::read_to_string(path).unwrap();
        assert!(
            want == golden,
            "golden mismatch: run UPDATE_GOLDEN=1 cargo test and review the diff"
        );
    }
}

#[tokio::test]
async fn audit_is_append_only_and_records_are_kept() {
    let core = Core::deterministic(db::open_memory().unwrap(), datetime!(2026-12-01 09:00 UTC));
    seed::seed_demo(&core).unwrap();
    assert!(core.conn.execute("DELETE FROM audit", []).is_err());
    assert!(
        core.conn
            .execute("UPDATE audit SET actor = 'x'", [])
            .is_err()
    );
    let n: i64 = core
        .conn
        .query_row("SELECT COUNT(*) FROM audit", [], |r| r.get(0))
        .unwrap();
    assert!(n > 0);
    let _ = StatusCode::OK;
}

#[tokio::test]
async fn expired_and_revoked_invitations() {
    let mut c = Client::new();
    let pa = c.login("pa_dental").await;
    let short = c
        .ok(
            "short card",
            "POST",
            "/projects/prj_rh_dental/invitations",
            Some(&pa),
            Some(json!({ "channel": "card", "ttl_hours": 1 })),
        )
        .await;
    let id = short["id"].as_str().unwrap().to_string();
    let t = short["token"].as_str().unwrap().to_string();
    c.ok(
        "revoke",
        "DELETE",
        &format!("/invitations/{id}"),
        Some(&pa),
        None,
    )
    .await;
    let p = c
        .ok(
            "preview revoked",
            "GET",
            &format!("/invite/{t}"),
            None,
            None,
        )
        .await;
    assert_eq!(
        (p["valid"].as_bool(), p["reason"].as_str()),
        (Some(false), Some("邀请已撤回"))
    );
    c.err(
        "unknown token",
        "GET",
        "/invite/0000",
        None,
        None,
        404,
        "not_found",
    )
    .await;
    c.err(
        "bad channel",
        "POST",
        "/projects/prj_rh_dental/invitations",
        Some(&pa),
        Some(json!({ "channel": "sms" })),
        400,
        "bad_channel",
    )
    .await;
    c.err(
        "bad ttl",
        "POST",
        "/projects/prj_rh_dental/invitations",
        Some(&pa),
        Some(json!({ "channel": "card", "ttl_hours": 100000 })),
        400,
        "bad_ttl",
    )
    .await;
}
