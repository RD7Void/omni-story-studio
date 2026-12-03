// rust-panel/src/worker.rs
use crate::config::{sanitize_secret_text, AppConfig};
use crate::db::{new_id, utc_now_iso, Db};
use crate::media::{
    assemble_and_export, extract_extension_delta, extract_last_frame, extract_tail_clip, probe_media, ClipSpec,
};
use crate::providers::{execute_generation, provider_status_json, GenerationRequest};
use chrono::{Duration as ChronoDuration, Utc};
use rusqlite::params;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use std::time::Duration;

pub struct SharedState {
    pub db: Db,
    pub cfg: RwLock<AppConfig>,
}

pub fn spawn_worker(state: Arc<SharedState>) {
    state.db.recover_interrupted_jobs();
    tokio::spawn(async move {
        loop {
            let _ = process_next_pending_job(state.clone()).await;
            tokio::time::sleep(Duration::from_millis(750)).await;
        }
    });
}

async fn process_next_pending_job(state: Arc<SharedState>) -> Result<(), String> {
    let now = utc_now_iso();
    let candidate: Option<(String, String, Option<String>, String, String, i64, i64)> = state.db.with_conn(|c| {
        let mut stmt = c
            .prepare(
                "SELECT j.id, j.project_id, j.scene_id, j.job_type, j.payload_json, j.attempts, j.max_attempts
                 FROM jobs j
                 JOIN projects p ON p.id = j.project_id
                 WHERE j.status = 'pendente'
                   AND (j.next_retry_at IS NULL OR j.next_retry_at <= ?1)
                   AND (j.job_type != 'generate_scene' OR p.queue_paused = 0)
                 ORDER BY j.created_at ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows: Vec<_> = stmt
            .query_map(params![now], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, i64>(5)?,
                    r.get::<_, i64>(6)?,
                ))
            })
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect();

        for item in rows {
            if item.3 == "generate_scene" {
                if let Some(ref sid) = item.2 {
                    let ready = is_scene_ready(c, &item.1, sid);
                    if ready == 0 {
                        continue;
                    }
                    if ready == -1 {
                        let msg = "Cena anterior dependente falhou ou foi cancelada.";
                        let _ = c.execute(
                            "UPDATE jobs SET status='falhou', stage='falhou', error_message=?1, updated_at=?2 WHERE id=?3",
                            params![msg, now, item.0],
                        );
                        let _ = c.execute(
                            "UPDATE scenes SET status='falhou', error_message=?1, updated_at=?2 WHERE id=?3",
                            params![msg, now, sid],
                        );
                        continue;
                    }
                }
            }
            let updated = c
                .execute(
                    "UPDATE jobs SET status='processando', stage='preparando', updated_at=?1 WHERE id=?2 AND status='pendente'",
                    params![now, item.0],
                )
                .unwrap_or(0);
            if updated > 0 {
                return Ok(Some(item));
            }
        }
        Ok(None)
    })?;

    let Some((job_id, project_id, scene_id, job_type, payload_json, attempts, max_attempts)) = candidate else {
        return Ok(());
    };

    if job_type == "generate_scene" {
        if let Some(sid) = scene_id {
            run_generate_scene(state, job_id, project_id, sid, attempts, max_attempts).await;
        }
    } else if job_type == "export_mp4" {
        run_export_mp4(state, job_id, project_id, payload_json).await;
    }
    Ok(())
}

/// 1 = pronto, 0 = aguardando cena anterior, -1 = anterior falhou
fn is_scene_ready(c: &rusqlite::Connection, project_id: &str, scene_id: &str) -> i32 {
    let mut stmt = match c.prepare("SELECT id, continuation_mode, status, active_version_id FROM scenes WHERE project_id=?1 ORDER BY order_index ASC") {
        Ok(s) => s,
        Err(_) => return 1,
    };
    let rows: Vec<(String, String, String, Option<String>)> = stmt
        .query_map(params![project_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .ok()
        .map(|m| m.filter_map(Result::ok).collect())
        .unwrap_or_default();

    let Some(idx) = rows.iter().position(|r| r.0 == scene_id) else {
        return 1;
    };
    if idx == 0 || rows[idx].1 == "new_scene" {
        return 1;
    }
    let prev = &rows[idx - 1];
    if prev.2 == "falhou" || prev.2 == "cancelado" {
        return -1;
    }
    if prev.2 == "concluido" && prev.3.is_some() {
        1
    } else {
        0
    }
}

async fn run_generate_scene(
    state: Arc<SharedState>,
    job_id: String,
    project_id: String,
    scene_id: String,
    attempts: i64,
    max_attempts: i64,
) {
    let cfg = state.cfg.read().unwrap().clone();
    let now = utc_now_iso();
    let _ = state.db.with_conn(|c| {
        let _ = c.execute("UPDATE scenes SET status='processando', error_message='', updated_at=?1 WHERE id=?2", params![now, scene_id]);
        let _ = c.execute("UPDATE projects SET status='produzindo', updated_at=?1 WHERE id=?2", params![now, project_id]);
        Ok(())
    });

    let detail = match state.db.build_project_detail(&project_id) {
        Ok(d) => d,
        Err(e) => {
            mark_failed(&state, &job_id, &project_id, Some(&scene_id), &e);
            return;
        }
    };

    let scenes = detail["scenes"].as_array().cloned().unwrap_or_default();
    let Some(scene_idx) = scenes.iter().position(|s| s["id"].as_str() == Some(scene_id.as_str())) else {
        mark_failed(&state, &job_id, &project_id, Some(&scene_id), "Cena não encontrada.");
        return;
    };
    let scene = &scenes[scene_idx];
    let provider_id = detail["provider"].as_str().unwrap_or("gemini_api").to_string();
    let model_id = detail["model_id"].as_str().unwrap_or(&cfg.omni_model_id).to_string();
    let caps = &provider_status_json(&cfg, &provider_id)["capabilities"];
    let max_seq_sec = caps["max_sequence_cumulative_sec"].as_f64().unwrap_or(30.0);
    let ext_ctx_sec = caps["extension_context_window_sec"].as_f64().unwrap_or(10.0);
    let supports_ext = caps["supports_extension"].as_bool().unwrap_or(false);
    let supports_prev_id = caps["supports_previous_interaction_id"].as_bool().unwrap_or(false);
    let supports_r2v = caps["supports_reference_videos"].as_bool().unwrap_or(false);
    let supports_ff = caps["supports_first_frame_fallback"].as_bool().unwrap_or(true);

    let mut planned_dur = scene["planned_duration_sec"].as_i64().unwrap_or(10).clamp(3, 15);
    let proj_dir = cfg.projects_dir().join(&project_id);
    let scenes_dir = proj_dir.join("scenes").join(&scene_id);
    let temp_dir = proj_dir.join("temp").join(&job_id);
    let _ = std::fs::create_dir_all(&scenes_dir);
    let _ = std::fs::create_dir_all(&temp_dir);

    let ref_images: Vec<PathBuf> = state
        .db
        .with_conn(|c| {
            let mut st = c.prepare("SELECT stored_path FROM assets WHERE project_id=?1 AND kind='reference_image'").map_err(|e| e.to_string())?;
            let list = st.query_map(params![project_id], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .map(PathBuf::from)
                .filter(|p| p.is_file())
                .collect();
            Ok(list)
        })
        .unwrap_or_default();

    let mut operation_mode = "text_to_video".to_string();
    let mut previous_interaction_id: Option<String> = None;
    let mut source_video_path: Option<PathBuf> = None;
    let mut reference_video_paths: Vec<PathBuf> = Vec::new();
    let mut first_frame_path: Option<PathBuf> = None;
    let mut sequence_index: i64 = 1;
    let mut cumulative_before: f64 = 0.0;
    let mut prior_dur_for_delta: f64 = 0.0;
    let mut extra_notice = String::new();

    let cmode = scene["continuation_mode"].as_str().unwrap_or("continue");
    if scene_idx > 0 && cmode != "new_scene" {
        if let Some(prev_vid) = scenes[scene_idx - 1]["active_version_id"].as_str() {
            if let Ok((prev_file_str, prev_int_id, prev_seq, prev_cum, prev_dur)) = state.db.with_conn(|c| {
                c.query_row(
                    "SELECT file_path, interaction_id, sequence_index, cumulative_duration_sec, duration_sec FROM scene_versions WHERE id=?1",
                    params![prev_vid],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, i64>(2)?, r.get::<_, f64>(3)?, r.get::<_, f64>(4)?)),
                )
                .map_err(|e| e.to_string())
            }) {
                let prev_file = PathBuf::from(&prev_file_str);
                prior_dur_for_delta = prev_dur;
                let can_extend = cmode == "continue" && supports_ext && (prev_cum + (planned_dur.min(10) as f64) <= max_seq_sec);
                if provider_id == "flow_chrome" && cmode == "continue" {
                    if !prev_file.is_file() || prev_int_id.is_none() {
                        mark_failed(&state, &job_id, &project_id, Some(&scene_id),
                            "A cena anterior precisa ter um clipe identificado no Flow antes de ser estendida.");
                        return;
                    }
                    operation_mode = "flow_extend".into();
                    previous_interaction_id = prev_int_id;
                    source_video_path = Some(prev_file);
                    cumulative_before = prev_cum.max(prev_dur);
                } else if can_extend {
                    sequence_index = prev_seq;
                    cumulative_before = prev_cum;
                    planned_dur = planned_dur.clamp(3, 10);
                    if supports_prev_id && prev_int_id.is_some() {
                        operation_mode = "extend_interaction".into();
                        previous_interaction_id = prev_int_id;
                    } else if prev_file.is_file() {
                        if let Ok(tail) = extract_tail_clip(&cfg, &prev_file, &temp_dir.join("tail_10s.mp4"), ext_ctx_sec) {
                            source_video_path = Some(tail);
                            operation_mode = "extend_upload".into();
                        }
                    }
                } else {
                    sequence_index = prev_seq + 1;
                    cumulative_before = 0.0;
                    if cmode == "last_frame" && prev_file.is_file() && supports_ff {
                        if let Ok(ff) = extract_last_frame(&cfg, &prev_file, &temp_dir.join("last_frame.png")) {
                            first_frame_path = Some(ff);
                            operation_mode = "first_frame_fallback".into();
                            extra_notice = format!("Nova sequência #{sequence_index} iniciada a partir do último quadro.");
                        }
                    } else if supports_r2v && prev_file.is_file() {
                        if let Ok(tail) = extract_tail_clip(&cfg, &prev_file, &temp_dir.join("r2v_tail.mp4"), ext_ctx_sec.min(10.0)) {
                            reference_video_paths.push(tail);
                            operation_mode = "reference_video".into();
                            extra_notice = format!("Limite de {max_seq_sec:.0}s atingido: nova sequência #{sequence_index} iniciada com vídeo de referência (R2V).");
                        }
                    } else if supports_ff && prev_file.is_file() {
                        if let Ok(ff) = extract_last_frame(&cfg, &prev_file, &temp_dir.join("last_frame.png")) {
                            first_frame_path = Some(ff);
                            operation_mode = "first_frame_fallback".into();
                            extra_notice = format!("Nova sequência #{sequence_index} iniciada via fallback de último quadro.");
                        }
                    }
                }
            }
        }
    }

    let next_ver: i64 = state
        .db
        .with_conn(|c| {
            c.query_row("SELECT COALESCE(MAX(version_number), 0) + 1 FROM scene_versions WHERE scene_id=?1", params![scene_id], |r| r.get(0))
                .map_err(|e| e.to_string())
        })
        .unwrap_or(1);

    let raw_out = scenes_dir.join(format!("v{next_ver:02}_raw.mp4"));
    let final_out = scenes_dir.join(format!("v{next_ver:02}.mp4"));

    let _ = state.db.with_conn(|c| {
        let _ = c.execute(
            "UPDATE jobs SET provider_dispatched=1, stage=?1, updated_at=?2 WHERE id=?3",
            params![format!("aguardando_provedor ({operation_mode})"), utc_now_iso(), job_id],
        );
        Ok(())
    });
    state.db.log_event(
        &project_id,
        &format!("Gerando cena {} ('{}') [{}].", scene["order_index"], scene["title"].as_str().unwrap_or(""), operation_mode),
        "info",
        Some(&scene_id),
        Some(&job_id),
    );

    let gen_req = GenerationRequest {
        project_id: project_id.clone(),
        flow_asset: format!("{scene_id}-v{next_ver}"),
        flow_prior_duration: cumulative_before,
        scene_index: scene["order_index"].as_i64().unwrap_or(1),
        scene_title: scene["title"].as_str().unwrap_or("Cena").to_string(),
        prompt: scene["prompt"].as_str().unwrap_or("").to_string(),
        model_id,
        aspect_ratio: detail["aspect_ratio"].as_str().unwrap_or("16:9").to_string(),
        resolution: detail["resolution"].as_str().unwrap_or("720p").to_string(),
        duration_sec: planned_dur,
        output_path: raw_out.clone(),
        operation_mode: operation_mode.clone(),
        previous_interaction_id,
        source_video_path,
        reference_video_paths,
        reference_image_paths: ref_images,
        first_frame_path,
        strip_audio: detail["audio_mode"].as_str() == Some("muted"),
        timeout_seconds: cfg.request_timeout_seconds,
    };

    match execute_generation(&cfg, &provider_id, gen_req).await {
        Ok(res) => {
            let (stored_path, extracted_delta, delta_start, kept_raw) =
                if res.includes_prior_segment && prior_dur_for_delta > 0.5 {
                    match extract_extension_delta(&cfg, &res.output_path, prior_dur_for_delta, &final_out) {
                        Ok((p, true, off)) => (p, true, off, Some(res.output_path.to_string_lossy().to_string())),
                        _ => {
                            let _ = std::fs::rename(&res.output_path, &final_out);
                            (final_out.clone(), false, 0.0, None)
                        }
                    }
                } else {
                    let _ = std::fs::rename(&res.output_path, &final_out);
                    (final_out.clone(), false, 0.0, None)
                };

            let info = probe_media(&cfg, &stored_path);
            let new_cum = cumulative_before + info.duration_sec;
            let notice = format!("{extra_notice} {}", res.continuity_notice).trim().to_string();
            let vid = new_id("ver");
            let done_now = utc_now_iso();

            let _ = state.db.with_conn(|c| {
                let _ = c.execute(
                    "INSERT INTO scene_versions (
                        id, scene_id, project_id, version_number, provider, model_id, operation_mode,
                        prompt_used, interaction_id, sequence_index, cumulative_duration_sec,
                        includes_prior_segment, extracted_delta_start_sec, file_path, raw_file_path,
                        duration_sec, width, height, fps, has_audio, continuity_notice, created_at
                    ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22)",
                    params![
                        vid, scene_id, project_id, next_ver, res.provider_id, res.model_id, res.operation_mode,
                        scene["prompt"].as_str().unwrap_or(""), res.interaction_id, sequence_index, new_cum,
                        if extracted_delta { 1 } else { 0 }, delta_start, stored_path.to_string_lossy().to_string(),
                        kept_raw, info.duration_sec, info.width, info.height, info.fps,
                        if info.has_audio { 1 } else { 0 }, notice, done_now
                    ],
                );
                let _ = c.execute(
                    "UPDATE scenes SET status='concluido', active_version_id=?1, stale=0, stale_reason='', error_message='', updated_at=?2 WHERE id=?3",
                    params![vid, done_now, scene_id],
                );
                let _ = c.execute(
                    "UPDATE jobs SET status='concluido', stage='concluido', updated_at=?1 WHERE id=?2",
                    params![done_now, job_id],
                );
                Ok(())
            });

            if next_ver > 1 {
                state.db.mark_downstream_stale(
                    &project_id,
                    scene["order_index"].as_i64().unwrap_or(1),
                    &format!("A cena {} recebeu uma nova versão (v{}).", scene["order_index"], next_ver),
                );
            }
            state.db.log_event(
                &project_id,
                &format!("Cena {} concluída (v{}, {:.1}s, seq #{}).", scene["order_index"], next_ver, info.duration_sec, sequence_index),
                "success",
                Some(&scene_id),
                Some(&job_id),
            );
            refresh_project_status(&state, &project_id);
        }
        Err(err) => {
            let next_att = attempts + 1;
            if err.retryable && next_att <= max_attempts {
                let backoff = (2i64.pow(next_att as u32) * 3).min(120);
                let retry_at = (Utc::now() + ChronoDuration::seconds(backoff)).to_rfc3339();
                let clean = sanitize_secret_text(&err.message, &cfg.gemini_api_key);
                let _ = state.db.with_conn(|c| {
                    let _ = c.execute(
                        "UPDATE jobs SET status='pendente', stage='aguardando_retentativa', attempts=?1, next_retry_at=?2, error_message=?3, provider_dispatched=0, updated_at=?4 WHERE id=?5",
                        params![next_att, retry_at, clean, utc_now_iso(), job_id],
                    );
                    let _ = c.execute(
                        "UPDATE scenes SET status='pendente', error_message=?1, updated_at=?2 WHERE id=?3",
                        params![clean, utc_now_iso(), scene_id],
                    );
                    Ok(())
                });
            } else {
                mark_failed(&state, &job_id, &project_id, Some(&scene_id), &err.message);
                refresh_project_status(&state, &project_id);
            }
        }
    }

    let _ = std::fs::remove_dir_all(&temp_dir);
}

async fn run_export_mp4(state: Arc<SharedState>, job_id: String, project_id: String, payload_json: String) {
    let cfg = state.cfg.read().unwrap().clone();
    let payload: Value = serde_json::from_str(&payload_json).unwrap_or(Value::Null);
    let export_id = payload["export_id"].as_str().unwrap_or("").to_string();

    let detail = match state.db.build_project_detail(&project_id) {
        Ok(d) => d,
        Err(e) => {
            mark_failed(&state, &job_id, &project_id, None, &e);
            return;
        }
    };
    let (out_path_str, quality): (String, String) = match state.db.with_conn(|c| {
        c.query_row("SELECT output_path, quality FROM exports WHERE id=?1", params![export_id], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(|e| e.to_string())
    }) {
        Ok(v) => v,
        Err(e) => {
            mark_failed(&state, &job_id, &project_id, None, &e);
            return;
        }
    };

    let mut clips = Vec::new();
    for s in detail["scenes"].as_array().cloned().unwrap_or_default() {
        if let Some(vid) = s["active_version_id"].as_str() {
            if let Ok(fp) = state.db.with_conn(|c| {
                c.query_row("SELECT file_path FROM scene_versions WHERE id=?1", params![vid], |r| r.get::<_, String>(0))
                    .map_err(|e| e.to_string())
            }) {
                let p = PathBuf::from(fp);
                if p.is_file() {
                    clips.push(ClipSpec {
                        title: s["title"].as_str().unwrap_or("Cena").to_string(),
                        file_path: p,
                        trim_start_sec: s["trim_start_sec"].as_f64().unwrap_or(0.0),
                        trim_end_sec: s["trim_end_sec"].as_f64(),
                        audio_muted: s["audio_muted"].as_bool().unwrap_or(false),
                        audio_volume: s["audio_volume"].as_f64().unwrap_or(1.0),
                    });
                }
            }
        }
    }

    let lookup_asset = |aid: Option<&str>| -> Option<PathBuf> {
        let id = aid?;
        state
            .db
            .with_conn(|c| c.query_row("SELECT stored_path FROM assets WHERE id=?1", params![id], |r| r.get::<_, String>(0)).map_err(|e| e.to_string()))
            .ok()
            .map(PathBuf::from)
    };
    let narr_path = lookup_asset(detail["narration_asset_id"].as_str());
    let music_path = lookup_asset(detail["soundtrack_asset_id"].as_str());
    let overlays = detail["overlays"].as_array().cloned().unwrap_or_default();
    let temp_dir = cfg.projects_dir().join(&project_id).join("temp").join(&job_id);

    let _ = state.db.with_conn(|c| {
        let _ = c.execute("UPDATE exports SET status='processando', progress_pct=2.0, updated_at=?1 WHERE id=?2", params![utc_now_iso(), export_id]);
        Ok(())
    });

    let state_cb = state.clone();
    let jid_cb = job_id.clone();
    let eid_cb = export_id.clone();
    let out_path = PathBuf::from(&out_path_str);
    let aspect = detail["aspect_ratio"].as_str().unwrap_or("16:9").to_string();
    let res = detail["resolution"].as_str().unwrap_or("720p").to_string();
    let amode = detail["audio_mode"].as_str().unwrap_or("generated").to_string();
    let nvol = detail["narration_volume"].as_f64().unwrap_or(1.0);
    let mvol = detail["soundtrack_volume"].as_f64().unwrap_or(0.35);
    let min_s = detail["soundtrack_in_sec"].as_f64().unwrap_or(0.0);
    let mout_s = detail["soundtrack_out_sec"].as_f64();
    let mfi = detail["soundtrack_fade_in_sec"].as_f64().unwrap_or(1.5);
    let mfo = detail["soundtrack_fade_out_sec"].as_f64().unwrap_or(2.0);

    let res_export = tokio::task::spawn_blocking(move || {
        assemble_and_export(
            &cfg,
            &clips,
            &out_path,
            &aspect,
            &res,
            &quality,
            &amode,
            &overlays,
            narr_path.as_deref(),
            nvol,
            music_path.as_deref(),
            mvol,
            min_s,
            mout_s,
            mfi,
            mfo,
            &temp_dir,
            |pct, stage| {
                let ts = utc_now_iso();
                let _ = state_cb.db.with_conn(|c| {
                    let _ = c.execute("UPDATE jobs SET stage=?1, progress_pct=?2, updated_at=?3 WHERE id=?4", params![stage, pct, ts, jid_cb]);
                    let _ = c.execute("UPDATE exports SET progress_pct=?1, updated_at=?2 WHERE id=?3", params![pct, ts, eid_cb]);
                    Ok(())
                });
            },
        )
    })
    .await;

    match res_export {
        Ok(Ok(info)) => {
            let now = utc_now_iso();
            let _ = state.db.with_conn(|c| {
                let _ = c.execute(
                    "UPDATE exports SET status='concluido', progress_pct=100.0, duration_sec=?1, width=?2, height=?3, fps=?4, has_audio=?5, size_bytes=?6, error_message='', updated_at=?7 WHERE id=?8",
                    params![info.duration_sec, info.width, info.height, info.fps, if info.has_audio { 1 } else { 0 }, info.size_bytes as i64, now, export_id],
                );
                let _ = c.execute(
                    "UPDATE jobs SET status='concluido', stage='concluido', progress_pct=100.0, updated_at=?1 WHERE id=?2",
                    params![now, job_id],
                );
                Ok(())
            });
            state.db.log_event(
                &project_id,
                &format!("MP4 exportado e validado ({}x{}, {:.1}s).", info.width, info.height, info.duration_sec),
                "success",
                None,
                Some(&job_id),
            );
        }
        Ok(Err(e)) => {
            let _ = state.db.with_conn(|c| {
                let _ = c.execute("UPDATE exports SET status='falhou', error_message=?1, updated_at=?2 WHERE id=?3", params![e, utc_now_iso(), export_id]);
                Ok(())
            });
            mark_failed(&state, &job_id, &project_id, None, &e);
        }
        Err(e) => {
            mark_failed(&state, &job_id, &project_id, None, &format!("Worker erro: {e}"));
        }
    }
}

fn mark_failed(state: &SharedState, job_id: &str, project_id: &str, scene_id: Option<&str>, msg: &str) {
    let now = utc_now_iso();
    let _ = state.db.with_conn(|c| {
        let _ = c.execute("UPDATE jobs SET status='falhou', stage='falhou', error_message=?1, updated_at=?2 WHERE id=?3", params![msg, now, job_id]);
        if let Some(s) = scene_id {
            let _ = c.execute("UPDATE scenes SET status='falhou', error_message=?1, updated_at=?2 WHERE id=?3", params![msg, now, s]);
        }
        Ok(())
    });
    state.db.log_event(project_id, msg, "error", scene_id, Some(job_id));
}

pub(crate) fn refresh_project_status(state: &SharedState, project_id: &str) {
    let mut should_auto_export = false;
    let _ = state.db.with_conn(|c| {
        let mut st = c.prepare("SELECT status FROM scenes WHERE project_id=?1").map_err(|e| e.to_string())?;
        let statuses: Vec<String> = st.query_map(params![project_id], |r| r.get(0)).map_err(|e| e.to_string())?.filter_map(Result::ok).collect();
        let next = if statuses.is_empty() {
            "rascunho"
        } else if statuses.iter().any(|s| s == "processando") {
            "produzindo"
        } else if statuses.iter().all(|s| s == "concluido") {
            "concluido"
        } else if statuses.iter().any(|s| s == "falhou") {
            "atencao"
        } else if statuses.iter().any(|s| s == "concluido") {
            "em_andamento"
        } else {
            "planejado"
        };
        let _ = c.execute("UPDATE projects SET status=?1, updated_at=?2 WHERE id=?3", params![next, utc_now_iso(), project_id]);

        if next == "concluido" {
            let auto_flag: i64 = c
                .query_row("SELECT auto_export FROM projects WHERE id=?1", params![project_id], |r| r.get(0))
                .unwrap_or(0);
            if auto_flag != 0 {
                let active_exp: i64 = c
                    .query_row("SELECT COUNT(*) FROM jobs WHERE project_id=?1 AND job_type='export_mp4' AND status IN ('pendente','processando')", params![project_id], |r| r.get(0))
                    .unwrap_or(0);
                if active_exp == 0 {
                    should_auto_export = true;
                    let _ = c.execute("UPDATE projects SET auto_export=0, updated_at=?1 WHERE id=?2", params![utc_now_iso(), project_id]);
                }
            }
        }
        Ok(())
    });

    if should_auto_export {
        let cfg = state.cfg.read().unwrap().clone();
        if cfg.ffmpeg_path.is_some() && cfg.ffprobe_path.is_some() {
            let eid = new_id("exp");
            let jid = new_id("job");
            let now = utc_now_iso();
            let fname = format!("video_completo_{}.mp4", &eid[4..10]);
            let exp_dir = cfg.projects_dir().join(project_id).join("exports");
            let _ = std::fs::create_dir_all(&exp_dir);
            let out_path = exp_dir.join(&fname);
            let _ = state.db.with_conn(|c| {
                let _ = c.execute(
                    "INSERT INTO exports (id, project_id, job_id, filename, output_path, quality, status, progress_pct, created_at, updated_at) VALUES (?1,?2,?3,?4,?5,'alta','pendente',0.0,?6,?7)",
                    params![eid, project_id, jid, fname, out_path.to_string_lossy().to_string(), now, now],
                );
                let _ = c.execute(
                    "INSERT INTO jobs (id, project_id, scene_id, job_type, status, stage, progress_pct, payload_json, created_at, updated_at) VALUES (?1,?2,NULL,'export_mp4','pendente','na_fila',0.0,?3,?4,?5)",
                    params![jid, project_id, json!({"export_id": eid}).to_string(), now, now],
                );
                Ok(())
            });
            state.db.log_event(
                project_id,
                "Todas as cenas concluídas. Montando e juntando o MP4 final automaticamente...",
                "info",
                None,
                Some(&jid),
            );
        }
    }
}
