// Rust: flow.rs — local Chrome controller for Windows
use serde_json::Value;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdout, Command, Stdio};
use std::sync::Mutex;

struct Bridge {
    child: Child,
    output: BufReader<ChildStdout>,
}

static BRIDGE: Mutex<Option<Bridge>> = Mutex::new(None);

pub fn script() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    exe.ancestors()
        .map(|p| p.join("flow-bridge").join("controller.cjs"))
        .find(|p| p.is_file())
        .or_else(|| {
            let path = std::env::current_dir().ok()?.join("flow-bridge/controller.cjs");
            path.is_file().then_some(path)
        })
}

pub async fn request(payload: Value) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let mut slot = BRIDGE.lock().map_err(|e| e.to_string())?;
        if slot.as_mut().is_some_and(|bridge| !matches!(bridge.child.try_wait(), Ok(None))) {
            *slot = None;
        }
        if slot.is_none() {
            let script = script().ok_or("Controlador do Chrome não encontrado.")?;
            let mut command = Command::new("node");
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                command.creation_flags(0x08000000);
            }
            let mut child = command.arg(script).stdin(Stdio::piped()).stdout(Stdio::piped())
                .spawn().map_err(|e| format!("Falha ao abrir o controlador do Chrome: {e}"))?;
            let output = BufReader::new(child.stdout.take().ok_or("Saída do controlador indisponível.")?);
            *slot = Some(Bridge { child, output });
        }
        let bridge = slot.as_mut().ok_or("Controlador indisponível.")?;
        let pipe = bridge.child.stdin.as_mut().ok_or("Canal do controlador indisponível.")?;
        writeln!(pipe, "{payload}").map_err(|e| e.to_string())?;
        let mut line = String::new();
        if bridge.output.read_line(&mut line).map_err(|e| e.to_string())? == 0 {
            *slot = None;
            return Err("O controlador encerrou sem resposta. Confira Chrome, Node.js e Playwright.".into());
        }
        let result: Value = serde_json::from_str(&line).map_err(|e| e.to_string())?;
        if result["ok"] == true {
            Ok(())
        } else {
            Err(result["error"].as_str().unwrap_or("O Chrome não concluiu a operação.").chars().take(600).collect())
        }
    }).await.map_err(|e| e.to_string())?
}
