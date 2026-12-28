//! Generic scheduling: resources, hours, closures, services and practitioner hours set up by
//! the department admin, the month calendar, and patients booking and cancelling themselves.
//! Uses the invented 冠美口腔 dental demo; the clock starts at 08:00 Beijing time on 2026-12-02,
//! a Wednesday.

mod common;
use careconnect_api::seed;
use common::{Client, golden};
use serde_json::{Value, json};
use time::Duration;

const P: &str = "prj_gm_dental";
const REC: &str = "rec_demo_p01";

fn client() -> Client {
    Client::with(|core| {
        core.advance_clock(Duration::hours(15));
        seed::seed_clinic_demo(core).unwrap();
        // Let the demo patient 陈安然 sign in through the development login.
        core.conn
            .execute(
                "UPDATE accounts SET login_key = 'dev:patient_p01' WHERE id = 'acc_demo_p01'",
                [],
            )
            .unwrap();
    })
}

fn find<'a>(list: &'a Value, key: &str, value: &str) -> &'a Value {
    list.as_array()
        .unwrap()
        .iter()
        .find(|x| x[key] == value)
        .unwrap_or_else(|| panic!("no {key} = {value}"))
}

#[tokio::test]
async fn scheduling_and_self_booking() {
    let mut c = client();
    let admin = c.login("admin_gm").await;
    let lin = c.login("doctor_lin").await;
    let patient = c.login("patient_p01").await;
    let stranger = c.login("someone_else").await;

    // ---- defaults from the template ----
    let sched = c
        .ok(
            "schedule with template defaults",
            "GET",
            &format!("/clinic/projects/{P}/schedule"),
            Some(&lin),
            None,
        )
        .await;
    assert_eq!(sched["resources"].as_array().unwrap().len(), 4);
    assert_eq!(sched["resources"][0]["kind_label"], "椅位");
    assert_eq!(sched["hours"].as_array().unwrap().len(), 14);
    let clean = find(&sched["services"], "name", "洁牙").clone();
    assert_eq!(
        (
            clean["minutes"].as_i64(),
            clean["patient_bookable"].as_bool()
        ),
        (Some(60), Some(true))
    );
    let filling = find(&sched["services"], "name", "补牙").clone();
    assert_eq!(filling["patient_bookable"], false);
    assert!(
        sched["practitioners"]
            .as_array()
            .unwrap()
            .iter()
            .all(|p| p["follows_project"] == true)
    );

    // ---- admin setup ----
    c.err(
        "a doctor cannot change hours",
        "PUT",
        &format!("/clinic/projects/{P}/schedule/hours"),
        Some(&lin),
        Some(json!({ "hours": [] })),
        403,
        "forbidden",
    )
    .await;
    c.err(
        "overlapping windows",
        "PUT",
        &format!("/clinic/projects/{P}/schedule/hours"),
        Some(&admin),
        Some(json!({ "hours": [
            { "weekday": 1, "opens": "09:00", "closes": "12:00" },
            { "weekday": 1, "opens": "11:00", "closes": "13:00" }
        ] })),
        400,
        "bad_hours",
    )
    .await;
    // Monday to Saturday, Saturday mornings only; Sunday closed.
    let mut hours = Vec::new();
    for w in 1..=5 {
        hours.push(json!({ "weekday": w, "opens": "09:00", "closes": "12:00" }));
        hours.push(json!({ "weekday": w, "opens": "13:30", "closes": "18:00" }));
    }
    hours.push(json!({ "weekday": 6, "opens": "09:00", "closes": "12:00" }));
    let sched = c
        .ok(
            "set opening hours",
            "PUT",
            &format!("/clinic/projects/{P}/schedule/hours"),
            Some(&admin),
            Some(json!({ "hours": hours })),
        )
        .await;
    assert_eq!(sched["hours"].as_array().unwrap().len(), 11);

    let sched = c
        .ok(
            "add an X-ray device",
            "POST",
            &format!("/clinic/projects/{P}/resources"),
            Some(&admin),
            Some(json!({ "kind": "device", "name": "CBCT 1" })),
        )
        .await;
    let cbct = find(&sched["resources"], "name", "CBCT 1")["id"]
        .as_str()
        .unwrap()
        .to_string();
    c.err(
        "same name twice",
        "POST",
        &format!("/clinic/projects/{P}/resources"),
        Some(&admin),
        Some(json!({ "kind": "chair", "name": "椅位 1" })),
        409,
        "duplicate",
    )
    .await;
    let chair4 = sched["resources"][3]["id"].as_str().unwrap().to_string();
    let sched = c
        .ok(
            "chair 4 out of service",
            "PUT",
            &format!("/clinic/resources/{chair4}"),
            Some(&admin),
            Some(json!({ "active": false })),
        )
        .await;
    assert_eq!(find(&sched["resources"], "id", &chair4)["active"], false);

    let sched = c
        .ok(
            "add a CBCT service",
            "POST",
            &format!("/clinic/projects/{P}/services"),
            Some(&admin),
            Some(json!({ "name": "CBCT 拍片", "minutes": 15, "resource_kind": "device", "patient_bookable": false })),
        )
        .await;
    assert!(find(&sched["services"], "name", "CBCT 拍片")["id"].is_string());
    c.err(
        "length not a multiple of five",
        "POST",
        &format!("/clinic/projects/{P}/services"),
        Some(&admin),
        Some(json!({ "name": "快速检查", "minutes": 12, "resource_kind": "chair" })),
        400,
        "bad_service",
    )
    .await;
    let check = find(&sched["services"], "name", "初诊检查")["id"]
        .as_str()
        .unwrap()
        .to_string();
    c.ok(
        "check-up now takes 40 minutes",
        "PUT",
        &format!("/clinic/services/{check}"),
        Some(&admin),
        Some(json!({ "minutes": 40 })),
    )
    .await;

    // 林医生 works afternoons only on Thursdays.
    let sched = c
        .ok(
            "practitioner hours",
            "PUT",
            &format!("/clinic/projects/{P}/practitioners/pr_lin/hours"),
            Some(&admin),
            Some(json!({ "hours": [{ "weekday": 4, "opens": "13:30", "closes": "18:00" }] })),
        )
        .await;
    assert_eq!(
        find(&sched["practitioners"], "practitioner_id", "pr_lin")["follows_project"],
        false
    );

    let sched = c
        .ok(
            "closures",
            "PUT",
            &format!("/clinic/projects/{P}/schedule/closures"),
            Some(&admin),
            Some(json!({ "closures": [{ "day": "2026-12-05", "reason": "设备检修" }] })),
        )
        .await;
    assert_eq!(sched["closures"][0]["reason"], "设备检修");
    c.err(
        "a closure in the past",
        "PUT",
        &format!("/clinic/projects/{P}/schedule/closures"),
        Some(&admin),
        Some(json!({ "closures": [{ "day": "2026-11-30" }] })),
        400,
        "bad_closures",
    )
    .await;

    // ---- month calendar ----
    let month = c
        .ok(
            "month calendar",
            "GET",
            &format!("/clinic/projects/{P}/calendar?month=2026-12"),
            Some(&lin),
            None,
        )
        .await;
    let days = month["days"].as_array().unwrap();
    assert_eq!(days.len(), 31);
    let sat = find(&month["days"], "day", "2026-12-05");
    assert_eq!(sat["closed"], "设备检修");
    let sun = find(&month["days"], "day", "2026-12-06");
    assert_eq!(sun["capacity_minutes"], 0);
    let wed = find(&month["days"], "day", "2026-12-02");
    // 7.5 hours open × 4 active resources (3 chairs + CBCT).
    assert_eq!(wed["capacity_minutes"], 450 * 4);
    assert!(wed["booked_minutes"].as_i64().unwrap() > 0);

    // ---- the patient books ----
    c.err(
        "someone else's record",
        "GET",
        &format!("/booking/records/{REC}"),
        Some(&stranger),
        None,
        403,
        "forbidden",
    )
    .await;
    let booking = c
        .ok(
            "patient booking page",
            "GET",
            &format!("/booking/records/{REC}"),
            Some(&patient),
            None,
        )
        .await;
    assert_eq!(booking["person_name"], "陈安然");
    assert!(
        booking["services"]
            .as_array()
            .unwrap()
            .iter()
            .all(|s| s["patient_bookable"] == true)
    );
    assert!(
        booking["services"]
            .as_array()
            .unwrap()
            .iter()
            .all(|s| s["name"] != "补牙")
    );
    c.err(
        "a service only staff may book",
        "GET",
        &format!(
            "/booking/records/{REC}/slots?service={}",
            filling["id"].as_str().unwrap()
        ),
        Some(&patient),
        None,
        400,
        "bad_service",
    )
    .await;
    let clean_id = clean["id"].as_str().unwrap();
    let slots = c
        .ok(
            "free times for 洁牙",
            "GET",
            &format!("/booking/records/{REC}/slots?service={clean_id}&days=7"),
            Some(&patient),
            None,
        )
        .await;
    let days = slots["days"].as_array().unwrap();
    assert_eq!(days.len(), 7);
    // Today: nothing before 10:00 (two hours' notice from 08:00).
    let today = &days[0];
    assert_eq!(today["day"], "2026-12-02");
    assert!(
        today["slots"]
            .as_array()
            .unwrap()
            .iter()
            .all(|t| t.as_str().unwrap() >= "10:00")
    );
    assert_eq!(
        find(&slots["days"], "day", "2026-12-05")["closed"],
        "设备检修"
    );
    assert_eq!(
        find(&slots["days"], "day", "2026-12-06")["slots"],
        json!([])
    );
    // A 60-minute visit cannot start at 11:30 when the morning ends at 12:00.
    let fri = find(&slots["days"], "day", "2026-12-04");
    let fri_slots: Vec<&str> = fri["slots"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t.as_str().unwrap())
        .collect();
    assert!(fri_slots.contains(&"09:00") && fri_slots.contains(&"11:00"));
    assert!(!fri_slots.contains(&"11:30") && !fri_slots.contains(&"12:00"));

    // Only 林医生's Thursday afternoons.
    let lin_slots = c
        .ok(
            "free times with 林医生",
            "GET",
            &format!("/booking/records/{REC}/slots?service={clean_id}&practitioner=pr_lin&days=7"),
            Some(&patient),
            None,
        )
        .await;
    for d in lin_slots["days"].as_array().unwrap() {
        let s = d["slots"].as_array().unwrap();
        if d["day"] == "2026-12-03" {
            assert!(!s.is_empty());
            assert!(s.iter().all(|t| t.as_str().unwrap() >= "13:30"));
        } else {
            assert!(s.is_empty(), "{} should be empty", d["day"]);
        }
    }

    c.err(
        "too soon",
        "POST",
        &format!("/booking/records/{REC}/appointments"),
        Some(&patient),
        Some(json!({ "service_id": clean_id, "starts_at": "2026-12-02T09:00" })),
        400,
        "too_soon",
    )
    .await;
    c.err(
        "too far ahead",
        "POST",
        &format!("/booking/records/{REC}/appointments"),
        Some(&patient),
        Some(json!({ "service_id": clean_id, "starts_at": "2026-12-20T09:00" })),
        400,
        "too_far",
    )
    .await;
    c.err(
        "a closed day",
        "POST",
        &format!("/booking/records/{REC}/appointments"),
        Some(&patient),
        Some(json!({ "service_id": clean_id, "starts_at": "2026-12-05T09:00" })),
        409,
        "slot_taken",
    )
    .await;
    let mine = c
        .ok(
            "book 洁牙 on Friday at 9",
            "POST",
            &format!("/booking/records/{REC}/appointments"),
            Some(&patient),
            Some(json!({ "service_id": clean_id, "starts_at": "2026-12-04T09:00", "note": "上次洗牙有点敏感" })),
        )
        .await;
    assert_eq!(
        (
            mine["kind"].as_str(),
            mine["minutes"].as_i64(),
            mine["source"].as_str(),
            mine["can_cancel"].as_bool()
        ),
        (Some("洁牙"), Some(60), Some("patient"), Some(true))
    );
    // It shows on the staff day view, on a chair, and as the next visit on the patient's home.
    let fri_view = c
        .ok(
            "staff see it on Friday",
            "GET",
            &format!("/clinic/projects/{P}/day?day=2026-12-04"),
            Some(&lin),
            None,
        )
        .await;
    let a = find(
        &fri_view["appointments"],
        "id",
        mine["id"].as_str().unwrap(),
    );
    assert_eq!(a["source"], "patient");
    assert!(a["resource"].as_str().unwrap().starts_with("椅位"));
    let home = c
        .ok("patient home", "GET", "/home", Some(&patient), None)
        .await;
    let entry = home["care"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["record"]["id"] == REC)
        .unwrap();
    assert_eq!(entry["next_appointment"]["id"], mine["id"]);

    // Three chairs at Friday 9:00: two more bookings fill them, the fourth finds none.
    for (i, rec) in ["rec_demo_p02", "rec_demo_p03"].iter().enumerate() {
        let r = c
            .ok(
                &format!("staff fill chair {}", i + 2),
                "POST",
                &format!("/clinic/projects/{P}/appointments"),
                Some(&lin),
                Some(json!({
                    "record_id": rec,
                    "resource_id": fri_view["resources"][i + 1]["id"],
                    "starts_at": "2026-12-04T09:00",
                    "service_id": clean_id,
                    "practitioner_id": if i == 0 { "pr_wu" } else { "pr_lin" }
                })),
            )
            .await;
        assert_eq!(r["minutes"], 60);
    }
    let slots = c
        .ok(
            "Friday 9:00 is full now",
            "GET",
            &format!("/booking/records/{REC}/slots?service={clean_id}&from=2026-12-04&days=1"),
            Some(&patient),
            None,
        )
        .await;
    assert!(
        !slots["days"][0]["slots"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t == "09:00")
    );

    // A doctor cannot be in two places at once.
    c.err(
        "the doctor is busy",
        "POST",
        &format!("/clinic/projects/{P}/appointments"),
        Some(&lin),
        Some(json!({
            "record_id": "rec_demo_p04",
            "resource_id": cbct,
            "starts_at": "2026-12-04T09:30",
            "minutes": 15,
            "kind": "CBCT 拍片",
            "practitioner_id": "pr_wu"
        })),
        409,
        "practitioner_busy",
    )
    .await;

    // Three upcoming visits at most.
    for (n, t) in ["2026-12-07T09:00", "2026-12-08T09:00"].iter().enumerate() {
        c.ok(
            &format!("another booking {}", n + 2),
            "POST",
            &format!("/booking/records/{REC}/appointments"),
            Some(&patient),
            Some(json!({ "service_id": clean_id, "starts_at": t })),
        )
        .await;
    }
    c.err(
        "a fourth upcoming visit",
        "POST",
        &format!("/booking/records/{REC}/appointments"),
        Some(&patient),
        Some(json!({ "service_id": clean_id, "starts_at": "2026-12-09T09:00" })),
        409,
        "too_many",
    )
    .await;

    // ---- cancelling ----
    let id = mine["id"].as_str().unwrap();
    c.err(
        "someone else cannot cancel it",
        "POST",
        &format!("/booking/appointments/{id}/cancel"),
        Some(&stranger),
        None,
        403,
        "forbidden",
    )
    .await;
    let cancelled = c
        .ok(
            "patient cancels",
            "POST",
            &format!("/booking/appointments/{id}/cancel"),
            Some(&patient),
            None,
        )
        .await;
    assert_eq!(cancelled["status"], "cancelled");

    // ---- a theme per family member ----
    let person = home["person"]["id"].as_str().unwrap();
    c.err(
        "unknown theme",
        "PUT",
        &format!("/persons/{person}/theme"),
        Some(&patient),
        Some(json!({ "theme": "neon" })),
        400,
        "bad_theme",
    )
    .await;
    let p = c
        .ok(
            "陈安然 picks 暖桃",
            "PUT",
            &format!("/persons/{person}/theme"),
            Some(&patient),
            Some(json!({ "theme": "peach" })),
        )
        .await;
    assert_eq!(p["theme"], "peach");
    let home = c
        .ok("home in her theme", "GET", "/home", Some(&patient), None)
        .await;
    assert_eq!(home["theme"], "peach");
    assert_eq!(home["persons"][0]["theme"], "peach");
    c.err(
        "not someone else's family",
        "PUT",
        &format!("/persons/{person}/theme"),
        Some(&stranger),
        Some(json!({ "theme": "sky" })),
        404,
        "not_found",
    )
    .await;

    golden(
        &c,
        "schedule.json",
        "cargo test --test schedule (api/tests/schedule.rs)",
    );
}
