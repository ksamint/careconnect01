//! 科室工作台: the dental department of 冠美口腔 with its invented demo data.
//! The clock is moved to 08:00 Beijing time before the demo is seeded, so the whole
//! working day is still ahead.

mod common;
use careconnect_api::seed;
use common::{Client, golden};
use serde_json::{Value, json};
use time::Duration;

const P: &str = "prj_gm_dental";

fn client() -> Client {
    Client::with(|core| {
        core.advance_clock(Duration::hours(15));
        seed::seed_clinic_demo(core).unwrap();
        // Seeding twice changes nothing.
        seed::seed_clinic_demo(core).unwrap();
    })
}

fn texts(v: &Value, key: &str) -> Vec<String> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|x| x[key].as_str().unwrap_or("").to_string())
        .collect()
}

#[tokio::test]
async fn department_workspace() {
    let mut c = client();
    let admin = c.login("admin_gm").await;
    let lin = c.login("doctor_lin").await;
    let outsider = c.login("nurse_xu").await;

    // ---- who may open it ----
    c.err(
        "another department's nurse",
        "GET",
        &format!("/clinic/projects/{P}/patients"),
        Some(&outsider),
        None,
        403,
        "forbidden",
    )
    .await;
    c.err(
        "no session",
        "GET",
        &format!("/clinic/projects/{P}/day"),
        None,
        None,
        401,
        "unauthorized",
    )
    .await;

    // ---- patients ----
    let list = c
        .ok(
            "patient list",
            "GET",
            &format!("/clinic/projects/{P}/patients"),
            Some(&lin),
            None,
        )
        .await;
    let patients = list["patients"].as_array().unwrap();
    assert_eq!(patients.len(), 10);
    assert!(
        patients
            .iter()
            .all(|p| p["phone_masked"].as_str().unwrap().contains("****"))
    );
    assert_eq!(patients[0]["channel_label"], "老客转介");
    let rec = c
        .ok(
            "one patient record",
            "GET",
            "/clinic/records/rec_demo_p01",
            Some(&lin),
            None,
        )
        .await;
    assert_eq!(rec["patient"]["name"], "陈安然");
    assert_eq!(
        (
            rec["intake"][0]["label"].as_str(),
            rec["intake"][0]["value"].as_str()
        ),
        (Some("主要诉求"), Some("定期检查"))
    );
    let clean = &rec["recall"][1];
    assert_eq!(
        (clean["kind"].as_str(), clean["due"].as_bool()),
        (Some("洁牙"), Some(true))
    );

    // ---- today's schedule, gaps, and gap filling from recall ----
    let day = c
        .ok(
            "today's schedule",
            "GET",
            &format!("/clinic/projects/{P}/day"),
            Some(&lin),
            None,
        )
        .await;
    assert_eq!(day["day"], "2026-12-02");
    assert_eq!(day["appointments"].as_array().unwrap().len(), 5);
    assert_eq!(day["counts"]["booked"], 3);
    let first_gap = &day["gaps"][0];
    assert_eq!(
        (first_gap["chair"].as_str(), first_gap["starts_at"].as_str()),
        (Some("椅位 1"), Some("2026-12-02T10:00"))
    );
    let sugg = day["suggestions"].as_array().unwrap();
    assert!(!sugg.is_empty());
    // Only patients who agreed to recall are suggested: 赵一鸣 (p04) did not.
    assert!(!texts(&day["suggestions"], "record_id").contains(&"rec_demo_p04".to_string()));
    let s0 = sugg[0].clone();
    let booked = c
        .ok(
            "book a suggested gap",
            "POST",
            &format!("/clinic/projects/{P}/appointments"),
            Some(&lin),
            Some(json!({
                "record_id": s0["record_id"], "chair": s0["chair"], "starts_at": s0["starts_at"],
                "minutes": s0["minutes"], "kind": s0["kind"], "practitioner_id": "pr_wu", "source": "ai_gap"
            })),
        )
        .await;
    assert_eq!(
        (booked["status"].as_str(), booked["source"].as_str()),
        (Some("booked"), Some("ai_gap"))
    );
    c.err(
        "same chair, overlapping time",
        "POST",
        &format!("/clinic/projects/{P}/appointments"),
        Some(&lin),
        Some(json!({ "record_id": "rec_demo_p05", "chair": s0["chair"], "starts_at": s0["starts_at"], "minutes": 30, "kind": "咨询" })),
        409,
        "slot_taken",
    )
    .await;
    c.err(
        "a record from another project",
        "POST",
        &format!("/clinic/projects/{P}/appointments"),
        Some(&lin),
        Some(json!({ "record_id": "rec_nope", "chair": "椅位 4", "starts_at": "2026-12-02T16:00", "minutes": 30, "kind": "咨询" })),
        404,
        "not_found",
    )
    .await;
    c.err(
        "unknown chair",
        "POST",
        &format!("/clinic/projects/{P}/appointments"),
        Some(&lin),
        Some(json!({ "record_id": "rec_demo_p05", "chair": "椅位 9", "starts_at": "2026-12-02T16:00", "minutes": 30, "kind": "咨询" })),
        400,
        "bad_chair",
    )
    .await;
    let id = booked["id"].as_str().unwrap().to_string();
    let path = format!("/clinic/appointments/{id}/status");
    c.ok(
        "patient arrives",
        "POST",
        &path,
        Some(&lin),
        Some(json!({ "status": "arrived" })),
    )
    .await;
    let d = c
        .ok(
            "visit done",
            "POST",
            &path,
            Some(&lin),
            Some(json!({ "status": "done" })),
        )
        .await;
    assert_eq!(d["status"], "done");
    c.err(
        "a finished visit cannot be reopened",
        "POST",
        &path,
        Some(&lin),
        Some(json!({ "status": "booked" })),
        409,
        "bad_transition",
    )
    .await;

    // ---- a new patient arrives from a 小红书 post, through the normal invitation ----
    let inv = c
        .ok(
            "doctor's invitation card",
            "POST",
            &format!("/projects/{P}/invitations"),
            Some(&lin),
            Some(json!({ "channel": "card", "invitee_name": "新患者" })),
        )
        .await;
    c.ok(
        "tag where the card was shared",
        "PUT",
        &format!("/clinic/invitations/{}/source", inv["id"].as_str().unwrap()),
        Some(&lin),
        Some(json!({ "channel": "xiaohongshu", "content_id": "cnt_demo_0" })),
    )
    .await;
    let newp = c.login("new_patient").await;
    c.ok(
        "new patient's profile",
        "PUT",
        "/me/profile",
        Some(&newp),
        Some(json!({ "name": "林小满", "sex": "female", "birth_date": "1995-07-08", "phone": "13900001111" })),
    )
    .await;
    let req = c
        .ok(
            "new patient asks to join",
            "POST",
            &format!("/invite/{}/accept", inv["token"].as_str().unwrap()),
            Some(&newp),
            Some(json!({ "intake": { "chief_concern": "pain" } })),
        )
        .await;
    let approved = c
        .ok(
            "admin confirms 建档",
            "POST",
            &format!("/requests/{}/approve", req["id"].as_str().unwrap()),
            Some(&admin),
            Some(json!({})),
        )
        .await;
    let rid = approved["record"]["id"].as_str().unwrap().to_string();
    let consents = c
        .ok(
            "patient sees their consents",
            "GET",
            &format!("/clinic/records/{rid}/consents"),
            Some(&newp),
            None,
        )
        .await;
    assert!(
        consents
            .as_array()
            .unwrap()
            .iter()
            .all(|x| x["granted"] == false)
    );
    c.err(
        "staff cannot consent for the patient",
        "PUT",
        &format!("/clinic/records/{rid}/consents"),
        Some(&lin),
        Some(json!({ "kind": "recall", "granted": true })),
        403,
        "forbidden",
    )
    .await;
    let after = c
        .ok(
            "patient agrees to recall reminders",
            "PUT",
            &format!("/clinic/records/{rid}/consents"),
            Some(&newp),
            Some(json!({ "kind": "recall", "granted": true })),
        )
        .await;
    assert_eq!(after[0]["granted"], true);
    c.err(
        "a patient cannot open the workspace",
        "GET",
        &format!("/clinic/records/{rid}"),
        Some(&newp),
        None,
        403,
        "forbidden",
    )
    .await;

    // ---- daily report: preview, draft, admin signs ----
    let r = c
        .ok(
            "report preview",
            "GET",
            &format!("/clinic/projects/{P}/report"),
            Some(&lin),
            None,
        )
        .await;
    assert_eq!(
        (r["status"].as_str(), r["generator"].as_str()),
        (Some("preview"), Some("template"))
    );
    assert_eq!(r["week"].as_array().unwrap().len(), 7);
    assert!(
        texts(&r["items"], "text")
            .iter()
            .any(|t| t.contains("爽约 1 人"))
    );
    let g = c
        .ok(
            "doctor generates the draft",
            "POST",
            &format!("/clinic/projects/{P}/report/generate"),
            Some(&lin),
            Some(json!({})),
        )
        .await;
    assert_eq!(
        (g["status"].as_str(), g["can_sign"].as_bool()),
        (Some("draft"), Some(false))
    );
    c.err(
        "doctor cannot sign the report",
        "POST",
        &format!("/clinic/projects/{P}/report/sign"),
        Some(&lin),
        Some(json!({})),
        403,
        "forbidden",
    )
    .await;
    let signed = c
        .ok(
            "admin signs the report",
            "POST",
            &format!("/clinic/projects/{P}/report/sign"),
            Some(&admin),
            Some(json!({})),
        )
        .await;
    assert_eq!(
        (signed["status"].as_str(), signed["signed_by"].as_str()),
        (Some("signed"), Some("冠美口腔管理员"))
    );
    c.err(
        "a signed report is final",
        "POST",
        &format!("/clinic/projects/{P}/report/generate"),
        Some(&admin),
        Some(json!({})),
        409,
        "report_signed",
    )
    .await;
    c.err(
        "bad day",
        "GET",
        &format!("/clinic/projects/{P}/report?day=12-02"),
        Some(&admin),
        None,
        400,
        "bad_day",
    )
    .await;

    // ---- doctor content: draft, compliance, only the doctor signs ----
    let board = c
        .ok(
            "content board",
            "GET",
            &format!("/clinic/projects/{P}/content"),
            Some(&admin),
            None,
        )
        .await;
    let signed_post = &board["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["id"] == "cnt_demo_0")
        .unwrap()
        .clone();
    assert_eq!(
        signed_post["inquiries"], 1,
        "the new patient's request is attributed to the post"
    );
    let draft = c
        .ok(
            "admin drafts a script for 林医生",
            "POST",
            &format!("/clinic/projects/{P}/content"),
            Some(&admin),
            Some(json!({ "practitioner_id": "pr_lin", "format": "video_script", "topic": "冷热敏感怎么办" })),
        )
        .await;
    assert_eq!(draft["status"], "draft");
    assert!(
        draft["checks"]
            .as_array()
            .unwrap()
            .iter()
            .any(|x| x["key"] == "complete" && x["passed"] == false)
    );
    let cid = draft["id"].as_str().unwrap().to_string();
    let bad = c
        .ok(
            "an edit with advertising words",
            "PUT",
            &format!("/clinic/content/{cid}"),
            Some(&admin),
            Some(json!({ "body": "冷热敏感？脱敏治疗无痛，保证根治！" })),
        )
        .await;
    let ad = bad["checks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["key"] == "ad_words")
        .unwrap()
        .clone();
    assert_eq!(ad["hits"], json!(["根治", "保证", "无痛"]));
    c.err(
        "the doctor cannot sign a failing draft",
        "POST",
        &format!("/clinic/content/{cid}/sign"),
        Some(&lin),
        None,
        409,
        "compliance_failed",
    )
    .await;
    let fixed = c
        .ok(
            "the doctor rewrites it",
            "PUT",
            &format!("/clinic/content/{cid}"),
            Some(&lin),
            Some(json!({
                "body": "冷热敏感多半是牙本质暴露。用软毛牙刷、换用抗敏感牙膏，两周不缓解就来复查。我是林知远。",
                "channels": ["wechat_channels"], "scheduled_for": "2026-12-05"
            })),
        )
        .await;
    assert_eq!(fixed["can_sign"], true);
    c.err(
        "admin cannot sign for the doctor",
        "POST",
        &format!("/clinic/content/{cid}/sign"),
        Some(&admin),
        None,
        403,
        "forbidden",
    )
    .await;
    let s = c
        .ok(
            "the doctor signs",
            "POST",
            &format!("/clinic/content/{cid}/sign"),
            Some(&lin),
            None,
        )
        .await;
    assert_eq!(s["status"], "signed");
    c.err(
        "signed text is final",
        "PUT",
        &format!("/clinic/content/{cid}"),
        Some(&admin),
        Some(json!({ "body": "改一下" })),
        409,
        "content_signed",
    )
    .await;

    // ---- recall: only consenting patients are queued; nothing is sent yet ----
    let rb = c
        .ok(
            "recall board",
            "GET",
            &format!("/clinic/projects/{P}/recall"),
            Some(&lin),
            None,
        )
        .await;
    let rule = rb["rules"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["kind"] == "洁牙")
        .unwrap()
        .clone();
    assert!(rule["due"].as_i64().unwrap() > rule["authorized"].as_i64().unwrap());
    let sent = c
        .ok(
            "queue cleaning reminders",
            "POST",
            &format!("/clinic/projects/{P}/recall/send"),
            Some(&lin),
            Some(json!({ "rule_id": "rr_gm_clean", "channel": "wecom" })),
        )
        .await;
    assert!(sent["queued"].as_i64().unwrap() > 0);
    assert_eq!(
        sent["skipped_unauthorized"], 1,
        "赵一鸣 did not agree to recall"
    );
    assert!(sent["delivery"].as_str().unwrap().contains("尚未接入"));
    let again = c
        .ok(
            "queue them again",
            "POST",
            &format!("/clinic/projects/{P}/recall/send"),
            Some(&lin),
            Some(json!({ "rule_id": "rr_gm_clean", "channel": "wecom" })),
        )
        .await;
    assert_eq!(
        (
            again["queued"].as_i64(),
            again["skipped_contacted"].as_i64()
        ),
        (Some(0), sent["queued"].as_i64())
    );

    // ---- growth by channel ----
    let gr = c
        .ok(
            "growth this month",
            "GET",
            &format!("/clinic/projects/{P}/growth"),
            Some(&lin),
            None,
        )
        .await;
    assert_eq!(
        (gr["month"].as_str(), gr["can_edit"].as_bool()),
        (Some("2026-12"), Some(false))
    );
    c.err(
        "doctor cannot enter channel figures",
        "PUT",
        &format!("/clinic/projects/{P}/growth"),
        Some(&lin),
        Some(json!({ "month": "2026-12", "channel": "douyin", "impressions": 1, "inquiries": 0 })),
        403,
        "forbidden",
    )
    .await;
    let up = c
        .ok(
            "admin enters 抖音 figures",
            "PUT",
            &format!("/clinic/projects/{P}/growth"),
            Some(&admin),
            Some(json!({ "month": "2026-12", "channel": "douyin", "impressions": 11000, "inquiries": 21 })),
        )
        .await;
    let douyin = up["channels"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["channel"] == "douyin")
        .unwrap()
        .clone();
    assert_eq!(
        (
            douyin["impressions"].as_i64(),
            douyin["inquiries_counted"].as_bool()
        ),
        (Some(11000), Some(false))
    );
    let referral = up["channels"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["channel"] == "referral")
        .unwrap()
        .clone();
    assert_eq!(referral["inquiries_counted"], true);
    c.ok(
        "last month",
        "GET",
        &format!("/clinic/projects/{P}/growth?month=2026-11"),
        Some(&admin),
        None,
    )
    .await;

    // ---- chairs ----
    c.err(
        "doctor cannot change chairs",
        "PUT",
        &format!("/clinic/projects/{P}/settings"),
        Some(&lin),
        Some(json!({ "chairs": ["椅位 1"] })),
        403,
        "forbidden",
    )
    .await;
    c.ok(
        "admin adds a chair",
        "PUT",
        &format!("/clinic/projects/{P}/settings"),
        Some(&admin),
        Some(json!({ "chairs": ["椅位 1", "椅位 2", "椅位 3", "椅位 4", "椅位 5"] })),
    )
    .await;
    let tomorrow = c
        .ok(
            "tomorrow with five chairs",
            "GET",
            &format!("/clinic/projects/{P}/day?day=2026-12-03"),
            Some(&admin),
            None,
        )
        .await;
    assert_eq!(tomorrow["chairs"].as_array().unwrap().len(), 5);

    golden(
        &c,
        "clinic.json",
        "cargo test --test clinic (api/tests/clinic.rs)",
    );
}
