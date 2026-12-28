//! 就诊前提醒: per-project settings, planning from bookings, the patient's consent and WeChat
//! subscription credits, and what the sender does when WeChat is not configured (this test).
//! Uses the invented 冠美口腔 dental demo; the clock starts at 08:00 Beijing time on
//! Wednesday 2026-12-02 and is moved forward to each reminder.

mod common;
use careconnect_api::http::reminder_tick;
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
        core.conn
            .execute(
                "UPDATE accounts SET login_key = 'dev:patient_p01' WHERE id = 'acc_demo_p01'",
                [],
            )
            .unwrap();
    })
}

/// The rows of one appointment, as (kind, due_at, status, reason).
fn rows_of(board: &Value, appt: &str) -> Vec<(String, String, String, String)> {
    board["rows"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| r["appointment_id"] == appt)
        .map(|r| {
            (
                r["kind"].as_str().unwrap().into(),
                r["due_at"].as_str().unwrap().into(),
                r["status"].as_str().unwrap().into(),
                r["reason"].as_str().unwrap().into(),
            )
        })
        .collect()
}

fn row(k: &str, due: &str, status: &str, reason: &str) -> (String, String, String, String) {
    (k.into(), due.into(), status.into(), reason.into())
}

#[tokio::test]
async fn reminders_before_a_visit() {
    let mut c = client();
    let admin = c.login("admin_gm").await;
    let lin = c.login("doctor_lin").await;
    let patient = c.login("patient_p01").await;
    let stranger = c.login("someone_else").await;
    let board_path = format!("/clinic/projects/{P}/reminders");

    let health = c.ok("health", "GET", "/health", None, None).await;
    assert_eq!(
        health["reminders"],
        json!({ "wechat": false, "template_id": null })
    );

    // ---- the patient books, and sees when reminders will come ----
    let view = c
        .ok(
            "patient booking page",
            "GET",
            &format!("/booking/records/{REC}"),
            Some(&patient),
            None,
        )
        .await;
    assert_eq!(
        view["reminder"],
        json!({ "plan_text": "就诊前一天 18:00、就诊前 2 小时提醒", "consent": true, "credits": 0 })
    );
    let clean = view["services"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["name"] == "洁牙")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let appt = c
        .ok(
            "book 洁牙 on Friday at 9",
            "POST",
            &format!("/booking/records/{REC}/appointments"),
            Some(&patient),
            Some(json!({ "service_id": clean, "starts_at": "2026-12-04T09:00" })),
        )
        .await["id"]
        .as_str()
        .unwrap()
        .to_string();

    // ---- staff see the plan ----
    let board = c
        .ok("reminder board", "GET", &board_path, Some(&lin), None)
        .await;
    assert_eq!(board["plan_text"], "就诊前一天 18:00、就诊前 2 小时提醒");
    assert_eq!(
        rows_of(&board, &appt),
        vec![
            row("day_before", "2026-12-03T18:00", "queued", ""),
            row("hours_before", "2026-12-04T07:00", "queued", "")
        ]
    );
    assert!(board["counts"]["queued"].as_i64().unwrap() >= 2);
    c.err(
        "outsiders cannot see reminders",
        "GET",
        &board_path,
        Some(&stranger),
        None,
        403,
        "forbidden",
    )
    .await;

    // ---- settings: admin only, checked, and pending rows follow them ----
    let s = format!("{board_path}/settings");
    c.err(
        "a doctor cannot change reminder settings",
        "PUT",
        &s,
        Some(&lin),
        Some(json!({ "enabled": true, "day_before_at": "19:00", "hours_before": 3 })),
        403,
        "forbidden",
    )
    .await;
    c.err(
        "bad reminder time",
        "PUT",
        &s,
        Some(&admin),
        Some(json!({ "enabled": true, "day_before_at": "25:00", "hours_before": 3 })),
        400,
        "bad_time",
    )
    .await;
    c.err(
        "too many hours before",
        "PUT",
        &s,
        Some(&admin),
        Some(json!({ "enabled": true, "day_before_at": "19:00", "hours_before": 30 })),
        400,
        "bad_hours",
    )
    .await;
    let board = c
        .ok(
            "remind at 19:00 the day before and 3 hours before",
            "PUT",
            &s,
            Some(&admin),
            Some(json!({ "enabled": true, "day_before_at": "19:00", "hours_before": 3 })),
        )
        .await;
    assert_eq!(board["plan_text"], "就诊前一天 19:00、就诊前 3 小时提醒");
    assert_eq!(
        rows_of(&board, &appt),
        vec![
            row("day_before", "2026-12-03T19:00", "queued", ""),
            row("hours_before", "2026-12-04T06:00", "queued", "")
        ]
    );

    // ---- the patient taps 允许 once: one credit ----
    let sub = c
        .ok(
            "subscribe to a reminder",
            "POST",
            "/reminders/subscribe",
            Some(&patient),
            Some(json!({})),
        )
        .await;
    assert_eq!(sub["credits"], 1);

    // ---- Thursday 19:00: due, but WeChat is not configured here ----
    c.state
        .with_core(|core| core.advance_clock(Duration::hours(35)));
    let handled = reminder_tick(&c.state).await.unwrap();
    assert!(handled >= 1, "the day-before reminder was due");
    let board = c
        .ok(
            "after the day-before tick",
            "GET",
            &board_path,
            Some(&lin),
            None,
        )
        .await;
    assert_eq!(
        rows_of(&board, &appt),
        vec![
            row(
                "day_before",
                "2026-12-03T19:00",
                "skipped",
                "wechat_unconfigured"
            ),
            row("hours_before", "2026-12-04T06:00", "queued", "")
        ]
    );
    let skipped = board["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["appointment_id"] == appt)
        .unwrap()
        .clone();
    assert_eq!(
        (
            skipped["status_text"].as_str(),
            skipped["reason_text"].as_str()
        ),
        (Some("未发送"), Some("微信订阅消息还没配置"))
    );

    // ---- she turns reminders off: the on-the-day one is not sent ----
    let consents = c
        .ok(
            "turn off visit reminders",
            "PUT",
            &format!("/clinic/records/{REC}/consents"),
            Some(&patient),
            Some(json!({ "kind": "reminder", "granted": false })),
        )
        .await;
    let rem = consents
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["kind"] == "reminder")
        .unwrap();
    assert_eq!(
        (rem["label"].as_str(), rem["granted"].as_bool()),
        (Some("接收就诊前提醒"), Some(false))
    );
    c.state
        .with_core(|core| core.advance_clock(Duration::hours(11)));
    reminder_tick(&c.state).await.unwrap();
    let board = c
        .ok(
            "after the on-the-day tick",
            "GET",
            &board_path,
            Some(&lin),
            None,
        )
        .await;
    assert_eq!(
        rows_of(&board, &appt)[1],
        row("hours_before", "2026-12-04T06:00", "skipped", "consent_off")
    );

    // ---- a cancelled visit cancels its reminders ----
    let later = c
        .ok(
            "book 洁牙 next Wednesday",
            "POST",
            &format!("/booking/records/{REC}/appointments"),
            Some(&patient),
            Some(json!({ "service_id": clean, "starts_at": "2026-12-09T10:00" })),
        )
        .await["id"]
        .as_str()
        .unwrap()
        .to_string();
    let board = c
        .ok(
            "the next visit is planned",
            "GET",
            &board_path,
            Some(&lin),
            None,
        )
        .await;
    assert_eq!(
        rows_of(&board, &later),
        vec![
            row("day_before", "2026-12-08T19:00", "queued", ""),
            row("hours_before", "2026-12-09T07:00", "queued", "")
        ]
    );
    c.ok(
        "cancel it",
        "POST",
        &format!("/booking/appointments/{later}/cancel"),
        Some(&patient),
        None,
    )
    .await;
    let board = c
        .ok(
            "after the cancellation",
            "GET",
            &board_path,
            Some(&lin),
            None,
        )
        .await;
    assert_eq!(
        rows_of(&board, &later),
        vec![
            row(
                "day_before",
                "2026-12-08T19:00",
                "cancelled",
                "appointment_cancelled"
            ),
            row(
                "hours_before",
                "2026-12-09T07:00",
                "cancelled",
                "appointment_cancelled"
            )
        ]
    );

    // ---- a sent WeChat message uses the credit, and the openid is then forgotten ----
    let third = c
        .ok(
            "book 洁牙 next Thursday",
            "POST",
            &format!("/booking/records/{REC}/appointments"),
            Some(&patient),
            Some(json!({ "service_id": clean, "starts_at": "2026-12-10T10:00" })),
        )
        .await["id"]
        .as_str()
        .unwrap()
        .to_string();
    let board = c
        .ok("third visit planned", "GET", &board_path, Some(&lin), None)
        .await;
    let first = board["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["appointment_id"] == third.as_str())
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let (credits, openid) = c.state.with_core(|core| {
        // Stand in for a WeChat sign-in: the sender itself is not reachable from tests.
        core.conn
            .execute(
                "UPDATE remind_subscriptions SET openid = 'o-test' WHERE account_id = 'acc_demo_p01'",
                [],
            )
            .unwrap();
        core.reminder_result(&first, "sent", "wechat", "").unwrap();
        core.conn
            .query_row(
                "SELECT credits, openid FROM remind_subscriptions WHERE account_id = 'acc_demo_p01'",
                [],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?)),
            )
            .unwrap()
    });
    assert_eq!((credits, openid), (0, None));

    // ---- turning reminders off for the whole department ----
    let board = c
        .ok(
            "turn reminders off",
            "PUT",
            &s,
            Some(&admin),
            Some(json!({ "enabled": false, "day_before_at": "19:00", "hours_before": 3 })),
        )
        .await;
    assert_eq!(board["plan_text"], "不发送就诊前提醒");
    assert_eq!(board["counts"]["queued"], 0);

    golden(&c, "reminders.json", "cargo test --test reminders");
}
