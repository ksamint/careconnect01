use careconnect_api::core::{Clock, Core, Ids};
use careconnect_api::http::{AppState, AuthConfig, WechatCreds, router, router_with_web};
use careconnect_api::{db, seed};
use std::path::PathBuf;
use std::process::ExitCode;

const USAGE: &str = "usage:
  careconnect-api serve                      start the HTTP server (PORT, DATA_DIR)
  careconnect-api seed-demo                  load the invented demo directory and workspace data
  careconnect-api grant <account> <org|project> <scope_id> <org_admin|project_admin|staff|researcher>
  careconnect-api backup <file>              consistent copy of the database
  careconnect-api set-password <account> <username>
                                             web password for a staff account, read from stdin

environment:
  DATA_DIR            database directory (default ./data)
  PORT                listen port (default 8790), bound to 127.0.0.1 unless BIND is set
  BIND                listen address (default 127.0.0.1)
  WEB_DIR             serve the web portal (built web/dist) from this directory
  AUTH_DEV=1          enable POST /api/v1/auth/dev (never in production)
  WECHAT_APP_ID       mini-program AppID
  WECHAT_APP_SECRET   mini-program secret, injected by the secret manager
  WECHAT_ENV_VERSION  build that QR codes open: release (default), trial or develop";

fn data_path() -> PathBuf {
    let dir = PathBuf::from(std::env::var("DATA_DIR").unwrap_or_else(|_| "data".into()));
    std::fs::create_dir_all(&dir).expect("create DATA_DIR");
    dir.join("careconnect.db")
}

fn open_core() -> Core {
    let conn = db::open(&data_path()).expect("open database");
    Core::new(conn, Clock::System, Ids::Random)
}

#[tokio::main]
async fn main() -> ExitCode {
    tracing_subscriber::fmt()
        .json()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .init();
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>()
        .as_slice()
    {
        ["serve"] => {
            let wechat = match (
                std::env::var("WECHAT_APP_ID"),
                std::env::var("WECHAT_APP_SECRET"),
            ) {
                (Ok(app_id), Ok(app_secret)) if !app_id.is_empty() && !app_secret.is_empty() => {
                    Some(WechatCreds {
                        app_id,
                        app_secret,
                        env_version: std::env::var("WECHAT_ENV_VERSION")
                            .unwrap_or_else(|_| "release".into()),
                        reminder_template: std::env::var("WECHAT_REMINDER_TEMPLATE_ID")
                            .ok()
                            .filter(|t| !t.is_empty()),
                    })
                }
                _ => None,
            };
            let auth = AuthConfig {
                dev_login: std::env::var("AUTH_DEV").as_deref() == Ok("1"),
                wechat,
            };
            if auth.dev_login {
                tracing::warn!("AUTH_DEV=1: development sign-in is enabled");
            }
            let state = AppState::new(open_core(), auth);
            // 就诊前提醒: plan and send due reminders once a minute (REMINDER_TICK_SECONDS to change, 0 to stop).
            let tick = std::env::var("REMINDER_TICK_SECONDS")
                .ok()
                .and_then(|v| v.parse::<u64>().ok())
                .unwrap_or(60);
            if tick > 0 {
                let st = state.clone();
                tokio::spawn(async move {
                    let mut every = tokio::time::interval(std::time::Duration::from_secs(tick));
                    loop {
                        every.tick().await;
                        match careconnect_api::http::reminder_tick(&st).await {
                            Ok(0) => {}
                            Ok(n) => tracing::info!(reminders = n, "reminders handled"),
                            Err(e) => tracing::warn!(error = %e.message, "reminder tick failed"),
                        }
                    }
                });
            }
            let bind = std::env::var("BIND").unwrap_or_else(|_| "127.0.0.1".into());
            let port = std::env::var("PORT").unwrap_or_else(|_| "8790".into());
            let listener = tokio::net::TcpListener::bind(format!("{bind}:{port}"))
                .await
                .expect("bind");
            tracing::info!(addr = %listener.local_addr().expect("addr"), "careconnect-api listening");
            let app = match std::env::var("WEB_DIR") {
                Ok(dir) if !dir.is_empty() => router_with_web(state, &PathBuf::from(dir)),
                _ => router(state),
            };
            axum::serve(listener, app)
                .with_graceful_shutdown(async {
                    tokio::signal::ctrl_c().await.ok();
                })
                .await
                .expect("serve");
            ExitCode::SUCCESS
        }
        ["seed-demo"] => {
            let core = open_core();
            seed::seed_demo(&core).expect("seed");
            seed::seed_clinic_demo(&core).expect("seed workspace demo");
            println!("demo directory loaded");
            ExitCode::SUCCESS
        }
        ["grant", account, kind, scope, role] => {
            open_core()
                .grant("cli", account, kind, scope, role)
                .expect("grant");
            println!("granted {role} on {kind} {scope} to {account}");
            ExitCode::SUCCESS
        }
        ["set-password", account, username] => {
            // Read from stdin so the password never appears in shell history or ps.
            let mut password = String::new();
            if std::io::stdin().read_line(&mut password).is_err() {
                eprintln!("could not read the password from stdin");
                return ExitCode::from(2);
            }
            let password = password.trim_end_matches(['\r', '\n']);
            match open_core().set_password("cli", account, username, password) {
                Ok(()) => {
                    println!("web password set for {username}");
                    ExitCode::SUCCESS
                }
                Err(e) => {
                    eprintln!("{}: {}", e.code, e.message);
                    ExitCode::from(1)
                }
            }
        }
        ["backup", file] => {
            let core = open_core();
            db::backup_to(&core.conn, &PathBuf::from(file)).expect("backup");
            println!("backup written to {file}");
            ExitCode::SUCCESS
        }
        _ => {
            eprintln!("{USAGE}");
            ExitCode::from(2)
        }
    }
}
