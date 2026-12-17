//! Oncology ePRO over HTTP: the behaviours of the JavaScript study server's test
//! suite (`server/test/api.test.mjs`, branch admin-hide-patients), re-checked
//! against the Rust port. Writes `tests/golden/epro.json` for the TS contract test.
//!
//! The fixed clock reads 2026-12-01 17:00 in Shanghai. Cycle 1 is infused on
//! 2026-11-28 (day 3): T0 is overdue, T1 is due, T2 is upcoming.

mod common;

use careconnect_api::core::Core;
use careconnect_api::{db, seed};
use common::{Client, golden};
use serde_json::{Value, json};
use time::macros::datetime;

fn all(v: i64) -> Value {
    let mut m = serde_json::Map::new();
    for i in 1..=13 {
        m.insert(format!("s{i}"), json!(v));
    }
    for i in 1..=6 {
        m.insert(format!("i{i}"), json!(v));
    }
    Value::Object(m)
}

/// Sign up a patient through a nurse's card and have the org admin approve it.
async fn enrol(
    c: &mut Client,
    nurse: &str,
    admin: &str,
    login: &str,
    name: &str,
    phone: &str,
) -> (String, String) {
    let card = c
        .ok(
            &format!("card for {name}"),
            "POST",
            "/projects/prj_cyy_epro/invitations",
            Some(nurse),
            Some(json!({ "channel": "card", "invitee_name": name })),
        )
        .await;
    let token = card["share"]["scene"]
        .as_str()
        .unwrap()
        .trim_start_matches("t=")
        .to_string();
    let p = c.login(login).await;
    c.ok(
        &format!("profile {name}"),
        "PUT",
        "/me/profile",
        Some(&p),
        Some(json!({ "name": name, "sex": "female", "birth_date": "1968-03-09", "phone": phone })),
    )
    .await;
    let req = c
        .ok(
            &format!("accept {name}"),
            "POST",
            &format!("/invite/{token}/accept"),
            Some(&p),
            Some(json!({ "intake": { "diagnosis": "乳腺癌", "treatment_start": "2026-11-28", "consent": "true" } })),
        )
        .await;
    let id = req["id"].as_str().unwrap();
    let done = c
        .ok(
            &format!("approve {name}"),
            "POST",
            &format!("/requests/{id}/approve"),
            Some(admin),
            Some(json!({})),
        )
        .await;
    (p, done["record"]["id"].as_str().unwrap().to_string())
}

#[tokio::test]
async fn epro_flow() {
    let mut c = Client::new();
    let ins = c
        .ok("instrument", "GET", "/epro/instrument", None, None)
        .await;
    assert_eq!(ins["items"].as_array().unwrap().len(), 19);

    let nurse = c.login("nurse_xu").await;
    let admin = c.login("admin_cyy").await;
    let research = c.login("research_c194").await;

    let staff = c
        .ok(
            "staff projects (nurse)",
            "GET",
            "/staff/projects",
            Some(&nurse),
            None,
        )
        .await;
    assert_eq!(staff[0]["project"]["id"], "prj_cyy_epro");
    assert_eq!(staff[0]["can_invite"], true);
    let rs = c
        .ok(
            "staff projects (researcher)",
            "GET",
            "/staff/projects",
            Some(&research),
            None,
        )
        .await;
    assert_eq!(rs[0]["can_invite"], false);
    c.err(
        "researcher cannot invite",
        "POST",
        "/projects/prj_cyy_epro/invitations",
        Some(&research),
        Some(json!({ "channel": "card" })),
        403,
        "forbidden",
    )
    .await;

    // Consent is a required yes.
    let card = c
        .ok(
            "card for 陈梅",
            "POST",
            "/projects/prj_cyy_epro/invitations",
            Some(&nurse),
            Some(json!({ "channel": "card", "invitee_name": "陈梅" })),
        )
        .await;
    let token = card["share"]["scene"]
        .as_str()
        .unwrap()
        .trim_start_matches("t=")
        .to_string();
    let chen = c.login("patient_chen").await;
    c.ok(
        "profile 陈梅",
        "PUT",
        "/me/profile",
        Some(&chen),
        Some(json!({ "name": "陈梅", "sex": "female", "birth_date": "1968-03-09", "phone": "13900001111" })),
    )
    .await;
    let intake = |consent: &str| json!({ "intake": { "diagnosis": "乳腺癌", "treatment_start": "2026-11-28", "consent": consent } });
    c.err(
        "consent missing",
        "POST",
        &format!("/invite/{token}/accept"),
        Some(&chen),
        Some(json!({ "intake": { "diagnosis": "乳腺癌", "treatment_start": "2026-11-28" } })),
        400,
        "intake_required",
    )
    .await;
    c.err(
        "consent refused",
        "POST",
        &format!("/invite/{token}/accept"),
        Some(&chen),
        Some(intake("false")),
        400,
        "bad_intake",
    )
    .await;
    let req = c
        .ok(
            "accept with consent",
            "POST",
            &format!("/invite/{token}/accept"),
            Some(&chen),
            Some(intake("true")),
        )
        .await;
    let rid = req["id"].as_str().unwrap().to_string();
    let approved = c
        .ok(
            "approve 陈梅",
            "POST",
            &format!("/requests/{rid}/approve"),
            Some(&admin),
            Some(json!({})),
        )
        .await;
    let rec = approved["record"]["id"].as_str().unwrap().to_string();
    assert_eq!(approved["record"]["record_no"], "CYY-ZL-2026-0001");

    // Enrolled as a demo participant: real enrolment is not open yet.
    let home = c
        .ok("home before cycles", "GET", "/home", Some(&chen), None)
        .await;
    assert_eq!(home["care"][0]["action"]["label"], "等待医护安排化疗周期");
    let diary = c
        .ok(
            "diary before cycles",
            "GET",
            &format!("/epro/records/{rec}/diary"),
            Some(&chen),
            None,
        )
        .await;
    assert_eq!(diary["code"], "DEMO-001");
    assert_eq!(diary["synthetic"], true);
    assert!(diary["notice"].as_str().unwrap().starts_with("演示模式"));

    // The nurse schedules cycle 1 and fills part of the CRF.
    c.err(
        "bad cycle date",
        "PUT",
        &format!("/epro/records/{rec}/crf"),
        Some(&nurse),
        Some(json!({ "cycles": [{ "cycle_no": 1, "infusion_date": "28/11/2026" }] })),
        400,
        "invalid_cycles",
    )
    .await;
    c.err(
        "unknown CRF key",
        "PUT",
        &format!("/epro/records/{rec}/crf"),
        Some(&nurse),
        Some(json!({ "demographics": { "shoe": "38" } })),
        400,
        "invalid_crf",
    )
    .await;
    let detail = c
        .ok(
            "schedule cycle 1",
            "PUT",
            &format!("/epro/records/{rec}/crf"),
            Some(&nurse),
            Some(json!({
                "alias": "陈阿姨",
                "demographics": { "sex": "female", "age": 58, "education": "高中" },
                "clinical": { "tumorType": "乳腺癌", "regimen": "AC-T" },
                "cycles": [{ "cycle_no": 1, "infusion_date": "2026-11-28", "outcome": { "plannedDose": "100", "actualDose": "90" } }]
            })),
        )
        .await;
    assert_eq!(detail["cycles"][0]["rdi"], 0.9);
    assert_eq!(detail["completeness"]["demographics"], 38);

    let home = c
        .ok("home with T1 due", "GET", "/home", Some(&chen), None)
        .await;
    assert_eq!(
        home["care"][0]["action"]["label"],
        "完成第 1 周期 T1 症状评估"
    );
    assert_eq!(home["care"][0]["action"]["status"], "due");
    let diary = c
        .ok(
            "diary with T1 due",
            "GET",
            &format!("/epro/records/{rec}/diary"),
            Some(&chen),
            None,
        )
        .await;
    let statuses: Vec<&str> = diary["cycles"][0]["visits"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v["status"].as_str().unwrap())
        .collect();
    assert_eq!(statuses, ["overdue", "due", "upcoming"]);
    assert_eq!(diary["pending"]["visit_label"], "T1");
    let key = diary["pending"]["draft_key"].as_str().unwrap().to_string();

    // Drafts autosave per account.
    c.ok(
        "save draft",
        "PUT",
        &format!("/epro/drafts/{key}"),
        Some(&chen),
        Some(json!({ "index": 3, "responses": { "s1": 8 } })),
    )
    .await;
    let d = c
        .ok(
            "load draft",
            "GET",
            &format!("/epro/drafts/{key}"),
            Some(&chen),
            None,
        )
        .await;
    assert_eq!(d["data"]["index"], 3);
    let other = c
        .ok(
            "other account sees no draft",
            "GET",
            &format!("/epro/drafts/{key}"),
            Some(&nurse),
            None,
        )
        .await;
    assert!(other.is_null());

    // 0 is an answer; null is a skipped item. Means need a complete domain.
    let mut t1 = all(0);
    t1["s1"] = json!(8);
    t1["s3"] = json!(4);
    t1["i2"] = Value::Null;
    let submit = |r: Value, client: &str, at: &str| json!({ "cycle_no": 1, "visit_label": "T1", "responses": r, "completed_at": at, "client_id": client, "duration_sec": 212.4 });
    c.err(
        "out-of-range answer",
        "POST",
        &format!("/epro/records/{rec}/submissions"),
        Some(&chen),
        Some(submit(json!({ "s1": 11 }), "c0", "2026-12-01T08:59:00Z")),
        400,
        "invalid_responses",
    )
    .await;
    c.err(
        "completed in the future",
        "POST",
        &format!("/epro/records/{rec}/submissions"),
        Some(&chen),
        Some(submit(all(1), "c0", "2026-12-01T10:30:00Z")),
        400,
        "invalid_completed_at",
    )
    .await;
    c.err("unknown cycle", "POST", &format!("/epro/records/{rec}/submissions"), Some(&chen), Some(json!({ "cycle_no": 2, "visit_label": "T1", "responses": all(1), "completed_at": "2026-12-01T08:00:00Z" })), 400, "invalid_cycle").await;
    let res = c
        .ok(
            "patient submits T1",
            "POST",
            &format!("/epro/records/{rec}/submissions"),
            Some(&chen),
            Some(submit(t1.clone(), "phone-1", "2026-12-01T08:55:00+08:00")),
        )
        .await;
    let t1_id = res["submission"]["id"].as_str().unwrap().to_string();
    assert_eq!(res["submission"]["mode"], "electronic");
    assert_eq!(res["submission"]["filler"], "self");
    assert_eq!(res["submission"]["alert"], "high");
    assert_eq!(res["submission"]["symptom_mean"], 0.92);
    assert!(res["submission"]["interference_mean"].is_null());
    assert_eq!(res["submission"]["answered"], 18);
    assert_eq!(res["submission"]["in_window"], true);
    assert!(res["safety"].as_str().unwrap().contains("急诊"));
    let gone = c
        .ok(
            "draft cleared on submit",
            "GET",
            &format!("/epro/drafts/{key}"),
            Some(&chen),
            None,
        )
        .await;
    assert!(gone.is_null());
    let dup = c
        .ok(
            "retry with same client id",
            "POST",
            &format!("/epro/records/{rec}/submissions"),
            Some(&chen),
            Some(submit(t1.clone(), "phone-1", "2026-12-01T08:55:00+08:00")),
        )
        .await;
    assert_eq!(dup["duplicate"], true);
    assert_eq!(dup["submission"]["id"], t1_id.as_str());
    c.err(
        "second submit for T1",
        "POST",
        &format!("/epro/records/{rec}/submissions"),
        Some(&chen),
        Some(submit(all(1), "phone-2", "2026-12-01T09:00:00+08:00")),
        409,
        "already_submitted",
    )
    .await;

    // Staff enter the overdue T0 from paper; electronic is the patient's own channel.
    let t0 = |mode: &str| json!({ "cycle_no": 1, "visit_label": "T0", "responses": all(2), "completed_at": "2026-11-28T07:30:00+08:00", "mode": mode, "filler": "self" });
    c.err(
        "staff cannot claim electronic",
        "POST",
        &format!("/epro/records/{rec}/submissions"),
        Some(&nurse),
        Some(t0("electronic")),
        400,
        "invalid_mode",
    )
    .await;
    let paper = c
        .ok(
            "nurse enters paper T0",
            "POST",
            &format!("/epro/records/{rec}/submissions"),
            Some(&nurse),
            Some(t0("paper")),
        )
        .await;
    let t0_id = paper["submission"]["id"].as_str().unwrap().to_string();
    assert_eq!(paper["submission"]["alert"], "none");
    assert_eq!(paper["submission"]["day_offset"], 0);

    // Patients see only their own record; researchers read de-identified data only.
    let (wang, _) = enrol(
        &mut c,
        &nurse,
        &admin,
        "patient_wang",
        "王芳",
        "13900002222",
    )
    .await;
    c.err(
        "other patient cannot read",
        "GET",
        &format!("/epro/records/{rec}/diary"),
        Some(&wang),
        None,
        404,
        "not_found",
    )
    .await;
    c.err(
        "other patient cannot submit",
        "POST",
        &format!("/epro/records/{rec}/submissions"),
        Some(&wang),
        Some(submit(all(1), "x", "2026-12-01T08:00:00Z")),
        404,
        "not_found",
    )
    .await;
    c.err(
        "patient cannot open staff detail",
        "GET",
        &format!("/epro/records/{rec}"),
        Some(&chen),
        None,
        403,
        "forbidden",
    )
    .await;
    let cohort = c
        .ok(
            "cohort (nurse)",
            "GET",
            "/epro/projects/prj_cyy_epro/cohort",
            Some(&nurse),
            None,
        )
        .await;
    assert_eq!(cohort["rows"][0]["code"], "DEMO-001");
    assert_eq!(cohort["rows"][0]["name"], "陈梅");
    assert_eq!(cohort["rows"][0]["open_alerts"], 1);
    let rc = c
        .ok(
            "cohort (researcher)",
            "GET",
            "/epro/projects/prj_cyy_epro/cohort",
            Some(&research),
            None,
        )
        .await;
    assert_eq!(rc["deidentified"], true);
    assert!(rc["rows"][0]["name"].is_null() && rc["rows"][0]["record_no"].is_null());
    c.err(
        "researcher cannot submit",
        "POST",
        &format!("/epro/records/{rec}/submissions"),
        Some(&research),
        Some(t0("phone")),
        403,
        "forbidden",
    )
    .await;
    c.err(
        "researcher cannot read a diary",
        "GET",
        &format!("/epro/records/{rec}/diary"),
        Some(&research),
        None,
        403,
        "forbidden",
    )
    .await;
    c.err(
        "researcher cannot open detail",
        "GET",
        &format!("/epro/records/{rec}"),
        Some(&research),
        None,
        403,
        "forbidden",
    )
    .await;
    c.err(
        "researcher cannot set a PIN",
        "PUT",
        "/epro/me/pin",
        Some(&research),
        Some(json!({ "new_pin": "123456" })),
        403,
        "forbidden",
    )
    .await;

    // Revisions need a reason and the signature PIN; the original stays and verification is voided.
    let rev = |pin: &str, reason: &str| json!({ "responses": { "s1": 6, "s3": 4, "s2": 0, "s4": 0, "s5": 0, "s6": 0, "s7": 0, "s8": 0, "s9": 0, "s10": 0, "s11": 0, "s12": 0, "s13": 0, "i1": 0, "i2": null, "i3": 0, "i4": 0, "i5": 0, "i6": 0 }, "reason": reason, "signature_pin": pin });
    c.err(
        "revise before a PIN exists",
        "POST",
        &format!("/epro/submissions/{t1_id}/revise"),
        Some(&nurse),
        Some(rev("111111", "电话核实")),
        403,
        "pin_not_set",
    )
    .await;
    c.err(
        "PIN must be 6 digits",
        "PUT",
        "/epro/me/pin",
        Some(&nurse),
        Some(json!({ "new_pin": "12ab" })),
        400,
        "bad_pin",
    )
    .await;
    c.ok(
        "nurse sets PIN",
        "PUT",
        "/epro/me/pin",
        Some(&nurse),
        Some(json!({ "new_pin": "246810" })),
    )
    .await;
    c.err(
        "change PIN needs the current one",
        "PUT",
        "/epro/me/pin",
        Some(&nurse),
        Some(json!({ "current_pin": "000000", "new_pin": "135790" })),
        403,
        "wrong_pin",
    )
    .await;
    c.err(
        "revise needs a reason",
        "POST",
        &format!("/epro/submissions/{t1_id}/revise"),
        Some(&nurse),
        Some(rev("246810", " ")),
        400,
        "reason_required",
    )
    .await;
    c.err(
        "revise with wrong PIN",
        "POST",
        &format!("/epro/submissions/{t1_id}/revise"),
        Some(&nurse),
        Some(rev("135790", "电话核实")),
        403,
        "wrong_pin",
    )
    .await;
    c.err(
        "revise without changes",
        "POST",
        &format!("/epro/submissions/{t1_id}/revise"),
        Some(&nurse),
        Some(json!({ "responses": t1, "reason": "核对", "signature_pin": "246810" })),
        400,
        "no_changes",
    )
    .await;
    let changed = c
        .ok(
            "revise T1",
            "POST",
            &format!("/epro/submissions/{t1_id}/revise"),
            Some(&nurse),
            Some(rev("246810", "患者电话确认疼痛为 6 分")),
        )
        .await;
    assert_eq!(
        changed["changes"],
        json!([{ "item": "s1", "from": 8, "to": 6 }])
    );

    // Double entry: never by the person who entered or last edited.
    c.err(
        "verify own entry",
        "POST",
        &format!("/epro/submissions/{t0_id}/verify"),
        Some(&nurse),
        Some(json!({ "responses": all(2) })),
        403,
        "same_person",
    )
    .await;
    let miss = c
        .ok(
            "verify mismatch",
            "POST",
            &format!("/epro/submissions/{t0_id}/verify"),
            Some(&admin),
            Some(json!({ "responses": all(3) })),
        )
        .await;
    assert_eq!(miss["verified"], false);
    assert_eq!(miss["mismatches"].as_array().unwrap().len(), 19);
    let ok = c
        .ok(
            "verify match",
            "POST",
            &format!("/epro/submissions/{t0_id}/verify"),
            Some(&admin),
            Some(json!({ "responses": all(2) })),
        )
        .await;
    assert_eq!(ok["verified"], true);
    let mut t0_fixed = all(2);
    t0_fixed["s13"] = json!(5);
    c.ok(
        "revise verified T0",
        "POST",
        &format!("/epro/submissions/{t0_id}/revise"),
        Some(&nurse),
        Some(json!({ "responses": t0_fixed, "reason": "抄录错误", "signature_pin": "246810" })),
    )
    .await;

    // Alert handling, contacts and missed visits.
    c.err(
        "unknown action",
        "POST",
        &format!("/epro/submissions/{t1_id}/actions"),
        Some(&nurse),
        Some(json!({ "type": "ignore" })),
        400,
        "invalid_action",
    )
    .await;
    c.ok("handle T1 alert", "POST", &format!("/epro/submissions/{t1_id}/actions"), Some(&nurse), Some(json!({ "type": "teleConsult", "notes": "电话随访，建议止痛药按时服用", "follow_up": true }))).await;
    c.ok(
        "log a contact",
        "POST",
        &format!("/epro/records/{rec}/contacts"),
        Some(&nurse),
        Some(json!({ "cycle_no": 1, "visit_label": "T2", "channel": "push_am", "reached": false })),
    )
    .await;
    c.err(
        "missed needs a reason",
        "POST",
        &format!("/epro/records/{rec}/missed"),
        Some(&nurse),
        Some(json!({ "cycle_no": 1, "visit_label": "T2" })),
        400,
        "reason_required",
    )
    .await;
    c.err(
        "cannot mark a done visit missed",
        "POST",
        &format!("/epro/records/{rec}/missed"),
        Some(&nurse),
        Some(json!({ "cycle_no": 1, "visit_label": "T1", "reason": "x" })),
        409,
        "already_submitted",
    )
    .await;
    c.ok(
        "mark T2 missed",
        "POST",
        &format!("/epro/records/{rec}/missed"),
        Some(&nurse),
        Some(json!({ "cycle_no": 1, "visit_label": "T2", "reason": "住院，无法填写" })),
    )
    .await;
    c.err(
        "cycle with data cannot go",
        "PUT",
        &format!("/epro/records/{rec}/crf"),
        Some(&nurse),
        Some(json!({ "cycles": [{ "cycle_no": 2, "infusion_date": "2026-12-19" }] })),
        409,
        "cycle_has_data",
    )
    .await;
    c.ok("add cycle 2", "PUT", &format!("/epro/records/{rec}/crf"), Some(&nurse), Some(json!({ "cycles": [{ "cycle_no": 1, "infusion_date": "2026-11-28", "outcome": { "plannedDose": "100", "actualDose": "90" } }, { "cycle_no": 2, "infusion_date": "2026-12-19" }] }))).await;
    let detail = c
        .ok(
            "participant detail",
            "GET",
            &format!("/epro/records/{rec}"),
            Some(&nurse),
            None,
        )
        .await;
    let subs = detail["submissions"].as_array().unwrap();
    let t1d = subs.iter().find(|s| s["id"] == t1_id.as_str()).unwrap();
    assert_eq!(t1d["original"]["s1"], 8);
    assert_eq!(t1d["responses"]["s1"], 6);
    assert_eq!(t1d["revised"], true);
    assert_eq!(t1d["actions"][0]["type"], "teleConsult");
    let t0d = subs.iter().find(|s| s["id"] == t0_id.as_str()).unwrap();
    assert_eq!(t0d["verified"], false, "revision voids verification");
    assert_eq!(
        detail["diary"]["cycles"][0]["visits"][2]["status"],
        "missed"
    );
    assert_eq!(detail["diary"]["cycles"][0]["visits"][2]["contacts"], 1);
    // The corrected T0 now has a symptom at 5: a medium alert that also needs an action.
    c.ok(
        "handle T0 alert",
        "POST",
        &format!("/epro/submissions/{t0_id}/actions"),
        Some(&nurse),
        Some(json!({ "type": "adviceOnly", "notes": "麻木感 5 分，已告知观察" })),
    )
    .await;
    let cohort = c
        .ok(
            "cohort after handling",
            "GET",
            "/epro/projects/prj_cyy_epro/cohort",
            Some(&nurse),
            None,
        )
        .await;
    assert_eq!(
        cohort["rows"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["code"] == "DEMO-001")
            .unwrap()["open_alerts"],
        0
    );
    let home = c
        .ok("home with next visit", "GET", "/home", Some(&chen), None)
        .await;
    assert_eq!(
        home["care"][0]["action"]["label"],
        "下次症状评估：2026-12-18（第 2 周期 T0）"
    );

    // Hide is admin-only, needs a reason, filters everywhere and is reversible.
    c.err(
        "nurse cannot hide",
        "POST",
        &format!("/epro/records/{rec}/hide"),
        Some(&nurse),
        Some(json!({ "reason": "测试" })),
        403,
        "forbidden",
    )
    .await;
    c.err(
        "hide needs a reason",
        "POST",
        &format!("/epro/records/{rec}/hide"),
        Some(&admin),
        Some(json!({})),
        400,
        "reason_required",
    )
    .await;
    c.ok(
        "admin hides",
        "POST",
        &format!("/epro/records/{rec}/hide"),
        Some(&admin),
        Some(json!({ "reason": "重复建档，待核实" })),
    )
    .await;
    c.err(
        "hidden: patient",
        "GET",
        &format!("/epro/records/{rec}/diary"),
        Some(&chen),
        None,
        404,
        "not_found",
    )
    .await;
    c.err(
        "hidden: nurse",
        "GET",
        &format!("/epro/records/{rec}"),
        Some(&nurse),
        None,
        404,
        "not_found",
    )
    .await;
    let nc = c
        .ok(
            "cohort without hidden (nurse)",
            "GET",
            "/epro/projects/prj_cyy_epro/cohort",
            Some(&nurse),
            None,
        )
        .await;
    assert_eq!(nc["rows"].as_array().unwrap().len(), 1);
    assert!(nc["hidden"].as_array().unwrap().is_empty());
    let ac = c
        .ok(
            "cohort with hidden list (admin)",
            "GET",
            "/epro/projects/prj_cyy_epro/cohort",
            Some(&admin),
            None,
        )
        .await;
    assert_eq!(ac["hidden"][0]["code"], "DEMO-001");
    let ex = c
        .ok(
            "export while hidden",
            "GET",
            "/epro/projects/prj_cyy_epro/export",
            Some(&research),
            None,
        )
        .await;
    assert!(ex["rows"].as_array().unwrap().is_empty());
    c.ok(
        "admin restores",
        "POST",
        &format!("/epro/records/{rec}/restore"),
        Some(&admin),
        Some(json!({ "reason": "核实为同一人，恢复" })),
    )
    .await;

    // Real enrolment stays closed until licence, consent, ethics and checklist are all in place.
    c.ok(
        "admin sets PIN",
        "PUT",
        "/epro/me/pin",
        Some(&admin),
        Some(json!({ "new_pin": "975310" })),
    )
    .await;
    c.err(
        "nurse cannot change config",
        "PUT",
        "/epro/projects/prj_cyy_epro/config",
        Some(&nurse),
        Some(json!({ "consent_version": "v1", "signature_pin": "246810" })),
        403,
        "forbidden",
    )
    .await;
    c.err(
        "open real enrolment too early",
        "POST",
        "/epro/projects/prj_cyy_epro/real-enrollment",
        Some(&admin),
        Some(json!({ "enabled": true, "signature_pin": "975310" })),
        409,
        "preconditions_not_met",
    )
    .await;
    c.ok(
        "admin updates config",
        "PUT",
        "/epro/projects/prj_cyy_epro/config",
        Some(&admin),
        Some(json!({ "consent_version": "ICF v1.1 2026-11-20", "ethics_approval_no": "RH-IRB-2026-088", "ethics_approval_date": "2026-11-15", "instrument_version": "MDASI-C licensed v1", "instrument_licensed": true, "signature_pin": "975310" })),
    )
    .await;
    let keys = ins["checklist"].as_array().unwrap().clone();
    let mut cfg = Value::Null;
    for k in &keys {
        cfg = c
            .ok(
                &format!("tick {}", k.as_str().unwrap()),
                "POST",
                "/epro/projects/prj_cyy_epro/checklist",
                Some(&admin),
                Some(json!({ "key": k, "done": true })),
            )
            .await;
    }
    assert!(cfg["missing_preconditions"].as_array().unwrap().is_empty());
    let rcfg = c
        .ok(
            "researcher reads config",
            "GET",
            "/epro/projects/prj_cyy_epro/config",
            Some(&research),
            None,
        )
        .await;
    assert_eq!(rcfg["can_edit"], false);
    c.ok(
        "open real enrolment",
        "POST",
        "/epro/projects/prj_cyy_epro/real-enrollment",
        Some(&admin),
        Some(json!({ "enabled": true, "signature_pin": "975310" })),
    )
    .await;
    let (li, li_rec) = enrol(&mut c, &nurse, &admin, "patient_li", "李娟", "13900003333").await;
    let d = c
        .ok(
            "real participant diary",
            "GET",
            &format!("/epro/records/{li_rec}/diary"),
            Some(&li),
            None,
        )
        .await;
    assert_eq!(d["code"], "C194-001");
    assert_eq!(d["synthetic"], false);

    // Withdrawal stops further entries and the home call to action.
    c.err(
        "withdraw needs a reason",
        "PUT",
        &format!("/epro/records/{rec}/crf"),
        Some(&nurse),
        Some(json!({ "withdraw": true })),
        400,
        "reason_required",
    )
    .await;
    c.ok(
        "withdraw 陈梅",
        "PUT",
        &format!("/epro/records/{rec}/crf"),
        Some(&nurse),
        Some(json!({ "withdraw": true, "withdraw_reason": "患者本人要求退出" })),
    )
    .await;
    c.err("withdrawn cannot submit", "POST", &format!("/epro/records/{rec}/submissions"), Some(&chen), Some(json!({ "cycle_no": 2, "visit_label": "T0", "responses": all(1), "completed_at": "2026-12-01T08:00:00Z" })), 409, "withdrawn").await;
    let home = c
        .ok("home after withdrawal", "GET", "/home", Some(&chen), None)
        .await;
    assert!(home["care"][0]["action"].is_null());

    let ex = c
        .ok(
            "export",
            "GET",
            "/epro/projects/prj_cyy_epro/export",
            Some(&research),
            None,
        )
        .await;
    assert_eq!(ex["rows"].as_array().unwrap().len(), 2);
    let cols: Vec<&str> = ex["columns"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap())
        .collect();
    assert!(
        !cols
            .iter()
            .any(|c| c.contains("name") || c.contains("phone"))
    );
    let _ = wang;

    golden(&c, "epro.json", "api/tests/epro.rs");
}

#[tokio::test]
async fn pin_locks_after_five_wrong_tries() {
    let mut c = Client::new();
    let nurse = c.login("nurse_xu").await;
    c.ok(
        "set",
        "PUT",
        "/epro/me/pin",
        Some(&nurse),
        Some(json!({ "new_pin": "246810" })),
    )
    .await;
    for i in 0..5 {
        c.err(
            &format!("wrong {i}"),
            "PUT",
            "/epro/me/pin",
            Some(&nurse),
            Some(json!({ "current_pin": "000000", "new_pin": "111111" })),
            403,
            "wrong_pin",
        )
        .await;
    }
    c.err(
        "locked even with the right PIN",
        "PUT",
        "/epro/me/pin",
        Some(&nurse),
        Some(json!({ "current_pin": "246810", "new_pin": "111111" })),
        423,
        "pin_locked",
    )
    .await;
}

#[tokio::test]
async fn submissions_and_revisions_are_immutable() {
    let core = Core::deterministic(db::open_memory().unwrap(), datetime!(2026-12-01 09:00 UTC));
    seed::seed_demo(&core).unwrap();
    // Rows only exist through the flow; the triggers are checked on real rows here.
    core.conn
        .execute_batch(
            "INSERT INTO accounts (id, login_key, display_name, created_at) VALUES ('a','k','n','t');
             INSERT INTO persons (id, account_id, relation, created_at) VALUES ('p','a','self','t');
             INSERT INTO invitations (id, token_hash, project_id, channel, created_by, expires_at, created_at) VALUES ('i','h','prj_cyy_epro','card','a','t','t');
             INSERT INTO enrollment_requests (id, project_id, invitation_id, account_id, person_id, intake, status, created_at) VALUES ('q','prj_cyy_epro','i','a','p','{}','approved','t');
             INSERT INTO patient_records (id, project_id, person_id, record_no, request_id, intake, created_at) VALUES ('r','prj_cyy_epro','p','X','q','{}','t');
             INSERT INTO epro_participants (record_id, project_id, code, synthetic, consent_at, created_at) VALUES ('r','prj_cyy_epro','DEMO-009',1,'t','t');
             INSERT INTO epro_submissions (id, record_id, cycle_no, visit_label, completed_at, entered_at, entered_by, mode, filler, instrument_version, instrument_language, alert_rule_version, responses)
               VALUES ('s','r',1,'T0','t','t','a','paper','self','v','zh','a','{}');
             INSERT INTO epro_revisions (id, submission_id, responses, reason, edited_by, edited_at) VALUES ('v','s','{}','x','a','t');",
        )
        .unwrap();
    assert!(
        core.conn
            .execute("UPDATE epro_submissions SET responses = '{\"s1\":1}'", [])
            .is_err()
    );
    assert!(
        core.conn
            .execute("DELETE FROM epro_submissions", [])
            .is_err()
    );
    assert!(
        core.conn
            .execute("UPDATE epro_revisions SET reason = 'y'", [])
            .is_err()
    );
    assert!(core.conn.execute("DELETE FROM epro_revisions", []).is_err());
    assert!(
        core.conn
            .execute("DELETE FROM epro_participants", [])
            .is_err()
    );
}

#[test]
fn v1_database_gains_the_researcher_role() {
    let dir = std::env::temp_dir().join(format!("cc-migrate-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("v1.db");
    let _ = std::fs::remove_file(&path);
    {
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE accounts (id TEXT PRIMARY KEY, login_key TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL, theme TEXT NOT NULL DEFAULT 'companion', created_at TEXT NOT NULL);
             CREATE TABLE memberships (
               account_id TEXT NOT NULL REFERENCES accounts(id),
               scope_kind TEXT NOT NULL CHECK (scope_kind IN ('org','project')),
               scope_id TEXT NOT NULL,
               role TEXT NOT NULL CHECK (role IN ('org_admin','project_admin','staff')),
               created_at TEXT NOT NULL,
               PRIMARY KEY (account_id, scope_kind, scope_id, role));
             INSERT INTO accounts VALUES ('a','k','n','companion','t');
             INSERT INTO memberships VALUES ('a','org','o','org_admin','t');",
        )
        .unwrap();
        assert!(
            conn.execute(
                "INSERT INTO memberships VALUES ('a','project','p','researcher','t')",
                []
            )
            .is_err()
        );
    }
    let conn = db::open(&path).unwrap();
    let kept: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memberships WHERE role = 'org_admin'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(kept, 1);
    conn.execute(
        "INSERT INTO memberships VALUES ('a','project','p','researcher','t')",
        [],
    )
    .unwrap();
    let v: String = conn
        .query_row(
            "SELECT value FROM meta WHERE key = 'schema_version'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(v, db::SCHEMA_VERSION.to_string());
    drop(conn);
    let _ = std::fs::remove_dir_all(&dir);
}
