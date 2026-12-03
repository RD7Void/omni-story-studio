// rust-panel/src/main.rs
#![recursion_limit = "256"]
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod config;
mod db;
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
}

fn load_window_icon() -> Option<Icon> {
    let bytes = include_bytes!("../../assets/omni-icon.png");
    let img = image::load_from_memory(bytes).ok()?.to_rgba8();
    let (w, h) = img.dimensions();
    Icon::from_rgba(img.into_raw(), w, h).ok()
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

    let _webview = WebViewBuilder::new()
        .with_background_color((15, 15, 16, 255))
        .with_ipc_handler(move |req| {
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
                event: WindowEvent::CloseRequested,
                ..
            } => {
                *control_flow = ControlFlow::Exit;
            }
            Event::UserEvent(AppEvent::WinCmd(cmd)) => match cmd.as_str() {
                "minimize" => window.set_minimized(true),
                "maximize" => window.set_maximized(!window.is_maximized()),
                "close" => *control_flow = ControlFlow::Exit,
                "drag" => {
                    let _ = window.drag_window();
                }
                _ => {}
            },
            _ => {}
        }
    });
}
