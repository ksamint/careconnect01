//! HTTP surface: `/api/v1/*`, JSON in, `{ "data": … }` or `{ "error": … }` out.

use crate::clinic::*;
use crate::core::{Core, sha256};
use crate::epro::{self, *};
use crate::error::{ApiError, ApiResult};
use crate::model::*;
use crate::reminders::{ReminderBoard, ReminderSettings, Subscription};
use crate::schedule::*;
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

pub const API_VERSION: &str = "1.0.0";

#[derive(Clone)]
pub struct WechatCreds {
    pub app_id: String,
    /// Which mini-program build a QR code opens: release, trial or develop.
    pub env_version: String,
    /// Provisioned through the secret manager into the process environment; never in the repo.
    pub app_secret: String,
    /// Subscription-message template for visit reminders (public; the mini-program needs it).
    /// Its fields must be thing1 项目, time2 时间, thing3 地点, thing4 温馨提示.
    pub reminder_template: Option<String>,
}

#[derive(Clone, Default)]
pub struct AuthConfig {
    /// Accept `POST /auth/dev {code}` sign-ins. Development and tests only.
    pub dev_login: bool,
    pub wechat: Option<WechatCreds>,
}

#[derive(Clone)]
pub struct AppState {
    core: Arc<Mutex<Core>>,
    auth: AuthConfig,
    http: reqwest::Client,
    wx_token: Arc<Mutex<Option<(String, Instant)>>>,
}

impl AppState {
    pub fn new(core: Core, auth: AuthConfig) -> Self {
        Self {
            core: Arc::new(Mutex::new(core)),
            auth,
            http: reqwest::Client::new(),
            wx_token: Arc::new(Mutex::new(None)),
        }
    }
    fn core(&self) -> MutexGuard<'_, Core> {
        self.core.lock().unwrap_or_else(|e| e.into_inner())
    }
    /// Run something on the core between requests (operator commands, tests).
    pub fn with_core<R>(&self, f: impl FnOnce(&Core) -> R) -> R {
        f(&self.core())
    }
}

#[derive(Serialize)]
pub struct Data<T: Serialize> {
    data: T,
}

type Reply<T> = ApiResult<Json<Data<T>>>;

fn ok<T: Serialize>(data: T) -> Reply<T> {
    Ok(Json(Data { data }))
}

fn bearer(headers: &HeaderMap) -> Option<String> {
    headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
}

fn account(core: &Core, headers: &HeaderMap) -> ApiResult<String> {
    let token = bearer(headers).ok_or_else(ApiError::unauthorized)?;
    core.account_for_token(&token)
}

pub fn router(state: AppState) -> Router {
    let api = Router::new()
        .route("/health", get(health))
        .route("/templates", get(templates))
        .route("/auth/wechat", post(login_wechat))
        .route("/auth/dev", post(login_dev))
        .route("/auth/logout", post(logout))
        .route("/auth/tickets", post(ticket_new))
        .route("/auth/tickets/{id}/poll", post(ticket_poll))
        .route("/auth/tickets/{id}/scan", post(ticket_scan))
        .route("/auth/tickets/{id}/approve", post(ticket_approve))
        .route("/auth/tickets/{id}/deny", post(ticket_deny))
        .route("/auth/password", post(login_password).put(change_password))
        .route("/me", get(me))
        .route("/me/profile", put(update_profile))
        .route("/me/theme", put(set_theme))
        .route("/me/persons", post(add_person))
        .route("/me/requests", get(my_requests))
        .route("/home", get(home))
        .route("/persons/{id}/observations", post(add_observation))
        .route("/persons/{id}/theme", put(set_person_theme))
        .route("/orgs/{id}/directory", get(directory))
        .route("/staff/projects", get(managed_projects))
        .route("/projects/{id}/invitations", post(create_invitation))
        .route("/invitations/{id}", delete(revoke_invitation))
        .route("/invite/{token}", get(preview))
        .route("/invite/{token}/accept", post(accept))
        .route("/invite/{token}/qrcode", post(qrcode))
        .route("/staff/requests", get(admin_requests))
        .route("/requests/{id}/approve", post(approve))
        .route("/requests/{id}/reject", post(reject))
        .route("/requests/{id}/withdraw", post(withdraw))
        // 科室工作台 (department workspace) -----------------------------------
        .route("/clinic/projects/{id}/patients", get(clinic_patients))
        .route("/clinic/projects/{id}/schedule", get(schedule_view))
        .route("/clinic/projects/{id}/schedule/hours", put(schedule_hours))
        .route(
            "/clinic/projects/{id}/schedule/closures",
            put(schedule_closures),
        )
        .route(
            "/clinic/projects/{id}/resources",
            post(schedule_add_resource),
        )
        .route("/clinic/resources/{id}", put(schedule_edit_resource))
        .route("/clinic/projects/{id}/services", post(schedule_add_service))
        .route("/clinic/services/{id}", put(schedule_edit_service))
        .route(
            "/clinic/projects/{id}/practitioners/{pid}/hours",
            put(schedule_practitioner_hours),
        )
        .route("/clinic/projects/{id}/calendar", get(schedule_month))
        // Patient self-booking ------------------------------------------------
        .route("/booking/records/{id}", get(booking_view))
        .route("/booking/records/{id}/slots", get(booking_slots))
        .route("/booking/records/{id}/appointments", post(booking_create))
        .route("/booking/appointments/{id}/cancel", post(booking_cancel))
        .route("/clinic/projects/{id}/reminders", get(reminder_board))
        .route(
            "/clinic/projects/{id}/reminders/settings",
            put(reminder_set_settings),
        )
        .route("/reminders/subscribe", post(reminder_subscribe))
        .route("/clinic/projects/{id}/day", get(clinic_day))
        .route("/clinic/projects/{id}/appointments", post(clinic_book))
        .route("/clinic/appointments/{id}/status", post(clinic_appt_status))
        .route("/clinic/records/{id}", get(clinic_record))
        .route(
            "/clinic/records/{id}/consents",
            get(clinic_consents).put(clinic_set_consent),
        )
        .route("/clinic/projects/{id}/report", get(clinic_report))
        .route(
            "/clinic/projects/{id}/report/generate",
            post(clinic_report_generate),
        )
        .route(
            "/clinic/projects/{id}/report/sign",
            post(clinic_report_sign),
        )
        .route(
            "/clinic/projects/{id}/content",
            get(clinic_content).post(clinic_content_draft),
        )
        .route("/clinic/content/{id}", put(clinic_content_edit))
        .route("/clinic/content/{id}/sign", post(clinic_content_sign))
        .route("/clinic/projects/{id}/recall", get(clinic_recall))
        .route(
            "/clinic/projects/{id}/recall/send",
            post(clinic_recall_send),
        )
        .route(
            "/clinic/projects/{id}/growth",
            get(clinic_growth).put(clinic_growth_stats),
        )
        .route("/clinic/invitations/{id}/source", put(clinic_source))
        // Oncology ePRO (症状记录) ------------------------------------------
        .route("/epro/instrument", get(epro_instrument))
        .route("/epro/me/pin", put(epro_pin))
        .route("/epro/records/{id}/diary", get(epro_diary))
        .route("/epro/records/{id}/submissions", post(epro_submit))
        .route("/epro/records/{id}", get(epro_detail))
        .route("/epro/records/{id}/crf", put(epro_crf))
        .route("/epro/records/{id}/contacts", post(epro_contact))
        .route("/epro/records/{id}/missed", post(epro_missed))
        .route("/epro/records/{id}/hide", post(epro_hide))
        .route("/epro/records/{id}/restore", post(epro_restore))
        .route("/epro/submissions/{id}/revise", post(epro_revise))
        .route("/epro/submissions/{id}/verify", post(epro_verify))
        .route("/epro/submissions/{id}/actions", post(epro_action))
        .route(
            "/epro/drafts/{key}",
            get(draft_get).put(draft_put).delete(draft_delete),
        )
        .route("/epro/projects/{id}/cohort", get(epro_cohort))
        .route("/epro/projects/{id}/export", get(epro_export))
        .route(
            "/epro/projects/{id}/config",
            get(epro_config).put(epro_update_config),
        )
        .route("/epro/projects/{id}/checklist", post(epro_checklist))
        .route(
            "/epro/projects/{id}/real-enrollment",
            post(epro_real_enrollment),
        );
    Router::new().nest("/api/v1", api).with_state(state)
}

/// The API plus the web portal's static files (built `web/dist`), same origin, so the
/// portal needs no CORS. Unknown paths outside `/api` fall back to `index.html`.
pub fn router_with_web(state: AppState, web_dir: &std::path::Path) -> Router {
    use axum::http::{HeaderName, HeaderValue};
    use tower_http::services::{ServeDir, ServeFile};
    use tower_http::set_header::SetResponseHeaderLayer;
    let files = ServeDir::new(web_dir).fallback(ServeFile::new(web_dir.join("index.html")));
    router(state)
        .fallback_service(files)
        .layer(SetResponseHeaderLayer::if_not_present(
            HeaderName::from_static("content-security-policy"),
            HeaderValue::from_static(
                "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
            ),
        ))
        .layer(SetResponseHeaderLayer::if_not_present(
            HeaderName::from_static("x-content-type-options"),
            HeaderValue::from_static("nosniff"),
        ))
        .layer(SetResponseHeaderLayer::if_not_present(
            HeaderName::from_static("referrer-policy"),
            HeaderValue::from_static("no-referrer"),
        ))
}

async fn health(State(s): State<AppState>) -> Reply<Value> {
    let schema: String = s.core().conn.query_row(
        "SELECT value FROM meta WHERE key = 'schema_version'",
        [],
        |r| r.get(0),
    )?;
    ok(json!({
        "ok": true,
        "api_version": API_VERSION,
        "schema_version": schema,
        "templates_version": crate::catalog::templates().version,
        "auth": { "wechat": s.auth.wechat.is_some(), "dev": s.auth.dev_login, "scan": true, "password": true },
        "reminders": {
            "wechat": s.auth.wechat.as_ref().is_some_and(|c| c.reminder_template.is_some()),
            "template_id": s.auth.wechat.as_ref().and_then(|c| c.reminder_template.clone()),
        },
    }))
}

async fn templates() -> Reply<&'static crate::catalog::Templates> {
    ok(crate::catalog::templates())
}

#[derive(Deserialize)]
struct Code2Session {
    openid: Option<String>,
    errcode: Option<i64>,
}

async fn login_wechat(State(s): State<AppState>, Json(b): Json<LoginBody>) -> Reply<Session> {
    let creds = s
        .auth
        .wechat
        .clone()
        .ok_or_else(|| ApiError::new(503, "wechat_unconfigured", "微信登录尚未配置"))?;
    if b.code.trim().is_empty() || b.code.len() > 128 {
        return Err(ApiError::bad("bad_code", "微信未返回登录凭证"));
    }
    let res = s
        .http
        .get("https://api.weixin.qq.com/sns/jscode2session")
        .query(&[
            ("appid", creds.app_id.as_str()),
            ("secret", creds.app_secret.as_str()),
            ("js_code", b.code.trim()),
            ("grant_type", "authorization_code"),
        ])
        .send()
        .await
        .map_err(|_| ApiError::new(502, "wechat_unreachable", "微信服务暂不可用，请重试"))?
        .json::<Code2Session>()
        .await
        .map_err(|_| ApiError::new(502, "wechat_bad_reply", "微信服务暂不可用，请重试"))?;
    let openid = match (res.openid, res.errcode) {
        (Some(o), None | Some(0)) if !o.is_empty() => o,
        _ => {
            return Err(ApiError::new(
                401,
                "wechat_rejected",
                "微信登录失败，请重试",
            ));
        }
    };
    // The openid is pseudonymous but still personal: store only its hash.
    let key = sha256(&format!("wechat:{}:{openid}", creds.app_id));
    ok(s.core().login(&key, "")?)
}

async fn login_dev(State(s): State<AppState>, Json(b): Json<LoginBody>) -> Reply<Session> {
    if !s.auth.dev_login {
        return Err(ApiError::not_found("接口"));
    }
    let code = b.code.trim();
    if code.is_empty()
        || code.len() > 40
        || !code.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
    {
        return Err(ApiError::bad(
            "bad_code",
            "开发登录名只能包含字母、数字和下划线",
        ));
    }
    ok(s.core().login(&format!("dev:{code}"), "")?)
}

async fn logout(State(s): State<AppState>, headers: HeaderMap) -> Reply<Value> {
    if let Some(t) = bearer(&headers) {
        s.core().logout(&t)?;
    }
    ok(json!({ "ok": true }))
}

// ---- web portal sign-in ------------------------------------------------------

async fn ticket_new(
    State(s): State<AppState>,
    headers: HeaderMap,
) -> Reply<crate::webauth::NewTicket> {
    let ua = headers
        .get("user-agent")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    ok(s.core().create_ticket(ua)?)
}

async fn ticket_poll(
    State(s): State<AppState>,
    Path(id): Path<String>,
    Json(b): Json<crate::webauth::PollBody>,
) -> Reply<crate::webauth::TicketPoll> {
    ok(s.core().poll_ticket(&id, &b.secret)?)
}

async fn ticket_scan(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Reply<crate::webauth::TicketView> {
    let core = s.core();
    let a = account(&core, &headers)?;
    ok(core.scan_ticket(&a, &id)?)
}

async fn ticket_decide(
    s: AppState,
    headers: HeaderMap,
    id: String,
    approve: bool,
) -> Reply<crate::webauth::TicketView> {
    let core = s.core();
    let a = account(&core, &headers)?;
    ok(core.decide_ticket(&a, &id, approve)?)
}

async fn ticket_approve(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Reply<crate::webauth::TicketView> {
    ticket_decide(s, headers, id, true).await
}

async fn ticket_deny(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Reply<crate::webauth::TicketView> {
    ticket_decide(s, headers, id, false).await
}

async fn login_password(
    State(s): State<AppState>,
    Json(b): Json<crate::webauth::PasswordLogin>,
) -> Reply<Session> {
    // The slow hash runs off the lock and off the async workers.
    let rec = s.core().password_record(&b.username)?;
    let (rec, matched) = tokio::task::spawn_blocking(move || {
        let m = crate::webauth::verify_password(rec.as_ref(), &b.password);
        (rec, m)
    })
    .await
    .map_err(|_| ApiError::new(500, "internal", "服务器内部错误"))?;
    ok(s.core().finish_password_login(rec, matched)?)
}

async fn change_password(
    State(s): State<AppState>,
    headers: HeaderMap,
    Json(b): Json<crate::webauth::PasswordChange>,
) -> Reply<Value> {
    let core = s.core();
    let a = account(&core, &headers)?;
    core.change_password(&a, &b)?;
    ok(json!({ "ok": true }))
}

async fn me(State(s): State<AppState>, headers: HeaderMap) -> Reply<MeView> {
    let core = s.core();
    let a = account(&core, &headers)?;
    ok(core.me(&a)?)
}

async fn update_profile(
    State(s): State<AppState>,
    headers: HeaderMap,
    Json(b): Json<ProfileBody>,
) -> Reply<MeView> {
    let core = s.core();
    let a = account(&core, &headers)?;
    ok(core.update_profile(&a, &b)?)
}

async fn set_theme(
    State(s): State<AppState>,
    headers: HeaderMap,
    Json(b): Json<ThemeBody>,
) -> Reply<AccountView> {
    let core = s.core();
    let a = account(&core, &headers)?;
    ok(core.set_theme(&a, &b.theme)?)
}

async fn add_person(
    State(s): State<AppState>,
    headers: HeaderMap,
    Json(b): Json<PersonBody>,
) -> Reply<PersonView> {
    let core = s.core();
    let a = account(&core, &headers)?;
    ok(core.add_person(&a, &b)?)
}

async fn my_requests(State(s): State<AppState>, headers: HeaderMap) -> Reply<Vec<RequestView>> {
    let core = s.core();
    let a = account(&core, &headers)?;
    ok(core.my_requests(&a)?)
}

#[derive(Deserialize)]
struct HomeQuery {
    person_id: Option<String>,
}

async fn home(
    State(s): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<HomeQuery>,
) -> Reply<HomeView> {
    let core = s.core();
    let a = account(&core, &headers)?;
    ok(core.home(&a, q.person_id.as_deref())?)
}

async fn add_observation(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(b): Json<ObservationBody>,
) -> Reply<Reading> {
    let core = s.core();
    let a = account(&core, &headers)?;
    ok(core.add_observation(&a, &id, &b)?)
}

async fn directory(State(s): State<AppState>, Path(id): Path<String>) -> Reply<DirectoryView> {
    ok(s.core().directory(&id)?)
}

async fn managed_projects(
    State(s): State<AppState>,
    headers: HeaderMap,
) -> Reply<Vec<ManagedProject>> {
    let core = s.core();
    let a = account(&core, &headers)?;
    ok(core.managed_projects(&a)?)
}

async fn create_invitation(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(b): Json<InviteBody>,
) -> Reply<InvitationCreated> {
    let core = s.core();
    let a = account(&core, &headers)?;
    ok(core.create_invitation(&a, &id, &b)?)
}

async fn revoke_invitation(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Reply<Value> {
    let core = s.core();
    let a = account(&core, &headers)?;
    core.revoke_invitation(&a, &id)?;
    ok(json!({ "ok": true }))
}

async fn preview(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(token): Path<String>,
) -> Reply<InvitationPreview> {
    let core = s.core();
    // Signed-in callers also see their own status in the project; anonymous callers get the card.
    let viewer = match bearer(&headers) {
        Some(_) => Some(account(&core, &headers)?),
        None => None,
    };
    ok(core.preview(&token, viewer.as_deref())?)
}

async fn accept(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(token): Path<String>,
    Json(b): Json<AcceptBody>,
) -> Reply<RequestView> {
    let core = s.core();
    let a = account(&core, &headers)?;
    ok(core.accept(&a, &token, &b)?)
}

#[derive(Deserialize)]
struct StatusQuery {
    status: Option<String>,
}

async fn admin_requests(
    State(s): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<StatusQuery>,
) -> Reply<Vec<RequestView>> {
    let core = s.core();
    let a = account(&core, &headers)?;
    ok(core.admin_requests(&a, q.status.as_deref().unwrap_or("pending"))?)
}

async fn approve(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Option<Json<ApproveBody>>,
) -> Reply<RequestView> {
    let core = s.core();
    let a = account(&core, &headers)?;
    ok(core.approve(&a, &id, &body.map(|Json(b)| b).unwrap_or_default())?)
}

async fn reject(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(b): Json<RejectBody>,
) -> Reply<RequestView> {
    let core = s.core();
    let a = account(&core, &headers)?;
    ok(core.reject(&a, &id, &b.reason)?)
}

async fn withdraw(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Reply<RequestView> {
    let core = s.core();
    let a = account(&core, &headers)?;
    ok(core.withdraw(&a, &id)?)
}

#[derive(Deserialize)]
struct AccessToken {
    access_token: Option<String>,
    expires_in: Option<u64>,
}

/// Server-side WeChat access token, cached until five minutes before it expires.
async fn wechat_access_token(s: &AppState, creds: &WechatCreds) -> ApiResult<String> {
    if let Some((t, until)) = s.wx_token.lock().unwrap_or_else(|e| e.into_inner()).clone()
        && Instant::now() < until
    {
        return Ok(t);
    }
    let unavailable = || ApiError::new(502, "wechat_unreachable", "微信服务暂不可用，请重试");
    let res = s
        .http
        .get("https://api.weixin.qq.com/cgi-bin/token")
        .query(&[
            ("grant_type", "client_credential"),
            ("appid", creds.app_id.as_str()),
            ("secret", creds.app_secret.as_str()),
        ])
        .send()
        .await
        .map_err(|_| unavailable())?
        .json::<AccessToken>()
        .await
        .map_err(|_| unavailable())?;
    let token = res.access_token.ok_or_else(unavailable)?;
    let ttl = res.expires_in.unwrap_or(7200).saturating_sub(300);
    *s.wx_token.lock().unwrap_or_else(|e| e.into_inner()) =
        Some((token.clone(), Instant::now() + Duration::from_secs(ttl)));
    Ok(token)
}

/// Mini-program code image for a QR poster (wxacode.getUnlimited); opens pages/invite/invite.
async fn qrcode(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(token): Path<String>,
) -> ApiResult<Response> {
    let scene = {
        let core = s.core();
        let a = account(&core, &headers)?;
        core.qr_scene(&a, &token)?
    };
    let creds = s
        .auth
        .wechat
        .clone()
        .ok_or_else(|| ApiError::new(503, "wechat_unconfigured", "微信小程序码尚未配置"))?;
    let access = wechat_access_token(&s, &creds).await?;
    let res = s
        .http
        .post("https://api.weixin.qq.com/wxa/getwxacodeunlimit")
        .query(&[("access_token", access.as_str())])
        .json(&json!({ "scene": scene, "page": "pages/invite/invite", "check_path": false, "env_version": creds.env_version, "width": 600 }))
        .send()
        .await
        .map_err(|_| ApiError::new(502, "wechat_unreachable", "微信服务暂不可用，请重试"))?;
    let kind = res
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let bytes = res
        .bytes()
        .await
        .map_err(|_| ApiError::new(502, "wechat_unreachable", "微信服务暂不可用，请重试"))?;
    if !kind.starts_with("image/") {
        // WeChat answers errors as JSON; drop the cached token in case it was revoked.
        *s.wx_token.lock().unwrap_or_else(|e| e.into_inner()) = None;
        tracing::warn!(body = %String::from_utf8_lossy(&bytes[..bytes.len().min(200)]), "wxacode failed");
        return Err(ApiError::new(
            502,
            "wechat_qrcode_failed",
            "小程序码生成失败，请稍后重试",
        ));
    }
    Ok((
        [
            ("content-type", kind),
            ("cache-control", "private, max-age=3600".into()),
        ],
        bytes,
    )
        .into_response())
}

// ---- oncology ePRO ----------------------------------------------------------

/// Handlers that take the signed-in account, one path id and an optional JSON body.
macro_rules! authed {
    ($name:ident, $method:ident, $out:ty) => {
        async fn $name(
            State(s): State<AppState>,
            headers: HeaderMap,
            Path(id): Path<String>,
        ) -> Reply<$out> {
            let core = s.core();
            let a = account(&core, &headers)?;
            ok(core.$method(&a, &id)?)
        }
    };
    ($name:ident, $method:ident, $body:ty, $out:ty) => {
        async fn $name(
            State(s): State<AppState>,
            headers: HeaderMap,
            Path(id): Path<String>,
            Json(b): Json<$body>,
        ) -> Reply<$out> {
            let core = s.core();
            let a = account(&core, &headers)?;
            ok(core.$method(&a, &id, &b)?)
        }
    };
}

async fn epro_instrument() -> Reply<&'static Instrument> {
    ok(epro::instrument())
}

async fn epro_pin(
    State(s): State<AppState>,
    headers: HeaderMap,
    Json(b): Json<PinBody>,
) -> Reply<Value> {
    let core = s.core();
    let a = account(&core, &headers)?;
    ok(core.set_pin(&a, &b)?)
}

authed!(epro_diary, epro_diary, Diary);
authed!(epro_submit, epro_submit, SubmitBody, SubmitResult);
authed!(epro_detail, epro_detail, ParticipantDetail);
authed!(epro_crf, epro_update_crf, CrfBody, ParticipantDetail);
authed!(epro_contact, epro_contact, ContactBody, ContactView);
authed!(epro_missed, epro_missed, MissedBody, MissedView);
authed!(epro_revise, epro_revise, ReviseBody, ReviseResult);
authed!(epro_verify, epro_verify, VerifyBody, VerifyResult);
authed!(epro_action, epro_alert_action, ActionBody, ActionView);
authed!(epro_cohort, epro_cohort, Cohort);
authed!(epro_export, epro_export, Export);
authed!(epro_config, epro_config_view, ConfigView);
authed!(
    epro_update_config,
    epro_update_config,
    ConfigBody,
    ConfigView
);
authed!(epro_checklist, epro_checklist, ChecklistBody, ConfigView);
authed!(
    epro_real_enrollment,
    epro_real_enrollment,
    RealEnrollmentBody,
    ConfigView
);

async fn epro_hide(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(b): Json<HideBody>,
) -> Reply<Value> {
    let core = s.core();
    let a = account(&core, &headers)?;
    ok(core.epro_set_hidden(&a, &id, true, &b)?)
}

async fn epro_restore(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(b): Json<HideBody>,
) -> Reply<Value> {
    let core = s.core();
    let a = account(&core, &headers)?;
    ok(core.epro_set_hidden(&a, &id, false, &b)?)
}

async fn draft_get(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(key): Path<String>,
) -> Reply<Option<Draft>> {
    let core = s.core();
    let a = account(&core, &headers)?;
    ok(core.draft_get(&a, &key)?)
}

async fn draft_put(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(key): Path<String>,
    Json(b): Json<Value>,
) -> Reply<Draft> {
    let core = s.core();
    let a = account(&core, &headers)?;
    ok(core.draft_put(&a, &key, &b)?)
}

async fn draft_delete(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(key): Path<String>,
) -> Reply<Value> {
    let core = s.core();
    let a = account(&core, &headers)?;
    ok(core.draft_delete(&a, &key)?)
}

// ---- 科室工作台 ----------------------------------------------------------------

#[derive(Deserialize)]
struct DayQuery {
    day: Option<String>,
}

#[derive(Deserialize)]
struct DayBody {
    day: Option<String>,
}

#[derive(Deserialize)]
struct MonthQuery {
    month: Option<String>,
}

authed!(clinic_patients, clinic_patients, PatientList);
authed!(schedule_view, schedule_view, ScheduleView);
authed!(schedule_hours, schedule_set_hours, HoursBody, ScheduleView);
authed!(
    schedule_closures,
    schedule_set_closures,
    ClosuresBody,
    ScheduleView
);
authed!(
    schedule_add_resource,
    schedule_add_resource,
    ResourceBody,
    ScheduleView
);
authed!(
    schedule_edit_resource,
    schedule_edit_resource,
    ResourceEdit,
    ScheduleView
);
authed!(
    schedule_add_service,
    schedule_add_service,
    ServiceBody,
    ScheduleView
);
authed!(
    schedule_edit_service,
    schedule_edit_service,
    ServiceEdit,
    ScheduleView
);
authed!(booking_view, booking_view, BookingView);
authed!(booking_create, booking_create, BookBody, MyAppt);
authed!(booking_cancel, booking_cancel, MyAppt);
authed!(reminder_board, reminder_board, ReminderBoard);
authed!(
    reminder_set_settings,
    reminder_set_settings,
    ReminderSettings,
    ReminderBoard
);

#[derive(Deserialize)]
struct SubscribeBody {
    /// A fresh wx.login code, so the server can send to this person. Required when WeChat is configured.
    #[serde(default)]
    code: Option<String>,
}

async fn wechat_openid(s: &AppState, creds: &WechatCreds, code: &str) -> ApiResult<String> {
    if code.trim().is_empty() || code.len() > 128 {
        return Err(ApiError::bad("bad_code", "微信未返回登录凭证"));
    }
    let res = s
        .http
        .get("https://api.weixin.qq.com/sns/jscode2session")
        .query(&[
            ("appid", creds.app_id.as_str()),
            ("secret", creds.app_secret.as_str()),
            ("js_code", code.trim()),
            ("grant_type", "authorization_code"),
        ])
        .send()
        .await
        .map_err(|_| ApiError::new(502, "wechat_unreachable", "微信服务暂不可用，请重试"))?
        .json::<Code2Session>()
        .await
        .map_err(|_| ApiError::new(502, "wechat_bad_reply", "微信服务暂不可用，请重试"))?;
    match (res.openid, res.errcode) {
        (Some(o), None | Some(0)) if !o.is_empty() => Ok(o),
        _ => Err(ApiError::new(
            401,
            "wechat_rejected",
            "微信验证失败，请重试",
        )),
    }
}

/// The person tapped 允许 on the subscription prompt: one more reminder may be sent.
async fn reminder_subscribe(
    State(s): State<AppState>,
    headers: HeaderMap,
    Json(b): Json<SubscribeBody>,
) -> Reply<Subscription> {
    let a = account(&s.core(), &headers)?;
    let openid = match &s.auth.wechat {
        Some(creds) => {
            let code = b
                .code
                .as_deref()
                .ok_or_else(|| ApiError::bad("bad_code", "微信未返回登录凭证"))?;
            Some((creds.app_id.clone(), wechat_openid(&s, creds, code).await?))
        }
        // Without WeChat (development) the credit is recorded; reminders are then marked
        // "微信订阅消息还没配置" when due, so the flow can be followed end to end.
        None => None,
    };
    let core = s.core();
    ok(core.reminder_subscribe(
        &a,
        openid.as_ref().map(|(app, o)| (app.as_str(), o.as_str())),
    )?)
}

#[derive(Deserialize)]
struct WxSendReply {
    errcode: Option<i64>,
}

/// WeChat's own limits for subscription-message fields.
fn wx_thing(s: &str) -> String {
    s.chars().take(20).collect()
}

/// Send due reminders once. Called every minute by the server; returns how many rows it closed.
pub async fn reminder_tick(s: &AppState) -> ApiResult<usize> {
    let due = s.core().reminders_due(50)?;
    let n = due.len();
    for r in due {
        let target = match (&s.auth.wechat, &r.openid) {
            (Some(c), Some(o)) if r.credits > 0 => c
                .reminder_template
                .clone()
                .map(|t| (c.clone(), t, o.clone())),
            _ => None,
        };
        let (status, channel, reason) = match target {
            Some((creds, template, openid)) => {
                let body = json!({
                    "touser": openid,
                    "template_id": template,
                    "page": format!("pages/booking/booking?record={}", r.record_id),
                    "miniprogram_state": match creds.env_version.as_str() { "develop" => "developer", "trial" => "trial", _ => "formal" },
                    "lang": "zh_CN",
                    "data": {
                        "thing1": { "value": wx_thing(&r.visit_kind) },
                        "time2": { "value": r.starts_at.replace('T', " ") },
                        "thing3": { "value": wx_thing(&r.place) },
                        "thing4": { "value": wx_thing(&r.tip) },
                    },
                });
                let sent = async {
                    let token = wechat_access_token(s, &creds).await.ok()?;
                    s.http
                        .post("https://api.weixin.qq.com/cgi-bin/message/subscribe/send")
                        .query(&[("access_token", token.as_str())])
                        .json(&body)
                        .send()
                        .await
                        .ok()?
                        .json::<WxSendReply>()
                        .await
                        .ok()
                }
                .await;
                match sent.map(|x| x.errcode.unwrap_or(0)) {
                    Some(0) => ("sent", "wechat", String::new()),
                    // 43101: the person has no subscription left on WeChat's side.
                    Some(43101) => ("skipped", "wechat", "not_subscribed".into()),
                    Some(code) => ("failed", "wechat", format!("wechat:{code}")),
                    None => ("failed", "wechat", "wechat:unreachable".into()),
                }
            }
            None => {
                let configured = s
                    .auth
                    .wechat
                    .as_ref()
                    .is_some_and(|c| c.reminder_template.is_some());
                (
                    "skipped",
                    "",
                    if configured {
                        "not_subscribed"
                    } else {
                        "wechat_unconfigured"
                    }
                    .into(),
                )
            }
        };
        s.core().reminder_result(&r.id, status, channel, &reason)?;
    }
    Ok(n)
}

async fn schedule_practitioner_hours(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((id, pid)): Path<(String, String)>,
    Json(b): Json<HoursBody>,
) -> Reply<ScheduleView> {
    let core = s.core();
    let a = account(&core, &headers)?;
    ok(core.schedule_set_practitioner_hours(&a, &id, &pid, &b)?)
}

async fn schedule_month(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<MonthQuery>,
) -> Reply<MonthView> {
    let core = s.core();
    let a = account(&core, &headers)?;
    let month = core.clinic_resolve_month(q.month.as_deref());
    ok(core.schedule_month(&a, &id, &month)?)
}

#[derive(Deserialize)]
struct SlotsQuery {
    service: String,
    practitioner: Option<String>,
    from: Option<String>,
    days: Option<i64>,
}

async fn booking_slots(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<SlotsQuery>,
) -> Reply<SlotsView> {
    let core = s.core();
    let a = account(&core, &headers)?;
    let practitioner = q.practitioner.as_deref().filter(|p| !p.is_empty());
    ok(core.booking_slots(&a, &id, &q.service, practitioner, q.from.as_deref(), q.days)?)
}

async fn set_person_theme(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(b): Json<ThemeBody>,
) -> Reply<PersonView> {
    let core = s.core();
    let a = account(&core, &headers)?;
    ok(core.set_person_theme(&a, &id, &b.theme)?)
}
authed!(clinic_book, clinic_book, ApptBody, ApptView);
authed!(
    clinic_appt_status,
    clinic_appt_status,
    ApptStatusBody,
    ApptView
);
authed!(clinic_record, clinic_record, ClinicRecord);
authed!(clinic_consents, clinic_consents, Vec<ConsentView>);
authed!(
    clinic_set_consent,
    clinic_set_consent,
    ConsentBody,
    Vec<ConsentView>
);
authed!(clinic_content, clinic_content, ContentBoard);
authed!(
    clinic_content_draft,
    clinic_content_draft,
    DraftBody,
    ContentView
);
authed!(
    clinic_content_edit,
    clinic_content_edit,
    ContentEdit,
    ContentView
);
authed!(clinic_content_sign, clinic_content_sign, ContentView);
authed!(clinic_recall, clinic_recall, RecallBoard);
authed!(
    clinic_recall_send,
    clinic_recall_send,
    RecallSendBody,
    RecallSendResult
);
authed!(
    clinic_growth_stats,
    clinic_growth_stats,
    StatsBody,
    GrowthView
);
authed!(clinic_source, clinic_invitation_source, SourceBody, Value);

async fn clinic_day(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<DayQuery>,
) -> Reply<DayView> {
    let core = s.core();
    let a = account(&core, &headers)?;
    let day = core.clinic_resolve_day(q.day.as_deref())?;
    ok(core.clinic_day(&a, &id, &day)?)
}

async fn clinic_report(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<DayQuery>,
) -> Reply<DailyReport> {
    let core = s.core();
    let a = account(&core, &headers)?;
    let day = core.clinic_resolve_day(q.day.as_deref())?;
    ok(core.clinic_report(&a, &id, &day)?)
}

async fn clinic_report_generate(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(b): Json<DayBody>,
) -> Reply<DailyReport> {
    let core = s.core();
    let a = account(&core, &headers)?;
    let day = core.clinic_resolve_day(b.day.as_deref())?;
    ok(core.clinic_report_generate(&a, &id, &day)?)
}

async fn clinic_report_sign(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(b): Json<DayBody>,
) -> Reply<DailyReport> {
    let core = s.core();
    let a = account(&core, &headers)?;
    let day = core.clinic_resolve_day(b.day.as_deref())?;
    ok(core.clinic_report_sign(&a, &id, &day)?)
}

async fn clinic_growth(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<MonthQuery>,
) -> Reply<GrowthView> {
    let core = s.core();
    let a = account(&core, &headers)?;
    let month = core.clinic_resolve_month(q.month.as_deref());
    ok(core.clinic_growth(&a, &id, &month)?)
}
