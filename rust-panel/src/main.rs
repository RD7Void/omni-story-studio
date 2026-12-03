// rust-panel/src/main.rs
#![recursion_limit = "256"]
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod config;
mod db;
mod flow;
mod media;
mod planner;
mod providers;
mod server;
mod worker;

use crate::config::AppConfig;
use crate::db::Db;
use crate::server::build_router;
use crate::worker::{spawn_worker, SharedState};
use std::sync::{mpsc, Arc, RwLock};
use tao::dpi::LogicalSize;
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::window::{Icon, WindowBuilder};
use wry::WebViewBuilder;

#[derive(Debug)]
enum AppEvent {
    WinCmd(String),
    DesktopError(String),
    FlowConnected,
}

fn load_window_icon() -> Option<Icon> {
    let bytes = include_bytes!("../../assets/omni-icon.png");
    let img = image::load_from_memory(bytes).ok()?.to_rgba8();
    let (w, h) = img.dimensions();
    Icon::from_rgba(img.into_raw(), w, h).ok()
}

#[cfg(windows)]
fn reveal_export(state: &SharedState, project_id: &str, export_id: &str) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::path::PathBuf;
    let valid_id = |value: &str, prefix: &str| value.strip_prefix(prefix).is_some_and(|suffix|
        !suffix.is_empty() && suffix.bytes().all(|character| character.is_ascii_alphanumeric()));
    if !valid_id(project_id, "proj_") || !valid_id(export_id, "exp_") {
        return Err("Exportação inválida.".into());
    }
    let path = state.db.with_conn(|db| {
        db.query_row("SELECT output_path FROM exports WHERE id=?1 AND project_id=?2 AND status='concluido'",
            rusqlite::params![export_id, project_id], |row| row.get::<_, String>(0))
            .map_err(|_| "Exportação concluída não encontrada.".to_string())
    })?;
    let project_root = state.cfg.read().unwrap().projects_dir().join(project_id);
    let root = dunce::canonicalize(project_root).map_err(|_| "Pasta do projeto não encontrada.")?;
    let file = dunce::canonicalize(PathBuf::from(path)).map_err(|_| "O arquivo MP4 foi movido ou removido.")?;
    if !file.starts_with(root) || !file.is_file()
        || !file.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("mp4")) {
        return Err("O MP4 não está na pasta do projeto.".into());
    }
    let explorer = PathBuf::from(std::env::var_os("WINDIR").ok_or("Pasta do Windows indisponível.")?)
        .join("explorer.exe");
    std::process::Command::new(explorer)
        .raw_arg(format!(r#"/select,"{}""#, file.display()))
        .spawn().map_err(|_| "Não foi possível abrir o Explorador de Arquivos.")?;
    Ok(())
}

fn main() {
    let cfg = AppConfig::load();
    let db = Db::open(cfg.db_path()).expect("Falha ao inicializar banco SQLite local");
    let state = Arc::new(SharedState {
        db,
        cfg: RwLock::new(cfg.clone()),
    });

    // Inicia o servidor HTTP embutido (API + front-end) e o worker persistente em segundo plano
    let (port_tx, port_rx) = mpsc::channel::<u16>();
    let state_bg = state.clone();
    std::thread::spawn(move || {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .expect("Falha ao iniciar Tokio runtime");

        rt.block_on(async move {
            spawn_worker(state_bg.clone());
            let app = build_router(state_bg);
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
                .await
                .expect("Falha ao abrir porta local");
            let port = listener.local_addr().unwrap().port();
            let _ = port_tx.send(port);
            let _ = axum::serve(listener, app).await;
        });
    });

    let port = port_rx.recv().expect("Servidor embutido não respondeu");
    let url = format!("http://127.0.0.1:{port}/");

    // Janela desktop nativa frameless com barra integrada na interface (estilo VZXCord/VZXZap)
    let event_loop = EventLoopBuilder::<AppEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    let mut wb = WindowBuilder::new()
        .with_title("Omni Story Studio")
        .with_decorations(false)
        .with_inner_size(LogicalSize::new(1380.0, 860.0))
        .with_min_inner_size(LogicalSize::new(920.0, 640.0));
    if let Some(icon) = load_window_icon() {
        wb = wb.with_window_icon(Some(icon));
    }
    let window = wb.build(&event_loop).expect("Falha ao criar janela desktop");

    let flow_proxy = proxy.clone();
    let ipc_origin = format!("127.0.0.1:{port}");
    let _webview = WebViewBuilder::new()
        .with_background_color((15, 15, 16, 255))
        .with_ipc_handler(move |req| {
            if req.uri().scheme_str() != Some("http") || req.uri().authority().map(|host| host.as_str()) != Some(ipc_origin.as_str()) {
                return;
            }
            let cmd = req.body().trim().to_string();
            let _ = proxy.send_event(AppEvent::WinCmd(cmd));
        })
        .with_url(&url)
        .build(&window)
        .expect("Falha ao inicializar WebView2");

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent {
                window_id,
                event: WindowEvent::CloseRequested,
                ..
            } => {
                if window_id == window.id() {
                    *control_flow = ControlFlow::Exit;
                }
            }
            Event::UserEvent(AppEvent::DesktopError(error)) => {
                let detail = serde_json::json!(error);
                let _ = _webview.evaluate_script(&format!(
                    "window.dispatchEvent(new CustomEvent('desktop-error', {{detail:{detail}}}))"
                ));
            }
            Event::UserEvent(AppEvent::FlowConnected) => {
                let _ = _webview.evaluate_script(
                    "window.dispatchEvent(new CustomEvent('flow-connected'))"
                );
            }
            Event::UserEvent(AppEvent::WinCmd(cmd)) => match cmd.as_str() {
                "open_flow" | "login_flow" => {
                    let reply = flow_proxy.clone();
                    let command = if cmd == "login_flow" { "login" } else { "open" };
                    std::thread::spawn(move || {
                        let runtime = tokio::runtime::Builder::new_current_thread().build();
                        if let Ok(runtime) = runtime {
                            match runtime.block_on(flow::request(serde_json::json!({ "command": command }))) {
                                Ok(()) => {
                                    let _ = reply.send_event(AppEvent::FlowConnected);
                                }
                                Err(error) => {
                                    let _ = reply.send_event(AppEvent::DesktopError(error));
                                }
                            }
                        }
                    });
                }
                "minimize" => window.set_minimized(true),
                "maximize" => window.set_maximized(!window.is_maximized()),
                "close" => *control_flow = ControlFlow::Exit,
                "drag" => {
                    let _ = window.drag_window();
                }
                #[cfg(windows)]
                _ if cmd.starts_with("reveal_export:") => {
                    if let Some((project, export)) = cmd.strip_prefix("reveal_export:").and_then(|ids| ids.split_once(':')) {
                        if let Err(error) = reveal_export(&state, project, export) {
                            let _ = flow_proxy.send_event(AppEvent::DesktopError(error));
                        }
                    }
                }
                _ => {}
            },
            _ => {}
        }
    });
}
