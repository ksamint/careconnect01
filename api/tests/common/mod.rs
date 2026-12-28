//! Shared HTTP test client: fixed clock, sequential ids, every call logged for golden files.
#![allow(dead_code)]

use axum::Router;
use axum::body::Body;
use axum::http::Request;
use careconnect_api::core::Core;
use careconnect_api::http::{AppState, AuthConfig, router};
use careconnect_api::{db, seed};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use time::macros::datetime;
use tower::ServiceExt;

pub struct Client {
    pub app: Router,
    pub state: AppState,
    pub log: Vec<Value>,
}

#[allow(clippy::new_without_default)]
impl Client {
    pub fn new() -> Self {
        Self::with(|_| {})
    }

    /// A client whose seeded core first goes through `setup` (operator commands).
    pub fn with(setup: impl FnOnce(&Core)) -> Self {
        let core = Core::deterministic(db::open_memory().unwrap(), datetime!(2026-12-01 09:00 UTC));
        seed::seed_demo(&core).unwrap();
        setup(&core);
        let state = AppState::new(
            core,
            AuthConfig {
                dev_login: true,
                wechat: None,
            },
        );
        let app = router(state.clone());
        Self {
            app,
            state,
            log: Vec::new(),
        }
    }

    pub async fn call(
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

    pub async fn ok(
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
    pub async fn err(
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

    pub async fn login(&mut self, code: &str) -> String {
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

/// Compare (or with UPDATE_GOLDEN=1, rewrite) `tests/golden/<file>` with the call log.
pub fn golden(c: &Client, file: &str, generated_by: &str) {
    let text =
        serde_json::to_string_pretty(&json!({ "generated_by": generated_by, "calls": c.log }))
            .unwrap()
            + "\n";
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/golden");
    let path = format!("{dir}/{file}");
    if std::env::var("UPDATE_GOLDEN").as_deref() == Ok("1") || !std::path::Path::new(&path).exists()
    {
        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(&path, text).unwrap();
    } else {
        let want = std::fs::read_to_string(&path).unwrap();
        assert!(
            want == text,
            "golden mismatch in {file}: run UPDATE_GOLDEN=1 cargo test and review the diff"
        );
    }
}
