// rust-panel/src/server.rs
use crate::db::{new_id, utc_now_iso};
use crate::media::check_media_tools;
use crate::planner::plan_with_gemini_or_fallback;
use crate::providers::{all_provider_statuses, provider_status_json};
use crate::worker::SharedState;
use axum::extract::{Multipart, Path as AxPath, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, patch, post, put};
use axum::{Json, Router};
use rusqlite::params;
use serde_json::{json, Value};
use std::sync::Arc;

include!(concat!(env!("OUT_DIR"), "/embedded_assets.rs"));

type ApiResult = Result<Json<Value>, (StatusCode, Json<Value>)>;

fn err_resp(status: StatusCode, msg: impl Into<String>) -> (StatusCode, Json<Value>) {
    (status, Json(json!({ "detail": msg.into() })))
}

fn safe_filename(raw: &str, fallback: &str) -> String {
    let base = std::path::Path::new(raw)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(fallback);
    let cleaned: String = base
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ' ') { c } else { '_' })
        .collect();
    let trimmed = cleaned.trim_matches(|c| c == ' ' || c == '.');
    if trimmed.is_empty() { fallback.to_string() } else { trimmed.to_string() }
}

pub fn build_router(state: Arc<SharedState>) -> Router {
    Router::new()
        .route("/api/health", get(health))
        .route("/api/system/status", get(system_status))
        .route("/api/system/settings", put(update_settings))
        .route("/api/projects", get(list_projects).post(create_project))
        .route("/api/projects/{id}", get(get_project).patch(update_project).delete(delete_project))
        .route("/api/projects/{id}/flow-credits", get(flow_credits).post(flow_credit_decision))
        .route("/api/projects/{id}/scenes/{sid}/import-video",
            post(import_scene_video).layer(axum::extract::DefaultBodyLimit::max(128 * 1024 * 1024)))
        .route("/api/projects/{id}/archive", patch(archive_project))
        .route("/api/projects/{id}/duplicate", post(duplicate_project))
        .route("/api/projects/{id}/metadata-export", get(export_metadata))
        .route("/api/projects/{id}/script/import", post(import_script))
        .route("/api/projects/{id}/plan", post(plan_project))
        .route("/api/projects/{id}/auto-produce", post(auto_produce))
        .route("/api/projects/{id}/assets", post(upload_asset))
        .route("/api/projects/{id}/assets/{aid}", delete(delete_asset))
        .route("/api/projects/{id}/scenes", post(create_scene))
        .route("/api/projects/{id}/scenes/{sid}", patch(update_scene).delete(delete_scene))
        .route("/api/projects/{id}/scenes/reorder", post(reorder_scenes))
        .route("/api/projects/{id}/scenes/{sid}/regenerate", post(regenerate_scene))
        .route("/api/projects/{id}/scenes/regenerate-stale", post(regenerate_stale))
        .route("/api/projects/{id}/production/preflight", get(preflight))
        .route("/api/projects/{id}/production/start", post(start_production))
        .route("/api/projects/{id}/production/pause", post(pause_production))
        .route("/api/projects/{id}/production/resume", post(resume_production))
        .route("/api/projects/{id}/jobs/{jid}/cancel", post(cancel_job))
        .route("/api/projects/{id}/overlays", post(create_overlay))
        .route("/api/projects/{id}/overlays/{oid}", delete(delete_overlay))
        .route("/api/projects/{id}/exports", post(create_export))
        .route("/api/projects/{id}/exports/{eid}/download", get(download_export))
        .route("/api/projects/{id}/exports/{eid}/preview", get(preview_export))
        .route("/api/projects/{id}/media/version/{vid}", get(serve_version))
        .route("/api/projects/{id}/media/asset/{aid}", get(serve_asset))
        .fallback(serve_embedded_frontend)
        .with_state(state)
}

async fn health() -> Json<Value> {
    Json(json!({ "status": "ok", "service": "omni-story-studio-rust" }))
}

fn build_system_status_val(state: &SharedState) -> Value {
    let cfg = state.cfg.read().unwrap().clone();
    let active = provider_status_json(&cfg, &cfg.provider);
    let providers = all_provider_statuses(&cfg);
    let media = check_media_tools(&cfg);
    let flow_profile = cfg.data_dir.join("FlowChromeProfile").join("Default");
    let flow_connected = flow_profile.join("Network").join("Cookies").is_file()
        || flow_profile.join("Cookies").is_file();
    json!({
        "active_provider": cfg.provider,
        "active_provider_status": active,
        "providers": providers,
        "media_tools": media,
        "flow_connected": flow_connected,
        "settings": {
            "provider": cfg.provider,
            "omni_model_id": cfg.omni_model_id,
            "planner_model_id": cfg.planner_model_id,
            "region": cfg.region,
            "max_concurrency": cfg.max_concurrency,
            "request_timeout_seconds": cfg.request_timeout_seconds,
            "max_retries": cfg.max_retries,
            "allow_demo_mode": cfg.allow_demo_mode,
            "data_dir": cfg.data_dir.to_string_lossy(),
            "gemini_api_key_configured": !cfg.gemini_api_key.is_empty(),
            "gemini_api_key_masked": cfg.masked_api_key(),
            "google_cloud_project": if cfg.google_cloud_project.is_empty() { Value::Null } else { Value::String(cfg.google_cloud_project.clone()) },
            "google_cloud_location": cfg.google_cloud_location,
        },
        "optional_services": {
            "tts": {
                "available": !cfg.tts_provider.is_empty(),
                "provider": if cfg.tts_provider.is_empty() { Value::Null } else { Value::String(cfg.tts_provider.clone()) },
                "message": if cfg.tts_provider.is_empty() {
                    "Indisponível: nenhuma API oficial de narração (TTS) configurada. Envie seu arquivo de áudio na aba Montagem."
                } else { "Serviço de TTS configurado." }
            },
            "transcription": {
                "available": !cfg.transcription_provider.is_empty(),
                "provider": if cfg.transcription_provider.is_empty() { Value::Null } else { Value::String(cfg.transcription_provider.clone()) },
                "message": if cfg.transcription_provider.is_empty() {
                    "Indisponível: nenhum serviço oficial de transcrição configurado. Edite legendas manualmente na aba Montagem."
                } else { "Transcrição automática configurada." }
            }
        }
    })
}

async fn system_status(State(state): State<Arc<SharedState>>) -> Json<Value> {
    Json(build_system_status_val(&state))
}

async fn update_settings(State(state): State<Arc<SharedState>>, Json(body): Json<Value>) -> ApiResult {
    {
        let mut cfg = state.cfg.write().unwrap();
        if let Some(p) = body["provider"].as_str() {
            if matches!(p, "gemini_api" | "google_cloud" | "demo_local") {
                cfg.provider = p.to_string();
            }
        }
        if let Some(m) = body["omni_model_id"].as_str() {
            if !m.trim().is_empty() { cfg.omni_model_id = m.trim().to_string(); }
        }
        if let Some(pm) = body["planner_model_id"].as_str() {
            if !pm.trim().is_empty() { cfg.planner_model_id = pm.trim().to_string(); }
        }
        if let Some(r) = body["region"].as_str() {
            if !r.trim().is_empty() { cfg.region = r.trim().to_uppercase(); }
        }
        if let Some(c) = body["max_concurrency"].as_u64() {
            cfg.max_concurrency = (c as usize).clamp(1, 8);
        }
        if let Some(t) = body["request_timeout_seconds"].as_u64() {
            cfg.request_timeout_seconds = t.clamp(30, 3600);
        }
        if let Some(k) = body["gemini_api_key"].as_str() {
            if !k.trim().is_empty() {
                cfg.gemini_api_key = k.trim().to_string();
            }
        }
        if let Some(gp) = body["google_cloud_project"].as_str() {
            cfg.google_cloud_project = gp.trim().to_string();
        }
        if let Some(gl) = body["google_cloud_location"].as_str() {
            if !gl.trim().is_empty() { cfg.google_cloud_location = gl.trim().to_string(); }
        }
    }
    Ok(Json(build_system_status_val(&state)))
}

async fn list_projects(State(state): State<Arc<SharedState>>) -> ApiResult {
    let rows = state
        .db
        .with_conn(|c| {
            let mut stmt = c
                .prepare(
                    "SELECT p.id, p.title, p.status, p.provider, p.model_id, p.aspect_ratio, p.resolution,
                            p.created_at, p.updated_at,
                            (SELECT COUNT(*) FROM scenes s WHERE s.project_id = p.id),
                            (SELECT COUNT(*) FROM scenes s WHERE s.project_id = p.id AND s.status = 'concluido'), p.archived
                     FROM projects p ORDER BY p.updated_at DESC",
                )
                .map_err(|e| e.to_string())?;
            let list: Vec<Value> = stmt
                .query_map([], |r| {
                    Ok(json!({
                        "id": r.get::<_, String>(0)?,
                        "title": r.get::<_, String>(1)?,
                        "status": r.get::<_, String>(2)?,
                        "provider": r.get::<_, String>(3)?,
                        "model_id": r.get::<_, String>(4)?,
                        "aspect_ratio": r.get::<_, String>(5)?,
                        "resolution": r.get::<_, String>(6)?,
                        "created_at": r.get::<_, String>(7)?,
                        "updated_at": r.get::<_, String>(8)?,
                        "scene_count": r.get::<_, i64>(9)?,
                        "completed_scene_count": r.get::<_, i64>(10)?,
                        "archived": r.get::<_, bool>(11)?,
                    }))
                })
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect();
            Ok(Value::Array(list))
        })
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    Ok(Json(rows))
}

async fn create_project(State(state): State<Arc<SharedState>>, Json(body): Json<Value>) -> ApiResult {
    let title = body["title"].as_str().unwrap_or("Novo Vídeo").trim();
    if title.is_empty() {
        return Err(err_resp(StatusCode::BAD_REQUEST, "Título obrigatório."));
    }
    let cfg = state.cfg.read().unwrap().clone();
    let pid = new_id("proj");
    let now = utc_now_iso();
    let _ = std::fs::create_dir_all(cfg.projects_dir().join(&pid));

    state
        .db
        .with_conn(|c| {
            c.execute(
                "INSERT INTO projects (id, title, language, script_text, visual_style, custom_style, aspect_ratio, resolution, default_scene_duration, target_duration_seconds, world_bible, provider, model_id, status, created_at, updated_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,'rascunho',?14,?15)",
                params![
                    pid,
                    title,
                    body["language"].as_str().unwrap_or("pt-BR"),
                    body["script_text"].as_str().unwrap_or(""),
                    body["visual_style"].as_str().unwrap_or("cinematografico"),
                    body["custom_style"].as_str().unwrap_or(""),
                    body["aspect_ratio"].as_str().unwrap_or("16:9"),
                    body["resolution"].as_str().unwrap_or("720p"),
                    body["default_scene_duration"].as_i64().unwrap_or(10).clamp(3, 15),
                    body["target_duration_seconds"].as_i64(),
                    body["world_bible"].as_str().unwrap_or(""),
                    body["provider"].as_str().unwrap_or(&cfg.provider),
                    body["model_id"].as_str().unwrap_or(&cfg.omni_model_id),
                    now,
                    now
                ],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    state.db.log_event(&pid, &format!("Projeto '{title}' criado."), "info", None, None);
    state.db.build_project_detail(&pid).map(Json).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))
}

async fn import_scene_video(
    State(state): State<Arc<SharedState>>, AxPath((id, sid)): AxPath<(String, String)>, mut form: Multipart,
) -> ApiResult {
    let detail = state.db.build_project_detail(&id).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))?;
    let scene = detail["scenes"].as_array().and_then(|scenes| scenes.iter().find(|s| s["id"] == sid))
        .ok_or_else(|| err_resp(StatusCode::NOT_FOUND, "Cena não encontrada."))?;
    let existing_job = detail["jobs"].as_array().is_some_and(|jobs| jobs.iter().any(|job|
        job["scene_id"] == sid && matches!(job["status"].as_str(), Some("pendente" | "processando"))));
    if existing_job || scene["active_version_id"].is_string() {
        return Err(err_resp(StatusCode::CONFLICT, "A cena já tem um clipe ou uma geração ativa."));
    }
    let field = form.next_field().await.map_err(|e| err_resp(StatusCode::BAD_REQUEST, e.to_string()))?
        .filter(|field| field.name() == Some("file"))
        .ok_or_else(|| err_resp(StatusCode::BAD_REQUEST, "Selecione o MP4 da cena."))?;
    let bytes = field.bytes().await.map_err(|e| err_resp(StatusCode::BAD_REQUEST, e.to_string()))?;
    let cfg = state.cfg.read().unwrap().clone();
    let version = new_id("ver");
    let output = cfg.projects_dir().join(&id).join("imported").join(format!("{version}.mp4"));
    std::fs::create_dir_all(output.parent().unwrap()).and_then(|_| std::fs::write(&output, bytes))
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let info = crate::media::probe_media(&cfg, &output);
    let duration = scene["planned_duration_sec"].as_f64().unwrap_or(0.0);
    if !info.playable || info.width <= 0 || (info.duration_sec - duration).abs() > 0.5 {
        let _ = std::fs::remove_file(&output);
        return Err(err_resp(StatusCode::BAD_REQUEST, format!("O arquivo precisa conter um vídeo com cerca de {duration}s.")));
    }
    let now = utc_now_iso();
    let saved = state.db.with_conn(|c| {
        let transaction = c.unchecked_transaction().map_err(|e| e.to_string())?;
        let changed = transaction.execute(
            "UPDATE scenes SET status='concluido', active_version_id=?1, stale=0, stale_reason='', error_message='', updated_at=?2
             WHERE project_id=?3 AND id=?4 AND active_version_id IS NULL
             AND NOT EXISTS(SELECT 1 FROM jobs WHERE scene_id=?4 AND status IN ('pendente','processando'))",
            params![version, now, id, sid],
        ).map_err(|e| e.to_string())?;
        if changed != 1 { return Err("A cena mudou de estado durante a importação.".into()); }
        transaction.execute(
            "INSERT INTO scene_versions (id,scene_id,project_id,version_number,provider,model_id,operation_mode,prompt_used,file_path,duration_sec,width,height,fps,has_audio,created_at)
             VALUES (?1,?2,?3,1,'flow_chrome','flow-agent','imported',?4,?5,?6,?7,?8,?9,?10,?11)",
            params![version, sid, id, scene["prompt"].as_str().unwrap_or(""), output.to_string_lossy(),
                    info.duration_sec, info.width, info.height, info.fps, info.has_audio, now],
        ).map_err(|e| e.to_string())?;
        transaction.commit().map_err(|e| e.to_string())
    });
    if let Err(error) = saved {
        let _ = std::fs::remove_file(&output);
        return Err(err_resp(StatusCode::CONFLICT, error));
    }
    let order = scene["order_index"].as_i64().unwrap_or(0);
    let dependents: Vec<String> = detail["scenes"].as_array().into_iter().flatten()
        .filter(|s| s["order_index"].as_i64().unwrap_or(0) > order
            && s["error_message"] == "Cena anterior dependente falhou ou foi cancelada.")
        .filter_map(|s| s["id"].as_str().map(str::to_owned)).collect();
    if !dependents.is_empty() { enqueue_scenes(&state, &id, &dependents); }
    crate::worker::refresh_project_status(&state, &id);
    state.db.build_project_detail(&id).map(Json).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))
}

fn flow_credit_path(state: &SharedState, id: &str) -> Result<std::path::PathBuf, (StatusCode, Json<Value>)> {
    state.db.build_project_detail(id).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))?;
    Ok(state.cfg.read().unwrap().projects_dir().join(id).join("flow-credits.json"))
}

async fn flow_credits(State(state): State<Arc<SharedState>>, AxPath(id): AxPath<String>) -> ApiResult {
    let path = flow_credit_path(&state, &id)?;
    let status = std::fs::read(path).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok());
    Ok(Json(status.unwrap_or_else(|| json!({ "balance": null }))))
}

async fn flow_credit_decision(State(state): State<Arc<SharedState>>, AxPath(id): AxPath<String>, Json(body): Json<Value>) -> ApiResult {
    use std::io::Write;
    let path = flow_credit_path(&state, &id)?;
    let live = state.db.build_project_detail(&id).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))?;
    let pending = std::fs::read(&path).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
    let pending = pending.ok_or_else(|| err_resp(StatusCode::CONFLICT, "Não há aprovação pendente."))?;
    let token = body["token"].as_str().filter(|token| uuid::Uuid::parse_str(token).is_ok())
        .ok_or_else(|| err_resp(StatusCode::BAD_REQUEST, "Identificador de aprovação inválido."))?;
    if pending["token"] != token || pending["cost"] != body["cost"] ||
        !live["scenes"].as_array().is_some_and(|scenes| scenes.iter().any(|scene|
            scene["status"] == "processando" && scene["order_index"] == pending["scene"])) {
        return Err(err_resp(StatusCode::CONFLICT, "Esse pedido de créditos não está mais ativo."));
    }
    let decision = match body["approve"].as_bool() {
        Some(true) => b"approve".as_slice(),
        Some(false) => b"reject".as_slice(),
        None => return Err(err_resp(StatusCode::BAD_REQUEST, "Informe se deseja aprovar a cena.")),
    };
    let mut file = std::fs::OpenOptions::new().write(true).create_new(true)
        .open(path.with_file_name(format!("flow-credits.json.{token}")))
        .map_err(|_| err_resp(StatusCode::CONFLICT, "O pedido já foi respondido."))?;
    file.write_all(decision).map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(json!({ "accepted": true })))
}

async fn get_project(State(state): State<Arc<SharedState>>, AxPath(id): AxPath<String>) -> ApiResult {
    state.db.build_project_detail(&id).map(Json).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))
}

async fn update_project(State(state): State<Arc<SharedState>>, AxPath(id): AxPath<String>, Json(body): Json<Value>) -> ApiResult {
    let _ = state.db.build_project_detail(&id).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))?;
    let now = utc_now_iso();
    let _ = state.db.with_conn(|c| {
        macro_rules! upd_str {
            ($k:expr) => {
                if let Some(v) = body[$k].as_str() {
                    let _ = c.execute(&format!("UPDATE projects SET {}=?1, updated_at=?2 WHERE id=?3", $k), params![v, now, id]);
                }
            };
        }
        macro_rules! upd_f64 {
            ($k:expr) => {
                if let Some(v) = body[$k].as_f64() {
                    let _ = c.execute(&format!("UPDATE projects SET {}=?1, updated_at=?2 WHERE id=?3", $k), params![v, now, id]);
                }
            };
        }
        upd_str!("title");
        upd_str!("language");
        upd_str!("script_text");
        upd_str!("visual_style");
        upd_str!("custom_style");
        upd_str!("aspect_ratio");
        upd_str!("resolution");
        upd_str!("world_bible");
        upd_str!("provider");
        upd_str!("model_id");
        upd_str!("audio_mode");
        upd_str!("transition_type");
        upd_f64!("narration_volume");
        upd_f64!("soundtrack_volume");
        upd_f64!("soundtrack_in_sec");
        upd_f64!("soundtrack_fade_in_sec");
        upd_f64!("soundtrack_fade_out_sec");
        upd_f64!("transition_duration_sec");
        if let Some(v) = body["default_scene_duration"].as_i64() {
            let _ = c.execute("UPDATE projects SET default_scene_duration=?1, updated_at=?2 WHERE id=?3", params![v.clamp(3, 15), now, id]);
        }
        if body.get("target_duration_seconds").is_some() {
            let _ = c.execute("UPDATE projects SET target_duration_seconds=?1, updated_at=?2 WHERE id=?3", params![body["target_duration_seconds"].as_i64(), now, id]);
        }
        if body.get("soundtrack_out_sec").is_some() {
            let _ = c.execute("UPDATE projects SET soundtrack_out_sec=?1, updated_at=?2 WHERE id=?3", params![body["soundtrack_out_sec"].as_f64(), now, id]);
        }
        Ok(())
    });
    state.db.build_project_detail(&id).map(Json).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))
}

async fn duplicate_project(State(state): State<Arc<SharedState>>, AxPath(id): AxPath<String>) -> ApiResult {
    let orig = state.db.build_project_detail(&id).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))?;
    let new_pid = new_id("proj");
    let now = utc_now_iso();
    let cfg = state.cfg.read().unwrap().clone();
    let _ = std::fs::create_dir_all(cfg.projects_dir().join(&new_pid));

    let _ = state.db.with_conn(|c| {
        c.execute(
            "INSERT INTO projects (id, title, language, script_text, visual_style, custom_style, aspect_ratio, resolution, default_scene_duration, target_duration_seconds, world_bible, provider, model_id, status, created_at, updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,'rascunho',?14,?15)",
            params![
                new_pid,
                format!("{} (Cópia)", orig["title"].as_str().unwrap_or("Projeto")),
                orig["language"].as_str().unwrap_or("pt-BR"),
                orig["script_text"].as_str().unwrap_or(""),
                orig["visual_style"].as_str().unwrap_or("cinematografico"),
                orig["custom_style"].as_str().unwrap_or(""),
                orig["aspect_ratio"].as_str().unwrap_or("16:9"),
                orig["resolution"].as_str().unwrap_or("720p"),
                orig["default_scene_duration"].as_i64().unwrap_or(10),
                orig["target_duration_seconds"].as_i64(),
                orig["world_bible"].as_str().unwrap_or(""),
                orig["provider"].as_str().unwrap_or(&cfg.provider),
                orig["model_id"].as_str().unwrap_or(&cfg.omni_model_id),
                now,
                now
            ],
        )
        .map_err(|e| e.to_string())?;
        for s in orig["scenes"].as_array().cloned().unwrap_or_default() {
            let sid = new_id("scn");
            let _ = c.execute(
                "INSERT INTO scenes (id, project_id, order_index, title, script_excerpt, visual_description, environment_characters, camera_framing, lighting_style, dialogue_audio, continuity_state, prompt, planned_duration_sec, continuation_mode, status, created_at, updated_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,'pendente',?15,?16)",
                params![
                    sid, new_pid, s["order_index"].as_i64().unwrap_or(1), s["title"].as_str().unwrap_or(""),
                    s["script_excerpt"].as_str().unwrap_or(""), s["visual_description"].as_str().unwrap_or(""),
                    s["environment_characters"].as_str().unwrap_or(""), s["camera_framing"].as_str().unwrap_or(""),
                    s["lighting_style"].as_str().unwrap_or(""), s["dialogue_audio"].as_str().unwrap_or(""),
                    s["continuity_state"].as_str().unwrap_or(""), s["prompt"].as_str().unwrap_or(""),
                    s["planned_duration_sec"].as_i64().unwrap_or(10), s["continuation_mode"].as_str().unwrap_or("continue"),
                    now, now
                ],
            );
        }
        Ok(())
    });
    state.db.recompute_dependencies(&new_pid);
    state.db.build_project_detail(&new_pid).map(Json).map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))
}

async fn archive_project(State(state): State<Arc<SharedState>>, AxPath(id): AxPath<String>, Json(body): Json<Value>) -> ApiResult {
    let archived = body["archived"].as_bool().ok_or_else(|| err_resp(StatusCode::BAD_REQUEST, "Informe o estado do arquivo."))?;
    let changed = state.db.with_conn(|db| {
        db.execute("UPDATE projects SET archived=?1 WHERE id=?2", params![archived, id]).map_err(|e| e.to_string())
    }).map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    if changed == 0 { return Err(err_resp(StatusCode::NOT_FOUND, "Projeto não encontrado.")); }
    Ok(Json(json!({ "archived": archived })))
}

async fn delete_project(State(state): State<Arc<SharedState>>, AxPath(id): AxPath<String>) -> ApiResult {
    if !id.strip_prefix("proj_").is_some_and(|suffix| !suffix.is_empty() && suffix.bytes().all(|v| v.is_ascii_alphanumeric())) {
        return Err(err_resp(StatusCode::NOT_FOUND, "Projeto não encontrado."));
    }
    let removed = state.db.with_conn(|db| {
        db.execute("DELETE FROM projects WHERE id=?1 AND NOT EXISTS(
            SELECT 1 FROM jobs WHERE project_id=?1 AND status IN ('pendente','processando'))", params![id])
            .map_err(|e| e.to_string())
    }).map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    if removed == 0 { return Err(err_resp(StatusCode::CONFLICT, "Projeto inexistente ou com trabalhos em andamento.")); }
    let path = state.cfg.read().unwrap().projects_dir().join(&id);
    if let Err(error) = std::fs::remove_dir_all(path) {
        if error.kind() != std::io::ErrorKind::NotFound {
            return Err(err_resp(StatusCode::INTERNAL_SERVER_ERROR, "Chat removido, mas não foi possível apagar todos os arquivos."));
        }
    }
    Ok(Json(json!({ "deleted": true, "project_id": id })))
}

async fn export_metadata(State(state): State<Arc<SharedState>>, AxPath(id): AxPath<String>) -> ApiResult {
    let detail = state.db.build_project_detail(&id).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))?;
    Ok(Json(json!({
        "schema": "omni-story-studio/project-metadata/v1",
        "exported_at": utc_now_iso(),
        "credentials_included": false,
        "project": detail
    })))
}

async fn import_script(State(state): State<Arc<SharedState>>, AxPath(id): AxPath<String>, mut multipart: Multipart) -> ApiResult {
    let _ = state.db.build_project_detail(&id).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))?;
    while let Some(field) = multipart.next_field().await.map_err(|e| err_resp(StatusCode::BAD_REQUEST, e.to_string()))? {
        let name = field.file_name().unwrap_or("roteiro.txt").to_string();
        let data = field.bytes().await.map_err(|e| err_resp(StatusCode::BAD_REQUEST, e.to_string()))?;
        let text = String::from_utf8_lossy(&data).to_string();
        let _ = state.db.with_conn(|c| {
            let _ = c.execute("UPDATE projects SET script_text=?1, updated_at=?2 WHERE id=?3", params![text, utc_now_iso(), id]);
            Ok(())
        });
        state.db.log_event(&id, &format!("Roteiro importado de '{}'.", safe_filename(&name, "roteiro.txt")), "info", None, None);
        break;
    }
    state.db.build_project_detail(&id).map(Json).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))
}

async fn plan_project(State(state): State<Arc<SharedState>>, AxPath(id): AxPath<String>, Json(body): Json<Value>) -> ApiResult {
    let proj = state.db.build_project_detail(&id).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))?;
    let use_ai = body["use_ai_if_available"].as_bool().unwrap_or(true);
    let replace = body["replace_existing"].as_bool().unwrap_or(true);
    let target_override = body["target_duration_seconds"].as_i64();
    let cfg = state.cfg.read().unwrap().clone();

    let plan_res = plan_with_gemini_or_fallback(&cfg, &proj, use_ai, target_override).await;
    if plan_res.scenes.is_empty() {
        return Err(err_resp(StatusCode::BAD_REQUEST, plan_res.note));
    }

    let now = utc_now_iso();
    let _ = state.db.with_conn(|c| {
        if replace {
            let _ = c.execute("DELETE FROM scenes WHERE project_id=?1", params![id]);
        }
        let base: i64 = c.query_row("SELECT COALESCE(MAX(order_index), 0) FROM scenes WHERE project_id=?1", params![id], |r| r.get(0)).unwrap_or(0);
        for (idx, sc) in plan_res.scenes.iter().enumerate() {
            let sid = new_id("scn");
            let _ = c.execute(
                "INSERT INTO scenes (id, project_id, order_index, title, script_excerpt, visual_description, environment_characters, camera_framing, lighting_style, dialogue_audio, continuity_state, prompt, planned_duration_sec, continuation_mode, status, created_at, updated_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,'pendente',?15,?16)",
                params![
                    sid, id, base + (idx as i64) + 1, sc.title, sc.script_excerpt, sc.visual_description,
                    sc.environment_characters, sc.camera_framing, sc.lighting_style, sc.dialogue_audio,
                    sc.continuity_state, sc.prompt, sc.planned_duration_sec, sc.continuation_mode, now, now
                ],
            );
        }
        let _ = c.execute("UPDATE projects SET status='planejado', updated_at=?1 WHERE id=?2", params![now, id]);
        Ok(())
    });
    state.db.recompute_dependencies(&id);
    state.db.log_event(&id, &format!("Plano criado com {} cena(s). {}", plan_res.scenes.len(), plan_res.note), "info", None, None);
    let mut detail = state.db.build_project_detail(&id).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))?;
    detail["planner_note"] = Value::String(plan_res.note);
    Ok(Json(detail))
}

async fn auto_produce(State(state): State<Arc<SharedState>>, AxPath(id): AxPath<String>, Json(body): Json<Value>) -> ApiResult {
    let prompt = body["prompt"].as_str().unwrap_or("").trim();
    if prompt.is_empty() {
        return Err(err_resp(StatusCode::BAD_REQUEST, "Cole um roteiro ou descreva o vídeo antes de iniciar."));
    }
    let existing = state.db.build_project_detail(&id).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))?;
    if existing["scenes"].as_array().map_or(false, |scenes| !scenes.is_empty()) {
        return Err(err_resp(StatusCode::CONFLICT, "A produção automática exige um projeto vazio para preservar as cenas existentes."));
    }
    let flow = body["provider"].as_str() == Some("flow_chrome") || existing["provider"] == "flow_chrome";
    if flow {
        let cfg = state.cfg.read().unwrap();
        if cfg.ffmpeg_path.is_none() || cfg.ffprobe_path.is_none() || crate::flow::script().is_none() {
            return Err(err_resp(StatusCode::BAD_REQUEST, "Para produzir no Flow, configure o controlador, FFmpeg e FFprobe."));
        }
    }
    let now = utc_now_iso();
    let target_dur = body["target_duration_seconds"].as_i64();
    let scene_dur = body["scene_duration_sec"].as_i64().unwrap_or(8).clamp(3, 15);
    let req_aspect = body["aspect_ratio"].as_str();
    let req_res = body["resolution"].as_str();
    let auto_export = body["auto_export"].as_bool().unwrap_or(true);
    if flow && (!matches!(req_aspect.or(existing["aspect_ratio"].as_str()), Some("16:9" | "9:16"))
        || !matches!(req_res.or(existing["resolution"].as_str()), Some("360p" | "720p"))) {
        return Err(err_resp(StatusCode::BAD_REQUEST, "Selecione 360p ou 720p, e 16:9 ou 9:16. O painel usa o download original do Flow."));
    }

    let _ = state.db.with_conn(|c| {
        let _ = c.execute(
            "UPDATE projects SET script_text=?1, default_scene_duration=?2, target_duration_seconds=?3, updated_at=?4 WHERE id=?5",
            params![prompt, scene_dur, target_dur, now, id],
        );
        if flow {
            c.execute("UPDATE projects SET provider='flow_chrome' WHERE id=?1", params![id]).map_err(|e| e.to_string())?;
        }
        if let Some(ar) = req_aspect {
            let _ = c.execute("UPDATE projects SET aspect_ratio=?1 WHERE id=?2", params![ar, id]);
        }
        if let Some(rs) = req_res {
            let _ = c.execute("UPDATE projects SET resolution=?1 WHERE id=?2", params![rs, id]);
        }
        Ok(())
    });

    let proj = state.db.build_project_detail(&id).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))?;
    let cfg = state.cfg.read().unwrap().clone();
    let plan_res = plan_with_gemini_or_fallback(&cfg, &proj, !flow, target_dur).await;
    if plan_res.scenes.is_empty() {
        return Err(err_resp(StatusCode::BAD_REQUEST, plan_res.note));
    }

    // Aplica resolução/proporção detectadas do prompt caso o usuário tenha deixado automático
    let _ = state.db.with_conn(|c| {
        if req_aspect.is_none() {
            if let Some(ref ar) = plan_res.detected_aspect_ratio {
                let _ = c.execute("UPDATE projects SET aspect_ratio=?1 WHERE id=?2", params![ar, id]);
            }
        }
        if req_res.is_none() {
            if let Some(ref rs) = plan_res.detected_resolution {
                let _ = c.execute("UPDATE projects SET resolution=?1 WHERE id=?2", params![rs, id]);
            }
        }
        let current: i64 = c.query_row("SELECT COUNT(*) FROM scenes WHERE project_id=?1", params![id], |row| row.get(0)).map_err(|e| e.to_string())?;
        if current != 0 { return Err("Já existem cenas neste projeto.".to_string()); }
        for (idx, sc) in plan_res.scenes.iter().enumerate() {
            let sid = new_id("scn");
            let _ = c.execute(
                "INSERT INTO scenes (id, project_id, order_index, title, script_excerpt, visual_description, environment_characters, camera_framing, lighting_style, dialogue_audio, continuity_state, prompt, planned_duration_sec, continuation_mode, status, created_at, updated_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,'pendente',?15,?16)",
                params![
                    sid, id, (idx as i64) + 1, sc.title, sc.script_excerpt, sc.visual_description,
                    sc.environment_characters, sc.camera_framing, sc.lighting_style, sc.dialogue_audio,
                    sc.continuity_state, sc.prompt, sc.planned_duration_sec, sc.continuation_mode, now, now
                ],
            );
        }
        // Se o prompt trouxe "Texto final na tela:", cria automaticamente o overlay nos últimos 3s!
        if let Some(ref ft) = plan_res.final_screen_text {
            let total_s: f64 = plan_res.scenes.iter().map(|s| s.planned_duration_sec as f64).sum();
            let start_s = (total_s - 3.0).max(0.0);
            let oid = new_id("ovl");
            let _ = c.execute("DELETE FROM overlays WHERE project_id=?1", params![id]);
            let _ = c.execute(
                "INSERT INTO overlays (id, project_id, kind, text, start_sec, duration_sec, position, font_family, font_size, color, bg_color, animation, created_at)
                 VALUES (?1,?2,'title',?3,?4,3.0,'center','Sans',42,'#FFFFFF','rgba(11,11,16,0.72)','fade',?5)",
                params![oid, id, ft, start_s, now],
            );
        }
        let _ = c.execute(
            "UPDATE projects SET status='planejado', auto_export=?1, updated_at=?2 WHERE id=?3",
            params![if auto_export { 1 } else { 0 }, now, id],
        );
        Ok(())
    }).map_err(|e| err_resp(StatusCode::CONFLICT, e))?;

    state.db.recompute_dependencies(&id);
    state.db.log_event(&id, &plan_res.note, "info", None, None);

    let updated = state.db.build_project_detail(&id).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))?;
    let pstat = provider_status_json(&cfg, updated["provider"].as_str().unwrap_or("gemini_api"));
    let mut enqueued = Vec::new();
    if pstat["configured"].as_bool().unwrap_or(false) {
        let sids: Vec<String> = updated["scenes"]
            .as_array()
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter_map(|s| s["id"].as_str().map(String::from))
            .collect();
        enqueued = enqueue_scenes(&state, &id, &sids);
        state.db.log_event(
            &id,
            &format!("Produção automática iniciada: {} cena(s) na fila; MP4 final será montado automaticamente ao concluir.", enqueued.len()),
            "info",
            None,
            None,
        );
    }

    let final_proj = state.db.build_project_detail(&id).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))?;
    Ok(Json(json!({
        "enqueued_jobs": enqueued,
        "provider_configured": pstat["configured"].as_bool().unwrap_or(false),
        "note": plan_res.note,
        "project": final_proj
    })))
}

async fn upload_asset(State(state): State<Arc<SharedState>>, AxPath(id): AxPath<String>, mut multipart: Multipart) -> ApiResult {
    let _ = state.db.build_project_detail(&id).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))?;
    let mut kind = String::from("reference_image");
    let mut file_name = String::from("arquivo");
    let mut file_bytes: Vec<u8> = Vec::new();
    let mut mime = String::from("application/octet-stream");

    while let Some(field) = multipart.next_field().await.map_err(|e| err_resp(StatusCode::BAD_REQUEST, e.to_string()))? {
        match field.name().unwrap_or("") {
            "kind" => kind = field.text().await.unwrap_or_else(|_| "reference_image".into()),
            "file" => {
                file_name = safe_filename(field.file_name().unwrap_or("arquivo"), "arquivo");
                mime = field.content_type().unwrap_or("application/octet-stream").to_string();
                file_bytes = field.bytes().await.map_err(|e| err_resp(StatusCode::BAD_REQUEST, e.to_string()))?.to_vec();
            }
            _ => {}
        }
    }
    if file_bytes.is_empty() {
        return Err(err_resp(StatusCode::BAD_REQUEST, "Arquivo vazio."));
    }
    let aid = new_id("ast");
    let cfg = state.cfg.read().unwrap().clone();
    let assets_dir = cfg.projects_dir().join(&id).join("assets");
    let _ = std::fs::create_dir_all(&assets_dir);
    let target = assets_dir.join(format!("{aid}_{file_name}"));
    std::fs::write(&target, &file_bytes).map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let now = utc_now_iso();
    let _ = state.db.with_conn(|c| {
        let _ = c.execute(
            "INSERT INTO assets (id, project_id, kind, filename, stored_path, mime_type, size_bytes, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
            params![aid, id, kind, file_name, target.to_string_lossy().to_string(), mime, file_bytes.len() as i64, now],
        );
        if kind == "narration" {
            let _ = c.execute("UPDATE projects SET narration_asset_id=?1, updated_at=?2 WHERE id=?3", params![aid, now, id]);
        } else if kind == "soundtrack" {
            let _ = c.execute("UPDATE projects SET soundtrack_asset_id=?1, updated_at=?2 WHERE id=?3", params![aid, now, id]);
        }
        Ok(())
    });
    state.db.build_project_detail(&id).map(Json).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))
}

async fn delete_asset(State(state): State<Arc<SharedState>>, AxPath((id, aid)): AxPath<(String, String)>) -> ApiResult {
    let _ = state.db.with_conn(|c| {
        if let Ok(p) = c.query_row("SELECT stored_path FROM assets WHERE id=?1 AND project_id=?2", params![aid, id], |r| r.get::<_, String>(0)) {
            let _ = std::fs::remove_file(p);
        }
        let _ = c.execute("DELETE FROM assets WHERE id=?1 AND project_id=?2", params![aid, id]);
        Ok(())
    });
    state.db.build_project_detail(&id).map(Json).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))
}

async fn create_scene(State(state): State<Arc<SharedState>>, AxPath(id): AxPath<String>, Json(body): Json<Value>) -> ApiResult {
    let sid = new_id("scn");
    let now = utc_now_iso();
    let _ = state.db.with_conn(|c| {
        let mx: i64 = c.query_row("SELECT COALESCE(MAX(order_index), 0) FROM scenes WHERE project_id=?1", params![id], |r| r.get(0)).unwrap_or(0);
        c.execute(
            "INSERT INTO scenes (id, project_id, order_index, title, script_excerpt, visual_description, prompt, planned_duration_sec, continuation_mode, status, created_at, updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,'pendente',?10,?11)",
            params![
                sid, id, mx + 1,
                body["title"].as_str().unwrap_or("Nova Cena"),
                body["script_excerpt"].as_str().unwrap_or(""),
                body["visual_description"].as_str().unwrap_or(""),
                body["prompt"].as_str().unwrap_or("Descreva a cena."),
                body["planned_duration_sec"].as_i64().unwrap_or(10).clamp(3, 15),
                body["continuation_mode"].as_str().unwrap_or("continue"),
                now, now
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    });
    state.db.recompute_dependencies(&id);
    state.db.build_project_detail(&id).map(Json).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))
}

async fn update_scene(State(state): State<Arc<SharedState>>, AxPath((id, sid)): AxPath<(String, String)>, Json(body): Json<Value>) -> ApiResult {
    let order_idx: i64 = state
        .db
        .with_conn(|c| c.query_row("SELECT order_index FROM scenes WHERE id=?1 AND project_id=?2", params![sid, id], |r| r.get(0)).map_err(|e| e.to_string()))
        .map_err(|_| err_resp(StatusCode::NOT_FOUND, "Cena não encontrada."))?;
    let now = utc_now_iso();
    let _ = state.db.with_conn(|c| {
        for k in ["title", "script_excerpt", "visual_description", "environment_characters", "camera_framing", "lighting_style", "dialogue_audio", "continuity_state", "prompt", "continuation_mode", "active_version_id"] {
            if let Some(v) = body[k].as_str() {
                let _ = c.execute(&format!("UPDATE scenes SET {k}=?1, updated_at=?2 WHERE id=?3"), params![v, now, sid]);
            }
        }
        if let Some(v) = body["planned_duration_sec"].as_i64() {
            let _ = c.execute("UPDATE scenes SET planned_duration_sec=?1, updated_at=?2 WHERE id=?3", params![v.clamp(3, 15), now, sid]);
        }
        if let Some(v) = body["audio_muted"].as_bool() {
            let _ = c.execute("UPDATE scenes SET audio_muted=?1, updated_at=?2 WHERE id=?3", params![if v { 1 } else { 0 }, now, sid]);
        }
        if let Some(v) = body["audio_volume"].as_f64() {
            let _ = c.execute("UPDATE scenes SET audio_volume=?1, updated_at=?2 WHERE id=?3", params![v, now, sid]);
        }
        if let Some(v) = body["trim_start_sec"].as_f64() {
            let _ = c.execute("UPDATE scenes SET trim_start_sec=?1, updated_at=?2 WHERE id=?3", params![v.max(0.0), now, sid]);
        }
        if body.get("trim_end_sec").is_some() {
            let _ = c.execute("UPDATE scenes SET trim_end_sec=?1, updated_at=?2 WHERE id=?3", params![body["trim_end_sec"].as_f64(), now, sid]);
        }
        Ok(())
    });
    if body.get("continuation_mode").is_some() {
        state.db.recompute_dependencies(&id);
    }
    if body.get("prompt").is_some() || body.get("active_version_id").is_some() {
        state.db.mark_downstream_stale(&id, order_idx, &format!("A cena {order_idx} foi alterada."));
    }
    state.db.build_project_detail(&id).map(Json).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))
}

async fn delete_scene(State(state): State<Arc<SharedState>>, AxPath((id, sid)): AxPath<(String, String)>) -> ApiResult {
    let _ = state.db.with_conn(|c| {
        let _ = c.execute("DELETE FROM scenes WHERE id=?1 AND project_id=?2", params![sid, id]);
        Ok(())
    });
    state.db.recompute_dependencies(&id);
    state.db.build_project_detail(&id).map(Json).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))
}

async fn reorder_scenes(State(state): State<Arc<SharedState>>, AxPath(id): AxPath<String>, Json(body): Json<Value>) -> ApiResult {
    let ids = body["scene_ids"].as_array().cloned().unwrap_or_default();
    let _ = state.db.with_conn(|c| {
        for (i, sid) in ids.iter().enumerate() {
            if let Some(s) = sid.as_str() {
                let _ = c.execute("UPDATE scenes SET order_index=?1, updated_at=?2 WHERE id=?3 AND project_id=?4", params![(i + 1) as i64, utc_now_iso(), s, id]);
            }
        }
        Ok(())
    });
    state.db.recompute_dependencies(&id);
    state.db.build_project_detail(&id).map(Json).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))
}

fn enqueue_scenes(state: &SharedState, project_id: &str, scene_ids: &[String]) -> Vec<String> {
    let now = utc_now_iso();
    let max_ret = state.cfg.read().unwrap().max_retries;
    let mut created = Vec::new();
    let _ = state.db.with_conn(|c| {
        for sid in scene_ids {
            let exists: i64 = c
                .query_row("SELECT COUNT(*) FROM jobs WHERE project_id=?1 AND scene_id=?2 AND job_type='generate_scene' AND status IN ('pendente','processando')", params![project_id, sid], |r| r.get(0))
                .unwrap_or(0);
            if exists > 0 { continue; }
            let jid = new_id("job");
            let _ = c.execute(
                "INSERT INTO jobs (id, project_id, scene_id, job_type, status, stage, max_attempts, created_at, updated_at) VALUES (?1,?2,?3,'generate_scene','pendente','na_fila',?4,?5,?6)",
                params![jid, project_id, sid, max_ret, now, now],
            );
            let _ = c.execute("UPDATE scenes SET status='pendente', error_message='', updated_at=?1 WHERE id=?2", params![now, sid]);
            created.push(jid);
        }
        let _ = c.execute("UPDATE projects SET queue_paused=0, updated_at=?1 WHERE id=?2", params![now, project_id]);
        Ok(())
    });
    created
}

async fn preflight(State(state): State<Arc<SharedState>>, AxPath(id): AxPath<String>) -> ApiResult {
    let proj = state.db.build_project_detail(&id).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))?;
    let cfg = state.cfg.read().unwrap().clone();
    let pid = proj["provider"].as_str().unwrap_or("gemini_api");
    let pstat = provider_status_json(&cfg, pid);
    let scenes = proj["scenes"].as_array().cloned().unwrap_or_default();
    let pending: Vec<_> = scenes.iter().filter(|s| s["status"].as_str() != Some("concluido")).collect();
    let total_sec: i64 = pending.iter().map(|s| s["planned_duration_sec"].as_i64().unwrap_or(10)).sum();
    let is_demo = pid == "demo_local";
    Ok(Json(json!({
        "provider_status": pstat,
        "total_scenes": scenes.len(),
        "pending_scenes": pending.len(),
        "planned_duration_sec": total_sec,
        "cost_estimate": {
            "estimable": is_demo,
            "approximate": true,
            "scene_count": pending.len(),
            "total_planned_sec": total_sec,
            "resolution": proj["resolution"],
            "message": if is_demo {
                "MODO DEMONSTRAÇÃO LOCAL: custo R$ 0,00 (execução local com FFmpeg)."
            } else {
                "Custo não pôde ser estimado automaticamente. Consulte a tabela oficial de preços da Gemini API."
            },
            "pricing_url": "https://ai.google.dev/gemini-api/docs/pricing"
        },
        "continuity_disclaimer": "A continuidade é probabilística e não garante personagens ou cenários idênticos."
    })))
}

async fn start_production(State(state): State<Arc<SharedState>>, AxPath(id): AxPath<String>, Json(body): Json<Value>) -> ApiResult {
    let proj = state.db.build_project_detail(&id).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))?;
    let cfg = state.cfg.read().unwrap().clone();
    let pstat = provider_status_json(&cfg, proj["provider"].as_str().unwrap_or("gemini_api"));
    if !pstat["configured"].as_bool().unwrap_or(false) {
        return Err(err_resp(StatusCode::BAD_REQUEST, format!("Configuração necessária: {}", pstat["summary"].as_str().unwrap_or(""))));
    }
    let scenes = proj["scenes"].as_array().cloned().unwrap_or_default();
    let start_id = body["start_scene_id"].as_str();
    let regen_done = body["regenerate_completed"].as_bool().unwrap_or(false);
    let slice: &[Value] = if let Some(sid) = start_id {
        let pos = scenes.iter().position(|s| s["id"].as_str() == Some(sid)).unwrap_or(0);
        &scenes[pos..]
    } else {
        &scenes
    };
    let target_ids: Vec<String> = slice
        .iter()
        .filter(|s| regen_done || s["status"].as_str() != Some("concluido") || s["stale"].as_bool().unwrap_or(false))
        .filter_map(|s| s["id"].as_str().map(String::from))
        .collect();
    if target_ids.is_empty() {
        return Err(err_resp(StatusCode::BAD_REQUEST, "Todas as cenas selecionadas já estão concluídas."));
    }
    let jobs = enqueue_scenes(&state, &id, &target_ids);
    state.db.log_event(&id, &format!("{} cena(s) adicionada(s) à fila.", jobs.len()), "info", None, None);
    let updated = state.db.build_project_detail(&id).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))?;
    Ok(Json(json!({ "enqueued_jobs": jobs, "project": updated })))
}

async fn regenerate_scene(State(state): State<Arc<SharedState>>, AxPath((id, sid)): AxPath<(String, String)>) -> ApiResult {
    let proj = state.db.build_project_detail(&id).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))?;
    let cfg = state.cfg.read().unwrap().clone();
    let pstat = provider_status_json(&cfg, proj["provider"].as_str().unwrap_or("gemini_api"));
    if !pstat["configured"].as_bool().unwrap_or(false) {
        return Err(err_resp(StatusCode::BAD_REQUEST, format!("Configuração necessária: {}", pstat["summary"].as_str().unwrap_or(""))));
    }
    let jobs = enqueue_scenes(&state, &id, &[sid]);
    let updated = state.db.build_project_detail(&id).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))?;
    Ok(Json(json!({ "enqueued_jobs": jobs, "project": updated })))
}

async fn regenerate_stale(State(state): State<Arc<SharedState>>, AxPath(id): AxPath<String>) -> ApiResult {
    let proj = state.db.build_project_detail(&id).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))?;
    let stale_ids: Vec<String> = proj["scenes"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|s| s["stale"].as_bool().unwrap_or(false))
        .filter_map(|s| s["id"].as_str().map(String::from))
        .collect();
    if stale_ids.is_empty() {
        return Err(err_resp(StatusCode::BAD_REQUEST, "Nenhuma cena desatualizada."));
    }
    let jobs = enqueue_scenes(&state, &id, &stale_ids);
    let updated = state.db.build_project_detail(&id).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))?;
    Ok(Json(json!({ "enqueued_jobs": jobs, "project": updated })))
}

async fn pause_production(State(state): State<Arc<SharedState>>, AxPath(id): AxPath<String>) -> ApiResult {
    let _ = state.db.with_conn(|c| {
        let _ = c.execute("UPDATE projects SET queue_paused=1, updated_at=?1 WHERE id=?2", params![utc_now_iso(), id]);
        Ok(())
    });
    state.db.log_event(&id, "Agendamento pausado.", "warning", None, None);
    state.db.build_project_detail(&id).map(Json).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))
}

async fn resume_production(State(state): State<Arc<SharedState>>, AxPath(id): AxPath<String>) -> ApiResult {
    let _ = state.db.with_conn(|c| {
        let _ = c.execute("UPDATE projects SET queue_paused=0, updated_at=?1 WHERE id=?2", params![utc_now_iso(), id]);
        Ok(())
    });
    state.db.log_event(&id, "Agendamento retomado.", "info", None, None);
    state.db.build_project_detail(&id).map(Json).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))
}

async fn cancel_job(State(state): State<Arc<SharedState>>, AxPath((id, jid)): AxPath<(String, String)>) -> ApiResult {
    let (status, dispatched, sid): (String, i64, Option<String>) = state
        .db
        .with_conn(|c| c.query_row("SELECT status, provider_dispatched, scene_id FROM jobs WHERE id=?1 AND project_id=?2", params![jid, id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).map_err(|e| e.to_string()))
        .map_err(|_| err_resp(StatusCode::NOT_FOUND, "Tarefa não encontrada."))?;
    let now = utc_now_iso();
    let (imm, warn, msg) = if status == "pendente" {
        let _ = state.db.with_conn(|c| {
            let _ = c.execute("UPDATE jobs SET status='cancelado', stage='cancelado', cancel_requested=1, updated_at=?1 WHERE id=?2", params![now, jid]);
            if let Some(ref s) = sid {
                let _ = c.execute("UPDATE scenes SET status='cancelado', updated_at=?1 WHERE id=?2", params![now, s]);
            }
            Ok(())
        });
        (true, Value::Null, "Tarefa pendente cancelada antes do envio ao provedor.".to_string())
    } else if status == "processando" {
        let _ = state.db.with_conn(|c| {
            let _ = c.execute("UPDATE jobs SET cancel_requested=1, updated_at=?1 WHERE id=?2", params![now, jid]);
            Ok(())
        });
        let w = if dispatched != 0 {
            "A solicitação já foi enviada ao provedor externo e pode não ser cancelável remotamente."
        } else {
            "Cancelamento solicitado."
        };
        (false, Value::String(w.to_string()), w.to_string())
    } else {
        (false, Value::Null, format!("Tarefa já está em '{status}'."))
    };
    let updated = state.db.build_project_detail(&id).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))?;
    Ok(Json(json!({ "cancelled_immediately": imm, "warning": warn, "message": msg, "project": updated })))
}

async fn create_overlay(State(state): State<Arc<SharedState>>, AxPath(id): AxPath<String>, Json(body): Json<Value>) -> ApiResult {
    let oid = new_id("ovl");
    let _ = state.db.with_conn(|c| {
        let _ = c.execute(
            "INSERT INTO overlays (id, project_id, kind, text, start_sec, duration_sec, position, font_family, font_size, color, bg_color, animation, created_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",
            params![
                oid, id,
                body["kind"].as_str().unwrap_or("subtitle"),
                body["text"].as_str().unwrap_or(""),
                body["start_sec"].as_f64().unwrap_or(0.0),
                body["duration_sec"].as_f64().unwrap_or(4.0),
                body["position"].as_str().unwrap_or("bottom"),
                body["font_family"].as_str().unwrap_or("Sans"),
                body["font_size"].as_i64().unwrap_or(36),
                body["color"].as_str().unwrap_or("#FFFFFF"),
                body["bg_color"].as_str().unwrap_or("rgba(11,11,16,0.65)"),
                body["animation"].as_str().unwrap_or("fade"),
                utc_now_iso()
            ],
        );
        Ok(())
    });
    state.db.build_project_detail(&id).map(Json).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))
}

async fn delete_overlay(State(state): State<Arc<SharedState>>, AxPath((id, oid)): AxPath<(String, String)>) -> ApiResult {
    let _ = state.db.with_conn(|c| {
        let _ = c.execute("DELETE FROM overlays WHERE id=?1 AND project_id=?2", params![oid, id]);
        Ok(())
    });
    state.db.build_project_detail(&id).map(Json).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))
}

async fn create_export(State(state): State<Arc<SharedState>>, AxPath(id): AxPath<String>, Json(body): Json<Value>) -> ApiResult {
    let cfg = state.cfg.read().unwrap().clone();
    if cfg.ffmpeg_path.is_none() || cfg.ffprobe_path.is_none() {
        return Err(err_resp(StatusCode::BAD_REQUEST, "FFmpeg e FFprobe são obrigatórios para exportar MP4."));
    }
    let mut fname = safe_filename(body["filename"].as_str().unwrap_or("video_final.mp4"), "video_final.mp4");
    if !fname.to_lowercase().ends_with(".mp4") {
        fname.push_str(".mp4");
    }
    let subdir = safe_filename(body["destination_subdir"].as_str().unwrap_or("exports"), "exports");
    let overwrite = body["overwrite"].as_bool().unwrap_or(false);
    let quality = body["quality"].as_str().unwrap_or("alta");

    let exp_dir = cfg.projects_dir().join(&id).join(&subdir);
    let _ = std::fs::create_dir_all(&exp_dir);
    let out_path = exp_dir.join(&fname);
    if out_path.exists() && !overwrite {
        return Err(err_resp(StatusCode::CONFLICT, format!("Arquivo '{fname}' já existe. Marque sobrescrever ou altere o nome.")));
    }

    let eid = new_id("exp");
    let jid = new_id("job");
    let now = utc_now_iso();
    let _ = state.db.with_conn(|c| {
        let _ = c.execute(
            "INSERT INTO exports (id, project_id, job_id, filename, output_path, quality, status, progress_pct, created_at, updated_at) VALUES (?1,?2,?3,?4,?5,?6,'pendente',0.0,?7,?8)",
            params![eid, id, jid, fname, out_path.to_string_lossy().to_string(), quality, now, now],
        );
        let _ = c.execute(
            "INSERT INTO jobs (id, project_id, scene_id, job_type, status, stage, progress_pct, payload_json, created_at, updated_at) VALUES (?1,?2,NULL,'export_mp4','pendente','na_fila',0.0,?3,?4,?5)",
            params![jid, id, json!({"export_id": eid}).to_string(), now, now],
        );
        Ok(())
    });
    let updated = state.db.build_project_detail(&id).map_err(|e| err_resp(StatusCode::NOT_FOUND, e))?;
    Ok(Json(json!({ "export_id": eid, "job_id": jid, "project": updated })))
}

async fn download_export(State(state): State<Arc<SharedState>>, AxPath((id, eid)): AxPath<(String, String)>) -> Response {
    let row = state.db.with_conn(|c| {
        c.query_row("SELECT output_path, filename FROM exports WHERE id=?1 AND project_id=?2", params![eid, id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())
    });
    match row {
        Ok((path, fname)) => match std::fs::read(&path) {
            Ok(bytes) => (
                StatusCode::OK,
                [
                    (header::CONTENT_TYPE, "video/mp4".to_string()),
                    (header::CONTENT_DISPOSITION, format!("attachment; filename=\"{fname}\"")),
                ],
                bytes,
            )
                .into_response(),
            Err(_) => (StatusCode::NOT_FOUND, "Arquivo MP4 não encontrado.").into_response(),
        },
        Err(_) => (StatusCode::NOT_FOUND, "Exportação não encontrada.").into_response(),
    }
}

async fn playback_file(path: String, request: axum::extract::Request) -> Response {
    match tower_http::services::ServeFile::new(path).try_call(request).await {
        Ok(file) => file.into_response(),
        Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, "Não foi possível reproduzir o vídeo.").into_response(),
    }
}

async fn preview_export(
    State(state): State<Arc<SharedState>>, AxPath((id, eid)): AxPath<(String, String)>,
    request: axum::extract::Request,
) -> Response {
    let path = state.db.with_conn(|db| {
        db.query_row("SELECT output_path FROM exports WHERE id=?1 AND project_id=?2 AND status='concluido'",
            params![eid, id], |row| row.get::<_, String>(0)).map_err(|e| e.to_string())
    });
    match path {
        Ok(path) => playback_file(path, request).await,
        Err(_) => (StatusCode::NOT_FOUND, "Exportação concluída não encontrada.").into_response(),
    }
}

async fn serve_version(
    State(state): State<Arc<SharedState>>, AxPath((id, vid)): AxPath<(String, String)>,
    request: axum::extract::Request,
) -> Response {
    let path = state.db.with_conn(|db| {
        db.query_row("SELECT file_path FROM scene_versions WHERE id=?1 AND project_id=?2",
            params![vid, id], |row| row.get::<_, String>(0)).map_err(|e| e.to_string())
    });
    match path {
        Ok(path) => playback_file(path, request).await,
        Err(_) => (StatusCode::NOT_FOUND, "Versão não encontrada.").into_response(),
    }
}

async fn serve_asset(State(state): State<Arc<SharedState>>, AxPath((id, aid)): AxPath<(String, String)>) -> Response {
    let row = state.db.with_conn(|c| {
        c.query_row("SELECT stored_path, mime_type FROM assets WHERE id=?1 AND project_id=?2", params![aid, id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())
    });
    match row {
        Ok((p, mime)) => match std::fs::read(&p) {
            Ok(bytes) => (StatusCode::OK, [(header::CONTENT_TYPE, mime)], bytes).into_response(),
            Err(_) => (StatusCode::NOT_FOUND, "Arquivo não encontrado.").into_response(),
        },
        Err(_) => (StatusCode::NOT_FOUND, "Ativo não encontrado.").into_response(),
    }
}

async fn serve_embedded_frontend(uri: axum::http::Uri) -> Response {
    let clean = uri.path().trim_start_matches('/');
    if clean.starts_with("api/") {
        return (StatusCode::NOT_FOUND, "Rota de API não encontrada.").into_response();
    }
    let key = if clean.is_empty() { "index.html" } else { clean };
    if let Some((mime, bytes)) = get_embedded_asset(key) {
        return (StatusCode::OK, [(header::CONTENT_TYPE, mime)], bytes).into_response();
    }
    if let Some((mime, bytes)) = get_embedded_asset("index.html") {
        return (StatusCode::OK, [(header::CONTENT_TYPE, mime)], bytes).into_response();
    }
    (StatusCode::NOT_FOUND, "Front-end embutido não encontrado.").into_response()
}
