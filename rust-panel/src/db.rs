// rust-panel/src/db.rs
use chrono::Utc;
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Mutex;
use uuid::Uuid;

pub fn utc_now_iso() -> String {
    Utc::now().to_rfc3339()
}

pub fn new_id(prefix: &str) -> String {
    let raw = Uuid::new_v4().simple().to_string();
    format!("{}_{}", prefix, &raw[..12])
}

const SCHEMA_SQL: &str = r#"
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;

CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    language TEXT NOT NULL DEFAULT 'pt-BR',
    script_text TEXT NOT NULL DEFAULT '',
    visual_style TEXT NOT NULL DEFAULT 'cinematografico',
    custom_style TEXT NOT NULL DEFAULT '',
    aspect_ratio TEXT NOT NULL DEFAULT '16:9',
    resolution TEXT NOT NULL DEFAULT '720p',
    default_scene_duration INTEGER NOT NULL DEFAULT 10,
    target_duration_seconds INTEGER,
    world_bible TEXT NOT NULL DEFAULT '',
    provider TEXT NOT NULL DEFAULT 'gemini_api',
    model_id TEXT NOT NULL DEFAULT 'gemini-omni-1.2-flash',
    audio_mode TEXT NOT NULL DEFAULT 'generated',
    narration_asset_id TEXT,
    narration_volume REAL NOT NULL DEFAULT 1.0,
    soundtrack_asset_id TEXT,
    soundtrack_volume REAL NOT NULL DEFAULT 0.35,
    soundtrack_in_sec REAL NOT NULL DEFAULT 0.0,
    soundtrack_out_sec REAL,
    soundtrack_fade_in_sec REAL NOT NULL DEFAULT 1.5,
    soundtrack_fade_out_sec REAL NOT NULL DEFAULT 2.0,
    transition_type TEXT NOT NULL DEFAULT 'cut',
    transition_duration_sec REAL NOT NULL DEFAULT 0.5,
    status TEXT NOT NULL DEFAULT 'rascunho',
    queue_paused INTEGER NOT NULL DEFAULT 0,
    auto_export INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS assets (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    filename TEXT NOT NULL,
    stored_path TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS scenes (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    order_index INTEGER NOT NULL,
    title TEXT NOT NULL,
    script_excerpt TEXT NOT NULL DEFAULT '',
    visual_description TEXT NOT NULL DEFAULT '',
    environment_characters TEXT NOT NULL DEFAULT '',
    camera_framing TEXT NOT NULL DEFAULT '',
    lighting_style TEXT NOT NULL DEFAULT '',
    dialogue_audio TEXT NOT NULL DEFAULT '',
    continuity_state TEXT NOT NULL DEFAULT '',
    prompt TEXT NOT NULL,
    planned_duration_sec INTEGER NOT NULL DEFAULT 10,
    continuation_mode TEXT NOT NULL DEFAULT 'continue',
    depends_on_scene_id TEXT,
    status TEXT NOT NULL DEFAULT 'pendente',
    stale INTEGER NOT NULL DEFAULT 0,
    stale_reason TEXT NOT NULL DEFAULT '',
    active_version_id TEXT,
    audio_muted INTEGER NOT NULL DEFAULT 0,
    audio_volume REAL NOT NULL DEFAULT 1.0,
    trim_start_sec REAL NOT NULL DEFAULT 0.0,
    trim_end_sec REAL,
    error_message TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS scene_versions (
    id TEXT PRIMARY KEY,
    scene_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    version_number INTEGER NOT NULL,
    provider TEXT NOT NULL,
    model_id TEXT NOT NULL,
    operation_mode TEXT NOT NULL,
    prompt_used TEXT NOT NULL,
    interaction_id TEXT,
    sequence_index INTEGER NOT NULL DEFAULT 1,
    cumulative_duration_sec REAL NOT NULL DEFAULT 0.0,
    includes_prior_segment INTEGER NOT NULL DEFAULT 0,
    extracted_delta_start_sec REAL NOT NULL DEFAULT 0.0,
    file_path TEXT NOT NULL,
    raw_file_path TEXT,
    duration_sec REAL NOT NULL DEFAULT 0.0,
    width INTEGER NOT NULL DEFAULT 0,
    height INTEGER NOT NULL DEFAULT 0,
    fps REAL NOT NULL DEFAULT 0.0,
    has_audio INTEGER NOT NULL DEFAULT 0,
    continuity_notice TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    FOREIGN KEY(scene_id) REFERENCES scenes(id) ON DELETE CASCADE,
    FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS overlays (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'subtitle',
    text TEXT NOT NULL,
    start_sec REAL NOT NULL DEFAULT 0.0,
    duration_sec REAL NOT NULL DEFAULT 4.0,
    position TEXT NOT NULL DEFAULT 'bottom',
    font_family TEXT NOT NULL DEFAULT 'Sans',
    font_size INTEGER NOT NULL DEFAULT 36,
    color TEXT NOT NULL DEFAULT '#FFFFFF',
    bg_color TEXT NOT NULL DEFAULT 'rgba(11,11,16,0.65)',
    animation TEXT NOT NULL DEFAULT 'fade',
    created_at TEXT NOT NULL,
    FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    scene_id TEXT,
    job_type TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pendente',
    stage TEXT NOT NULL DEFAULT 'na_fila',
    progress_pct REAL,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    next_retry_at TEXT,
    provider_request_id TEXT,
    provider_dispatched INTEGER NOT NULL DEFAULT 0,
    cancel_requested INTEGER NOT NULL DEFAULT 0,
    payload_json TEXT NOT NULL DEFAULT '{}',
    result_json TEXT NOT NULL DEFAULT '{}',
    error_message TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL,
    scene_id TEXT,
    job_id TEXT,
    level TEXT NOT NULL DEFAULT 'info',
    message TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS exports (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    job_id TEXT,
    filename TEXT NOT NULL,
    output_path TEXT NOT NULL,
    quality TEXT NOT NULL DEFAULT 'alta',
    status TEXT NOT NULL DEFAULT 'pendente',
    progress_pct REAL NOT NULL DEFAULT 0.0,
    duration_sec REAL,
    width INTEGER,
    height INTEGER,
    fps REAL,
    has_audio INTEGER,
    size_bytes INTEGER,
    ffprobe_json TEXT NOT NULL DEFAULT '{}',
    error_message TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
);
"#;

pub struct Db {
    conn: Mutex<Connection>,
}

impl Db {
    pub fn open(path: PathBuf) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let conn = Connection::open(&path).map_err(|e| format!("Falha ao abrir SQLite: {e}"))?;
        conn.execute_batch(SCHEMA_SQL)
            .map_err(|e| format!("Falha ao inicializar schema SQLite: {e}"))?;
        // Migração segura para bancos já existentes
        let _ = conn.execute("ALTER TABLE projects ADD COLUMN auto_export INTEGER NOT NULL DEFAULT 0", []);
        let _ = conn.execute("ALTER TABLE projects ADD COLUMN archived INTEGER NOT NULL DEFAULT 0", []);
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub fn with_conn<T, F: FnOnce(&Connection) -> Result<T, String>>(&self, f: F) -> Result<T, String> {
        let guard = self.conn.lock().map_err(|_| "Lock SQLite corrompido".to_string())?;
        f(&guard)
    }

    pub fn log_event(
        &self,
        project_id: &str,
        message: &str,
        level: &str,
        scene_id: Option<&str>,
        job_id: Option<&str>,
    ) {
        let _ = self.with_conn(|c| {
            c.execute(
                "INSERT INTO events (project_id, scene_id, job_id, level, message, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![project_id, scene_id, job_id, level, message, utc_now_iso()],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        });
    }

    pub fn recover_interrupted_jobs(&self) -> usize {
        let now = utc_now_iso();
        self.with_conn(|c| {
            let mut stmt = c
                .prepare("SELECT id, project_id, scene_id, job_type, provider_dispatched FROM jobs WHERE status='processando'")
                .map_err(|e| e.to_string())?;
            let rows: Vec<(String, String, Option<String>, String, i64)> = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect();

            for (jid, pid, sid, jtype, dispatched) in &rows {
                if jtype == "generate_scene" && *dispatched != 0 {
                    let msg = "Interrompido após envio ao provedor. Não reenviado automaticamente para evitar cobrança duplicada.";
                    let _ = c.execute(
                        "UPDATE jobs SET status='falhou', stage='interrompido_pos_envio', error_message=?1, updated_at=?2 WHERE id=?3",
                        params![msg, now, jid],
                    );
                    if let Some(s) = sid {
                        let _ = c.execute(
                            "UPDATE scenes SET status='falhou', error_message=?1, updated_at=?2 WHERE id=?3",
                            params![msg, now, s],
                        );
                    }
                    let _ = c.execute(
                        "INSERT INTO events (project_id, scene_id, job_id, level, message, created_at) VALUES (?1, ?2, ?3, 'warning', ?4, ?5)",
                        params![pid, sid, jid, msg, now],
                    );
                } else {
                    let _ = c.execute(
                        "UPDATE jobs SET status='pendente', stage='retomado_na_fila', updated_at=?1 WHERE id=?2",
                        params![now, jid],
                    );
                    if let Some(s) = sid {
                        let _ = c.execute(
                            "UPDATE scenes SET status='pendente', updated_at=?1 WHERE id=?2",
                            params![now, s],
                        );
                    }
                }
            }
            Ok(rows.len())
        })
        .unwrap_or(0)
    }

    pub fn recompute_dependencies(&self, project_id: &str) {
        let _ = self.with_conn(|c| {
            let mut stmt = c
                .prepare("SELECT id, continuation_mode FROM scenes WHERE project_id=?1 ORDER BY order_index ASC")
                .map_err(|e| e.to_string())?;
            let rows: Vec<(String, String)> = stmt
                .query_map(params![project_id], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect();
            for (idx, (sid, mode)) in rows.iter().enumerate() {
                let dep: Option<&str> = if idx == 0 || mode == "new_scene" {
                    None
                } else {
                    Some(rows[idx - 1].0.as_str())
                };
                let _ = c.execute(
                    "UPDATE scenes SET order_index=?1, depends_on_scene_id=?2 WHERE id=?3",
                    params![(idx + 1) as i64, dep, sid],
                );
            }
            Ok(())
        });
    }

    pub fn mark_downstream_stale(&self, project_id: &str, changed_order: i64, reason: &str) -> usize {
        let now = utc_now_iso();
        self.with_conn(|c| {
            let mut stmt = c
                .prepare("SELECT id, continuation_mode, active_version_id FROM scenes WHERE project_id=?1 AND order_index > ?2 ORDER BY order_index ASC")
                .map_err(|e| e.to_string())?;
            let rows: Vec<(String, String, Option<String>)> = stmt
                .query_map(params![project_id, changed_order], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect();
            let mut marked = 0usize;
            for (sid, mode, active_ver) in rows {
                if mode == "new_scene" {
                    break;
                }
                if active_ver.is_some() {
                    let _ = c.execute(
                        "UPDATE scenes SET stale=1, stale_reason=?1, updated_at=?2 WHERE id=?3",
                        params![reason, now, sid],
                    );
                    marked += 1;
                }
            }
            Ok(marked)
        })
        .unwrap_or(0)
    }

    pub fn build_project_detail(&self, project_id: &str) -> Result<Value, String> {
        self.with_conn(|c| {
            let mut proj: Value = c
                .query_row(
                    "SELECT id, title, language, script_text, visual_style, custom_style, aspect_ratio, resolution,
                            default_scene_duration, target_duration_seconds, world_bible, provider, model_id,
                            audio_mode, narration_asset_id, narration_volume, soundtrack_asset_id, soundtrack_volume,
                            soundtrack_in_sec, soundtrack_out_sec, soundtrack_fade_in_sec, soundtrack_fade_out_sec,
                            transition_type, transition_duration_sec, status, queue_paused, created_at, updated_at
                     FROM projects WHERE id=?1",
                    params![project_id],
                    |r| {
                        Ok(json!({
                            "id": r.get::<_, String>(0)?,
                            "title": r.get::<_, String>(1)?,
                            "language": r.get::<_, String>(2)?,
                            "script_text": r.get::<_, String>(3)?,
                            "visual_style": r.get::<_, String>(4)?,
                            "custom_style": r.get::<_, String>(5)?,
                            "aspect_ratio": r.get::<_, String>(6)?,
                            "resolution": r.get::<_, String>(7)?,
                            "default_scene_duration": r.get::<_, i64>(8)?,
                            "target_duration_seconds": r.get::<_, Option<i64>>(9)?,
                            "world_bible": r.get::<_, String>(10)?,
                            "provider": r.get::<_, String>(11)?,
                            "model_id": r.get::<_, String>(12)?,
                            "audio_mode": r.get::<_, String>(13)?,
                            "narration_asset_id": r.get::<_, Option<String>>(14)?,
                            "narration_volume": r.get::<_, f64>(15)?,
                            "soundtrack_asset_id": r.get::<_, Option<String>>(16)?,
                            "soundtrack_volume": r.get::<_, f64>(17)?,
                            "soundtrack_in_sec": r.get::<_, f64>(18)?,
                            "soundtrack_out_sec": r.get::<_, Option<f64>>(19)?,
                            "soundtrack_fade_in_sec": r.get::<_, f64>(20)?,
                            "soundtrack_fade_out_sec": r.get::<_, f64>(21)?,
                            "transition_type": r.get::<_, String>(22)?,
                            "transition_duration_sec": r.get::<_, f64>(23)?,
                            "status": r.get::<_, String>(24)?,
                            "queue_paused": r.get::<_, i64>(25)? != 0,
                            "created_at": r.get::<_, String>(26)?,
                            "updated_at": r.get::<_, String>(27)?,
                        }))
                    },
                )
                .map_err(|_| "Projeto não encontrado.".to_string())?;

            // Versions
            let mut vstmt = c
                .prepare(
                    "SELECT id, scene_id, version_number, provider, model_id, operation_mode, prompt_used,
                            interaction_id, sequence_index, cumulative_duration_sec, includes_prior_segment,
                            extracted_delta_start_sec, duration_sec, width, height, fps, has_audio,
                            continuity_notice, created_at
                     FROM scene_versions WHERE project_id=?1 ORDER BY version_number DESC",
                )
                .map_err(|e| e.to_string())?;
            let all_versions: Vec<Value> = vstmt
                .query_map(params![project_id], |r| {
                    let vid: String = r.get(0)?;
                    Ok(json!({
                        "id": vid,
                        "scene_id": r.get::<_, String>(1)?,
                        "version_number": r.get::<_, i64>(2)?,
                        "provider": r.get::<_, String>(3)?,
                        "model_id": r.get::<_, String>(4)?,
                        "operation_mode": r.get::<_, String>(5)?,
                        "prompt_used": r.get::<_, String>(6)?,
                        "interaction_id": r.get::<_, Option<String>>(7)?,
                        "sequence_index": r.get::<_, i64>(8)?,
                        "cumulative_duration_sec": r.get::<_, f64>(9)?,
                        "includes_prior_segment": r.get::<_, i64>(10)?,
                        "extracted_delta_start_sec": r.get::<_, f64>(11)?,
                        "duration_sec": r.get::<_, f64>(12)?,
                        "width": r.get::<_, i64>(13)?,
                        "height": r.get::<_, i64>(14)?,
                        "fps": r.get::<_, f64>(15)?,
                        "has_audio": r.get::<_, i64>(16)?,
                        "continuity_notice": r.get::<_, String>(17)?,
                        "preview_url": format!("/api/projects/{}/media/version/{}", project_id, vid),
                        "created_at": r.get::<_, String>(18)?,
                    }))
                })
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect();

            // Scenes
            let mut sstmt = c
                .prepare(
                    "SELECT id, project_id, order_index, title, script_excerpt, visual_description,
                            environment_characters, camera_framing, lighting_style, dialogue_audio,
                            continuity_state, prompt, planned_duration_sec, continuation_mode,
                            depends_on_scene_id, status, stale, stale_reason, active_version_id,
                            audio_muted, audio_volume, trim_start_sec, trim_end_sec, error_message, updated_at
                     FROM scenes WHERE project_id=?1 ORDER BY order_index ASC",
                )
                .map_err(|e| e.to_string())?;
            let scenes: Vec<Value> = sstmt
                .query_map(params![project_id], |r| {
                    let sid: String = r.get(0)?;
                    let active_vid: Option<String> = r.get(18)?;
                    let s_vers: Vec<Value> = all_versions
                        .iter()
                        .filter(|v| v["scene_id"].as_str() == Some(sid.as_str()))
                        .cloned()
                        .collect();
                    let active_v = active_vid
                        .as_deref()
                        .and_then(|aid| s_vers.iter().find(|v| v["id"].as_str() == Some(aid)).cloned());
                    Ok(json!({
                        "id": sid,
                        "project_id": r.get::<_, String>(1)?,
                        "order_index": r.get::<_, i64>(2)?,
                        "title": r.get::<_, String>(3)?,
                        "script_excerpt": r.get::<_, String>(4)?,
                        "visual_description": r.get::<_, String>(5)?,
                        "environment_characters": r.get::<_, String>(6)?,
                        "camera_framing": r.get::<_, String>(7)?,
                        "lighting_style": r.get::<_, String>(8)?,
                        "dialogue_audio": r.get::<_, String>(9)?,
                        "continuity_state": r.get::<_, String>(10)?,
                        "prompt": r.get::<_, String>(11)?,
                        "planned_duration_sec": r.get::<_, i64>(12)?,
                        "continuation_mode": r.get::<_, String>(13)?,
                        "depends_on_scene_id": r.get::<_, Option<String>>(14)?,
                        "status": r.get::<_, String>(15)?,
                        "stale": r.get::<_, i64>(16)? != 0,
                        "stale_reason": r.get::<_, String>(17)?,
                        "active_version_id": active_vid,
                        "active_version": active_v,
                        "versions": s_vers,
                        "audio_muted": r.get::<_, i64>(19)? != 0,
                        "audio_volume": r.get::<_, f64>(20)?,
                        "trim_start_sec": r.get::<_, f64>(21)?,
                        "trim_end_sec": r.get::<_, Option<f64>>(22)?,
                        "error_message": r.get::<_, String>(23)?,
                        "updated_at": r.get::<_, String>(24)?,
                    }))
                })
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect();

            // Assets
            let mut astmt = c
                .prepare("SELECT id, project_id, kind, filename, mime_type, size_bytes, created_at FROM assets WHERE project_id=?1 ORDER BY created_at ASC")
                .map_err(|e| e.to_string())?;
            let assets: Vec<Value> = astmt
                .query_map(params![project_id], |r| {
                    let aid: String = r.get(0)?;
                    Ok(json!({
                        "id": aid,
                        "project_id": r.get::<_, String>(1)?,
                        "kind": r.get::<_, String>(2)?,
                        "filename": r.get::<_, String>(3)?,
                        "mime_type": r.get::<_, String>(4)?,
                        "size_bytes": r.get::<_, i64>(5)?,
                        "url": format!("/api/projects/{}/media/asset/{}", project_id, aid),
                        "created_at": r.get::<_, String>(6)?,
                    }))
                })
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect();

            // Overlays
            let mut ostmt = c
                .prepare("SELECT id, project_id, kind, text, start_sec, duration_sec, position, font_family, font_size, color, bg_color, animation FROM overlays WHERE project_id=?1 ORDER BY start_sec ASC")
                .map_err(|e| e.to_string())?;
            let overlays: Vec<Value> = ostmt
                .query_map(params![project_id], |r| {
                    Ok(json!({
                        "id": r.get::<_, String>(0)?,
                        "project_id": r.get::<_, String>(1)?,
                        "kind": r.get::<_, String>(2)?,
                        "text": r.get::<_, String>(3)?,
                        "start_sec": r.get::<_, f64>(4)?,
                        "duration_sec": r.get::<_, f64>(5)?,
                        "position": r.get::<_, String>(6)?,
                        "font_family": r.get::<_, String>(7)?,
                        "font_size": r.get::<_, i64>(8)?,
                        "color": r.get::<_, String>(9)?,
                        "bg_color": r.get::<_, String>(10)?,
                        "animation": r.get::<_, String>(11)?,
                    }))
                })
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect();

            // Jobs
            let mut jstmt = c
                .prepare("SELECT id, project_id, scene_id, job_type, status, stage, progress_pct, attempts, max_attempts, provider_dispatched, cancel_requested, error_message, created_at, updated_at FROM jobs WHERE project_id=?1 ORDER BY created_at DESC LIMIT 80")
                .map_err(|e| e.to_string())?;
            let jobs: Vec<Value> = jstmt
                .query_map(params![project_id], |r| {
                    Ok(json!({
                        "id": r.get::<_, String>(0)?,
                        "project_id": r.get::<_, String>(1)?,
                        "scene_id": r.get::<_, Option<String>>(2)?,
                        "job_type": r.get::<_, String>(3)?,
                        "status": r.get::<_, String>(4)?,
                        "stage": r.get::<_, String>(5)?,
                        "progress_pct": r.get::<_, Option<f64>>(6)?,
                        "attempts": r.get::<_, i64>(7)?,
                        "max_attempts": r.get::<_, i64>(8)?,
                        "provider_dispatched": r.get::<_, i64>(9)?,
                        "cancel_requested": r.get::<_, i64>(10)?,
                        "error_message": r.get::<_, String>(11)?,
                        "created_at": r.get::<_, String>(12)?,
                        "updated_at": r.get::<_, String>(13)?,
                    }))
                })
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect();

            // Events
            let mut estmt = c
                .prepare("SELECT id, project_id, scene_id, job_id, level, message, created_at FROM events WHERE project_id=?1 ORDER BY id DESC LIMIT 100")
                .map_err(|e| e.to_string())?;
            let events: Vec<Value> = estmt
                .query_map(params![project_id], |r| {
                    Ok(json!({
                        "id": r.get::<_, i64>(0)?,
                        "project_id": r.get::<_, String>(1)?,
                        "scene_id": r.get::<_, Option<String>>(2)?,
                        "job_id": r.get::<_, Option<String>>(3)?,
                        "level": r.get::<_, String>(4)?,
                        "message": r.get::<_, String>(5)?,
                        "created_at": r.get::<_, String>(6)?,
                    }))
                })
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect();

            // Exports
            let mut xstmt = c
                .prepare("SELECT id, project_id, job_id, filename, output_path, quality, status, progress_pct, duration_sec, width, height, fps, has_audio, size_bytes, error_message, created_at, updated_at FROM exports WHERE project_id=?1 ORDER BY created_at DESC")
                .map_err(|e| e.to_string())?;
            let exports: Vec<Value> = xstmt
                .query_map(params![project_id], |r| {
                    let eid: String = r.get(0)?;
                    Ok(json!({
                        "id": eid,
                        "project_id": r.get::<_, String>(1)?,
                        "job_id": r.get::<_, Option<String>>(2)?,
                        "filename": r.get::<_, String>(3)?,
                        "output_path": r.get::<_, String>(4)?,
                        "quality": r.get::<_, String>(5)?,
                        "status": r.get::<_, String>(6)?,
                        "progress_pct": r.get::<_, f64>(7)?,
                        "duration_sec": r.get::<_, Option<f64>>(8)?,
                        "width": r.get::<_, Option<i64>>(9)?,
                        "height": r.get::<_, Option<i64>>(10)?,
                        "fps": r.get::<_, Option<f64>>(11)?,
                        "has_audio": r.get::<_, Option<i64>>(12)?,
                        "size_bytes": r.get::<_, Option<i64>>(13)?,
                        "error_message": r.get::<_, String>(14)?,
                        "download_url": format!("/api/projects/{}/exports/{}/download", project_id, eid),
                        "created_at": r.get::<_, String>(15)?,
                        "updated_at": r.get::<_, String>(16)?,
                    }))
                })
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect();

            let obj = proj.as_object_mut().unwrap();
            obj.insert("scenes".into(), Value::Array(scenes));
            obj.insert("assets".into(), Value::Array(assets));
            obj.insert("overlays".into(), Value::Array(overlays));
            obj.insert("jobs".into(), Value::Array(jobs));
            obj.insert("events".into(), Value::Array(events));
            obj.insert("exports".into(), Value::Array(exports));
            Ok(proj)
        })
    }
}
