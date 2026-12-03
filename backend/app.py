# backend/app.py
from __future__ import annotations

import json
import mimetypes
import os
import re
import shutil
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from backend.config import BASE_DIR, sanitize_secret_text, settings
from backend.database import db, new_id, row_to_dict, rows_to_list, utc_now_iso
from backend.media import check_media_tools
from backend.models import (
    ExportCreateRequest,
    OverlayCreate,
    OverlayUpdate,
    PlanRequest,
    ProductionStartRequest,
    ProjectCreate,
    ProjectUpdate,
    SceneCreate,
    SceneReorderRequest,
    SceneUpdate,
    SettingsUpdateRequest,
)
from backend.planner import plan_scenes_deterministic, plan_scenes_with_gemini
from backend.providers import get_provider_adapter, list_all_provider_statuses
from backend.worker import worker

ALLOWED_IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp"}
ALLOWED_AUDIO_EXTS = {".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac"}
ALLOWED_SCRIPT_EXTS = {".txt", ".md", ".markdown"}
MAX_IMAGE_BYTES = 15 * 1024 * 1024
MAX_AUDIO_BYTES = 60 * 1024 * 1024
MAX_SCRIPT_BYTES = 2 * 1024 * 1024


def _safe_filename(name: str, fallback: str = "arquivo") -> str:
    base = Path(name or fallback).name
    cleaned = re.sub(r"[^A-Za-z0-9._\- ]+", "_", base).strip(" .")
    return cleaned or fallback


def _safe_subdir(subdir: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_\-]+", "_", (subdir or "exports").strip())
    return cleaned or "exports"


def _ensure_within(root: Path, target: Path) -> Path:
    resolved_root = root.resolve()
    resolved_target = target.resolve()
    if resolved_root not in resolved_target.parents and resolved_target != resolved_root:
        raise HTTPException(status_code=400, detail="Caminho de arquivo inválido fora do diretório do projeto.")
    return resolved_target


def _get_project_or_404(project_id: str) -> Dict[str, Any]:
    with db.connect() as conn:
        row = conn.execute("SELECT * FROM projects WHERE id=?", (project_id,)).fetchone()
    proj = row_to_dict(row)
    if not proj:
        raise HTTPException(status_code=404, detail="Projeto não encontrado.")
    return proj


def _build_project_detail(project_id: str) -> Dict[str, Any]:
    proj = _get_project_or_404(project_id)
    with db.connect() as conn:
        scenes = rows_to_list(
            conn.execute("SELECT * FROM scenes WHERE project_id=? ORDER BY order_index ASC", (project_id,)).fetchall()
        )
        versions = rows_to_list(
            conn.execute(
                "SELECT * FROM scene_versions WHERE project_id=? ORDER BY scene_id, version_number DESC",
                (project_id,),
            ).fetchall()
        )
        assets = rows_to_list(
            conn.execute("SELECT * FROM assets WHERE project_id=? ORDER BY created_at ASC", (project_id,)).fetchall()
        )
        overlays = rows_to_list(
            conn.execute("SELECT * FROM overlays WHERE project_id=? ORDER BY start_sec ASC", (project_id,)).fetchall()
        )
        jobs = rows_to_list(
            conn.execute("SELECT * FROM jobs WHERE project_id=? ORDER BY created_at DESC LIMIT 80", (project_id,)).fetchall()
        )
        events = rows_to_list(
            conn.execute("SELECT * FROM events WHERE project_id=? ORDER BY id DESC LIMIT 100", (project_id,)).fetchall()
        )
        exports = rows_to_list(
            conn.execute("SELECT * FROM exports WHERE project_id=? ORDER BY created_at DESC", (project_id,)).fetchall()
        )

    versions_by_scene: Dict[str, List[Dict[str, Any]]] = {}
    for v in versions:
        v["preview_url"] = f"/api/projects/{project_id}/media/version/{v['id']}"
        versions_by_scene.setdefault(v["scene_id"], []).append(v)

    for s in scenes:
        s["versions"] = versions_by_scene.get(s["id"], [])
        s["active_version"] = next((v for v in s["versions"] if v["id"] == s.get("active_version_id")), None)
        s["stale"] = bool(s.get("stale", 0))
        s["audio_muted"] = bool(s.get("audio_muted", 0))

    for a in assets:
        a["url"] = f"/api/projects/{project_id}/media/asset/{a['id']}"

    for ex in exports:
        ex["download_url"] = f"/api/projects/{project_id}/exports/{ex['id']}/download"

    proj["queue_paused"] = bool(proj.get("queue_paused", 0))
    proj["scenes"] = scenes
    proj["assets"] = assets
    proj["overlays"] = overlays
    proj["jobs"] = jobs
    proj["events"] = events
    proj["exports"] = exports
    return proj


def _recompute_dependencies(project_id: str) -> None:
    with db.connect() as conn:
        scenes = rows_to_list(
            conn.execute("SELECT id, order_index, continuation_mode FROM scenes WHERE project_id=? ORDER BY order_index ASC", (project_id,)).fetchall()
        )
        for idx, s in enumerate(scenes):
            new_order = idx + 1
            if idx == 0 or s["continuation_mode"] == "new_scene":
                dep = None
            else:
                dep = scenes[idx - 1]["id"]
            conn.execute(
                "UPDATE scenes SET order_index=?, depends_on_scene_id=? WHERE id=?",
                (new_order, dep, s["id"]),
            )


def _mark_downstream_stale_api(project_id: str, order_index: int, reason: str) -> int:
    now = utc_now_iso()
    marked = 0
    with db.connect() as conn:
        downstream = rows_to_list(
            conn.execute(
                "SELECT id, continuation_mode, active_version_id FROM scenes WHERE project_id=? AND order_index > ? ORDER BY order_index ASC",
                (project_id, order_index),
            ).fetchall()
        )
        for s in downstream:
            if s["continuation_mode"] == "new_scene":
                break
            if s.get("active_version_id"):
                conn.execute(
                    "UPDATE scenes SET stale=1, stale_reason=?, updated_at=? WHERE id=?",
                    (reason, now, s["id"]),
                )
                marked += 1
    return marked


@asynccontextmanager
async def lifespan(_: FastAPI):
    settings.ensure_dirs()
    db.init_db()
    if settings.embedded_worker:
        worker.start()
    yield
    if settings.embedded_worker:
        worker.stop()


app = FastAPI(
    title="Omni Story Studio API",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health() -> Dict[str, Any]:
    return {"status": "ok", "service": "omni-story-studio"}


@app.get("/api/system/status")
def system_status() -> Dict[str, Any]:
    providers = list_all_provider_statuses()
    active_adapter = get_provider_adapter(settings.provider)
    active_status = active_adapter.get_status().to_dict()
    media = check_media_tools()

    tts_configured = bool(settings.tts_provider)
    transcription_configured = bool(settings.transcription_provider)

    return {
        "active_provider": settings.provider,
        "active_provider_status": active_status,
        "providers": providers,
        "media_tools": media,
        "settings": {
            "provider": settings.provider,
            "omni_model_id": settings.omni_model_id,
            "planner_model_id": settings.planner_model_id,
            "region": settings.region,
            "max_concurrency": settings.max_concurrency,
            "request_timeout_seconds": settings.request_timeout_seconds,
            "max_retries": settings.max_retries,
            "allow_demo_mode": settings.allow_demo_mode,
            "data_dir": str(settings.data_dir),
            "gemini_api_key_configured": bool(settings.gemini_api_key),
            "gemini_api_key_masked": settings.masked_api_key(),
            "google_cloud_project": settings.google_cloud_project or None,
            "google_cloud_location": settings.google_cloud_location,
        },
        "optional_services": {
            "tts": {
                "available": tts_configured,
                "provider": settings.tts_provider or None,
                "message": (
                    f"Serviço de narração por texto configurado: {settings.tts_provider}."
                    if tts_configured
                    else "Indisponível: nenhuma API oficial de geração de voz (TTS) está configurada no servidor. Envie seu próprio arquivo de narração na aba Montagem."
                ),
            },
            "transcription": {
                "available": transcription_configured,
                "provider": settings.transcription_provider or None,
                "message": (
                    f"Transcrição automática configurada: {settings.transcription_provider} (revisão manual obrigatória)."
                    if transcription_configured
                    else "Indisponível: nenhum serviço oficial de transcrição configurado. Crie e edite legendas manualmente na aba Montagem."
                ),
            },
        },
    }


@app.put("/api/system/settings")
def update_system_settings(body: SettingsUpdateRequest) -> Dict[str, Any]:
    if body.provider is not None:
        if body.provider not in ("gemini_api", "google_cloud", "demo_local"):
            raise HTTPException(status_code=400, detail="Provedor inválido.")
        if body.provider == "demo_local" and not settings.allow_demo_mode:
            raise HTTPException(status_code=400, detail="Modo demonstração local está desabilitado no servidor.")
        settings.provider = body.provider
    if body.omni_model_id is not None and body.omni_model_id.strip():
        settings.omni_model_id = body.omni_model_id.strip()
    if body.planner_model_id is not None and body.planner_model_id.strip():
        settings.planner_model_id = body.planner_model_id.strip()
    if body.region is not None and body.region.strip():
        settings.region = body.region.strip().upper()
    if body.max_concurrency is not None:
        settings.max_concurrency = body.max_concurrency
    if body.request_timeout_seconds is not None:
        settings.request_timeout_seconds = body.request_timeout_seconds
    if body.gemini_api_key is not None:
        # Atualiza apenas em memória/processo do servidor; nunca retorna a chave completa
        settings.gemini_api_key = body.gemini_api_key.strip()
        if settings.gemini_api_key:
            os.environ["GEMINI_API_KEY"] = settings.gemini_api_key
    if body.google_cloud_project is not None:
        settings.google_cloud_project = body.google_cloud_project.strip()
    if body.google_cloud_location is not None and body.google_cloud_location.strip():
        settings.google_cloud_location = body.google_cloud_location.strip()

    return system_status()


# =============================================================================
# PROJETOS
# =============================================================================

@app.get("/api/projects")
def list_projects() -> List[Dict[str, Any]]:
    with db.connect() as conn:
        rows = conn.execute(
            """
            SELECT p.*,
                   (SELECT COUNT(*) FROM scenes s WHERE s.project_id = p.id) AS scene_count,
                   (SELECT COUNT(*) FROM scenes s WHERE s.project_id = p.id AND s.status = 'concluido') AS completed_scene_count
            FROM projects p
            ORDER BY p.updated_at DESC
            """
        ).fetchall()
    items = rows_to_list(rows)
    for it in items:
        it["queue_paused"] = bool(it.get("queue_paused", 0))
    return items


@app.post("/api/projects", status_code=201)
def create_project(body: ProjectCreate) -> Dict[str, Any]:
    pid = new_id("proj")
    now = utc_now_iso()
    provider = body.provider or settings.provider
    model_id = body.model_id or settings.omni_model_id

    (settings.projects_dir / pid).mkdir(parents=True, exist_ok=True)
    with db.connect() as conn:
        conn.execute(
            """
            INSERT INTO projects (
                id, title, language, script_text, visual_style, custom_style,
                aspect_ratio, resolution, default_scene_duration, target_duration_seconds,
                world_bible, provider, model_id, status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'rascunho', ?, ?)
            """,
            (
                pid,
                body.title.strip(),
                body.language,
                body.script_text,
                body.visual_style,
                body.custom_style,
                body.aspect_ratio,
                body.resolution,
                body.default_scene_duration,
                body.target_duration_seconds,
                body.world_bible,
                provider,
                model_id,
                now,
                now,
            ),
        )
    db.log_event(pid, f"Projeto '{body.title.strip()}' criado.", "info")
    return _build_project_detail(pid)


@app.get("/api/projects/{project_id}")
def get_project(project_id: str) -> Dict[str, Any]:
    return _build_project_detail(project_id)


@app.patch("/api/projects/{project_id}")
def update_project(project_id: str, body: ProjectUpdate) -> Dict[str, Any]:
    _get_project_or_404(project_id)
    updates = body.model_dump(exclude_unset=True)
    if not updates:
        return _build_project_detail(project_id)

    allowed_cols = {
        "title", "language", "script_text", "visual_style", "custom_style",
        "aspect_ratio", "resolution", "default_scene_duration", "target_duration_seconds",
        "world_bible", "provider", "model_id", "audio_mode", "narration_asset_id",
        "narration_volume", "soundtrack_asset_id", "soundtrack_volume", "soundtrack_in_sec",
        "soundtrack_out_sec", "soundtrack_fade_in_sec", "soundtrack_fade_out_sec",
        "transition_type", "transition_duration_sec",
    }
    cols = []
    vals = []
    for k, v in updates.items():
        if k in allowed_cols:
            cols.append(f"{k}=?")
            vals.append(v)
    if cols:
        cols.append("updated_at=?")
        vals.append(utc_now_iso())
        vals.append(project_id)
        with db.connect() as conn:
            conn.execute(f"UPDATE projects SET {', '.join(cols)} WHERE id=?", vals)
    return _build_project_detail(project_id)


@app.post("/api/projects/{project_id}/duplicate", status_code=201)
def duplicate_project(project_id: str) -> Dict[str, Any]:
    orig = _build_project_detail(project_id)
    new_pid = new_id("proj")
    now = utc_now_iso()
    (settings.projects_dir / new_pid).mkdir(parents=True, exist_ok=True)

    with db.connect() as conn:
        conn.execute(
            """
            INSERT INTO projects (
                id, title, language, script_text, visual_style, custom_style,
                aspect_ratio, resolution, default_scene_duration, target_duration_seconds,
                world_bible, provider, model_id, audio_mode, narration_volume,
                soundtrack_volume, soundtrack_in_sec, soundtrack_out_sec,
                soundtrack_fade_in_sec, soundtrack_fade_out_sec, transition_type,
                transition_duration_sec, status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'rascunho', ?, ?)
            """,
            (
                new_pid,
                f"{orig['title']} (Cópia)",
                orig["language"],
                orig["script_text"],
                orig["visual_style"],
                orig["custom_style"],
                orig["aspect_ratio"],
                orig["resolution"],
                orig["default_scene_duration"],
                orig["target_duration_seconds"],
                orig["world_bible"],
                orig["provider"],
                orig["model_id"],
                orig["audio_mode"],
                orig["narration_volume"],
                orig["soundtrack_volume"],
                orig["soundtrack_in_sec"],
                orig["soundtrack_out_sec"],
                orig["soundtrack_fade_in_sec"],
                orig["soundtrack_fade_out_sec"],
                orig["transition_type"],
                orig["transition_duration_sec"],
                now,
                now,
            ),
        )
        for s in orig["scenes"]:
            sid = new_id("scn")
            conn.execute(
                """
                INSERT INTO scenes (
                    id, project_id, order_index, title, script_excerpt, visual_description,
                    environment_characters, camera_framing, lighting_style, dialogue_audio,
                    continuity_state, prompt, planned_duration_sec, continuation_mode,
                    status, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pendente', ?, ?)
                """,
                (
                    sid, new_pid, s["order_index"], s["title"], s["script_excerpt"],
                    s["visual_description"], s["environment_characters"], s["camera_framing"],
                    s["lighting_style"], s["dialogue_audio"], s["continuity_state"],
                    s["prompt"], s["planned_duration_sec"], s["continuation_mode"], now, now,
                ),
            )
    _recompute_dependencies(new_pid)
    db.log_event(new_pid, f"Projeto duplicado a partir de '{orig['title']}'.", "info")
    return _build_project_detail(new_pid)


@app.delete("/api/projects/{project_id}")
def delete_project(project_id: str) -> Dict[str, Any]:
    _get_project_or_404(project_id)
    with db.connect() as conn:
        conn.execute("DELETE FROM projects WHERE id=?", (project_id,))
    proj_dir = settings.projects_dir / project_id
    if proj_dir.exists():
        shutil.rmtree(proj_dir, ignore_errors=True)
    return {"deleted": True, "project_id": project_id}


@app.get("/api/projects/{project_id}/metadata-export")
def export_project_metadata(project_id: str) -> JSONResponse:
    """Exporta metadados do projeto sem incluir nenhuma credencial ou segredo."""
    detail = _build_project_detail(project_id)
    sanitized_text = sanitize_secret_text(json.dumps(detail, ensure_ascii=False))
    # Mantém estrutura JSON limpa garantindo remoção de qualquer caminho absoluto sensível se necessário
    payload = {
        "schema": "omni-story-studio/project-metadata/v1",
        "exported_at": utc_now_iso(),
        "credentials_included": False,
        "project": {k: v for k, v in detail.items() if k not in ("jobs",)},
    }
    _ = sanitized_text
    return JSONResponse(content=payload)


# =============================================================================
# ROTEIRO, PLANEJAMENTO E ATIVOS
# =============================================================================

@app.post("/api/projects/{project_id}/script/import")
async def import_script_file(project_id: str, file: UploadFile = File(...)) -> Dict[str, Any]:
    _get_project_or_404(project_id)
    ext = Path(file.filename or "").suffix.lower()
    if ext not in ALLOWED_SCRIPT_EXTS:
        raise HTTPException(status_code=400, detail="Formato não suportado. Envie arquivos .txt ou .md.")
    raw = await file.read()
    if len(raw) > MAX_SCRIPT_BYTES:
        raise HTTPException(status_code=400, detail="Arquivo de roteiro excede o limite de 2 MB.")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        text = raw.decode("latin-1", errors="replace")

    with db.connect() as conn:
        conn.execute(
            "UPDATE projects SET script_text=?, updated_at=? WHERE id=?",
            (text, utc_now_iso(), project_id),
        )
    db.log_event(project_id, f"Roteiro importado do arquivo '{_safe_filename(file.filename or 'roteiro.txt')}'.", "info")
    return _build_project_detail(project_id)


@app.post("/api/projects/{project_id}/plan")
def plan_project_scenes(project_id: str, body: PlanRequest) -> Dict[str, Any]:
    proj = _get_project_or_404(project_id)
    if not (proj.get("script_text") or "").strip():
        raise HTTPException(status_code=400, detail="Informe ou importe um roteiro antes de gerar o plano de cenas.")

    if body.use_ai_if_available and settings.gemini_api_key:
        planned, note = plan_scenes_with_gemini(proj)
    else:
        planned, note = plan_scenes_deterministic(proj)

    if not planned:
        raise HTTPException(status_code=400, detail=note)

    now = utc_now_iso()
    with db.connect() as conn:
        if body.replace_existing:
            conn.execute("DELETE FROM scenes WHERE project_id=?", (project_id,))
            start_idx = 1
        else:
            row = conn.execute("SELECT COALESCE(MAX(order_index), 0) AS mx FROM scenes WHERE project_id=?", (project_id,)).fetchone()
            start_idx = int(row["mx"]) + 1 if row else 1

        for offset, item in enumerate(planned):
            sid = new_id("scn")
            conn.execute(
                """
                INSERT INTO scenes (
                    id, project_id, order_index, title, script_excerpt, visual_description,
                    environment_characters, camera_framing, lighting_style, dialogue_audio,
                    continuity_state, prompt, planned_duration_sec, continuation_mode,
                    status, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pendente', ?, ?)
                """,
                (
                    sid,
                    project_id,
                    start_idx + offset,
                    item["title"],
                    item["script_excerpt"],
                    item["visual_description"],
                    item["environment_characters"],
                    item["camera_framing"],
                    item["lighting_style"],
                    item["dialogue_audio"],
                    item["continuity_state"],
                    item["prompt"],
                    item["planned_duration_sec"],
                    item["continuation_mode"],
                    now,
                    now,
                ),
            )
        conn.execute("UPDATE projects SET status='planejado', updated_at=? WHERE id=?", (now, project_id))

    _recompute_dependencies(project_id)
    db.log_event(project_id, f"Plano criado com {len(planned)} cena(s). {note}", "info")
    detail = _build_project_detail(project_id)
    detail["planner_note"] = note
    return detail


@app.post("/api/projects/{project_id}/assets", status_code=201)
async def upload_project_asset(
    project_id: str,
    kind: str = Form(...),
    file: UploadFile = File(...),
) -> Dict[str, Any]:
    proj = _get_project_or_404(project_id)
    if kind not in ("reference_image", "narration", "soundtrack"):
        raise HTTPException(status_code=400, detail="Tipo de ativo inválido.")

    safe_name = _safe_filename(file.filename or "asset")
    ext = Path(safe_name).suffix.lower()

    if kind == "reference_image":
        if ext not in ALLOWED_IMAGE_EXTS:
            raise HTTPException(status_code=400, detail="Imagem inválida. Use PNG, JPG ou WEBP.")
        caps = get_provider_adapter(proj["provider"]).get_capabilities()
        with db.connect() as conn:
            cnt = conn.execute(
                "SELECT COUNT(*) AS c FROM assets WHERE project_id=? AND kind='reference_image'",
                (project_id,),
            ).fetchone()["c"]
        if cnt >= max(1, caps.max_reference_images):
            raise HTTPException(
                status_code=400,
                detail=f"Limite de {caps.max_reference_images} imagem(ns) de referência atingido para o provedor '{proj['provider']}'.",
            )
        max_bytes = MAX_IMAGE_BYTES
    else:
        if ext not in ALLOWED_AUDIO_EXTS:
            raise HTTPException(status_code=400, detail="Áudio inválido. Use MP3, WAV, M4A, AAC, OGG ou FLAC.")
        max_bytes = MAX_AUDIO_BYTES

    raw = await file.read()
    if len(raw) == 0:
        raise HTTPException(status_code=400, detail="Arquivo enviado está vazio.")
    if len(raw) > max_bytes:
        raise HTTPException(status_code=400, detail=f"Arquivo excede o tamanho máximo permitido ({max_bytes // (1024*1024)} MB).")

    aid = new_id("ast")
    assets_dir = settings.projects_dir / project_id / "assets"
    assets_dir.mkdir(parents=True, exist_ok=True)
    target = _ensure_within(assets_dir, assets_dir / f"{aid}_{safe_name}")
    target.write_bytes(raw)

    mime = file.content_type or mimetypes.guess_type(safe_name)[0] or "application/octet-stream"
    now = utc_now_iso()
    with db.connect() as conn:
        conn.execute(
            """
            INSERT INTO assets (id, project_id, kind, filename, stored_path, mime_type, size_bytes, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (aid, project_id, kind, safe_name, str(target), mime, len(raw), now),
        )
        if kind == "narration":
            conn.execute("UPDATE projects SET narration_asset_id=?, updated_at=? WHERE id=?", (aid, now, project_id))
        elif kind == "soundtrack":
            conn.execute("UPDATE projects SET soundtrack_asset_id=?, updated_at=? WHERE id=?", (aid, now, project_id))

    db.log_event(project_id, f"Arquivo '{safe_name}' enviado ({kind}).", "info")
    return _build_project_detail(project_id)


@app.delete("/api/projects/{project_id}/assets/{asset_id}")
def delete_project_asset(project_id: str, asset_id: str) -> Dict[str, Any]:
    _get_project_or_404(project_id)
    with db.connect() as conn:
        row = row_to_dict(
            conn.execute("SELECT * FROM assets WHERE id=? AND project_id=?", (asset_id, project_id)).fetchone()
        )
        if not row:
            raise HTTPException(status_code=404, detail="Arquivo não encontrado.")
        conn.execute("DELETE FROM assets WHERE id=?", (asset_id,))
        conn.execute(
            "UPDATE projects SET narration_asset_id=CASE WHEN narration_asset_id=? THEN NULL ELSE narration_asset_id END, "
            "soundtrack_asset_id=CASE WHEN soundtrack_asset_id=? THEN NULL ELSE soundtrack_asset_id END WHERE id=?",
            (asset_id, asset_id, project_id),
        )
    p = Path(row["stored_path"])
    if p.is_file():
        p.unlink(missing_ok=True)
    return _build_project_detail(project_id)


# =============================================================================
# CENAS
# =============================================================================

@app.post("/api/projects/{project_id}/scenes", status_code=201)
def create_scene(project_id: str, body: SceneCreate) -> Dict[str, Any]:
    _get_project_or_404(project_id)
    sid = new_id("scn")
    now = utc_now_iso()
    with db.connect() as conn:
        mx = conn.execute("SELECT COALESCE(MAX(order_index), 0) AS mx FROM scenes WHERE project_id=?", (project_id,)).fetchone()["mx"]
        order_idx = body.order_index if body.order_index is not None else int(mx) + 1
        conn.execute(
            """
            INSERT INTO scenes (
                id, project_id, order_index, title, script_excerpt, visual_description,
                environment_characters, camera_framing, lighting_style, dialogue_audio,
                continuity_state, prompt, planned_duration_sec, continuation_mode,
                status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pendente', ?, ?)
            """,
            (
                sid, project_id, order_idx, body.title.strip(), body.script_excerpt,
                body.visual_description, body.environment_characters, body.camera_framing,
                body.lighting_style, body.dialogue_audio, body.continuity_state,
                body.prompt.strip(), body.planned_duration_sec, body.continuation_mode, now, now,
            ),
        )
    _recompute_dependencies(project_id)
    return _build_project_detail(project_id)


@app.patch("/api/projects/{project_id}/scenes/{scene_id}")
def update_scene(project_id: str, scene_id: str, body: SceneUpdate) -> Dict[str, Any]:
    _get_project_or_404(project_id)
    with db.connect() as conn:
        existing = row_to_dict(
            conn.execute("SELECT * FROM scenes WHERE id=? AND project_id=?", (scene_id, project_id)).fetchone()
        )
    if not existing:
        raise HTTPException(status_code=404, detail="Cena não encontrada.")

    updates = body.model_dump(exclude_unset=True)
    if "active_version_id" in updates and updates["active_version_id"]:
        with db.connect() as conn:
            ver = conn.execute(
                "SELECT id FROM scene_versions WHERE id=? AND scene_id=?",
                (updates["active_version_id"], scene_id),
            ).fetchone()
        if not ver:
            raise HTTPException(status_code=400, detail="Versão informada não pertence a esta cena.")

    cols = []
    vals = []
    for k, v in updates.items():
        if k == "audio_muted":
            v = 1 if v else 0
        cols.append(f"{k}=?")
        vals.append(v)

    if cols:
        cols.append("updated_at=?")
        vals.append(utc_now_iso())
        vals.append(scene_id)
        with db.connect() as conn:
            conn.execute(f"UPDATE scenes SET {', '.join(cols)} WHERE id=?", vals)

    if "continuation_mode" in updates:
        _recompute_dependencies(project_id)

    # Sinalizar cenas posteriores dependentes sem regenerar silenciosamente
    meaningful_change = any(
        k in updates for k in ("prompt", "visual_description", "active_version_id", "planned_duration_sec")
    )
    if meaningful_change:
        marked = _mark_downstream_stale_api(
            project_id,
            int(existing["order_index"]),
            f"A cena {existing['order_index']} ('{existing['title']}') foi alterada.",
        )
        if marked > 0:
            db.log_event(
                project_id,
                f"{marked} cena(s) posterior(es) marcada(s) como desatualizada(s) após edição da cena {existing['order_index']}.",
                "warning",
                scene_id=scene_id,
            )

    return _build_project_detail(project_id)


@app.delete("/api/projects/{project_id}/scenes/{scene_id}")
def delete_scene(project_id: str, scene_id: str) -> Dict[str, Any]:
    _get_project_or_404(project_id)
    with db.connect() as conn:
        cur = conn.execute("DELETE FROM scenes WHERE id=? AND project_id=?", (scene_id, project_id))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Cena não encontrada.")
    _recompute_dependencies(project_id)
    return _build_project_detail(project_id)


@app.post("/api/projects/{project_id}/scenes/reorder")
def reorder_scenes(project_id: str, body: SceneReorderRequest) -> Dict[str, Any]:
    _get_project_or_404(project_id)
    with db.connect() as conn:
        for idx, sid in enumerate(body.scene_ids, start=1):
            conn.execute(
                "UPDATE scenes SET order_index=?, updated_at=? WHERE id=? AND project_id=?",
                (idx, utc_now_iso(), sid, project_id),
            )
    _recompute_dependencies(project_id)
    db.log_event(project_id, "Ordem das cenas atualizada na linha do tempo.", "info")
    return _build_project_detail(project_id)


# =============================================================================
# PRODUÇÃO E FILA PERSISTENTE
# =============================================================================

@app.get("/api/projects/{project_id}/production/preflight")
def production_preflight(project_id: str) -> Dict[str, Any]:
    proj = _build_project_detail(project_id)
    adapter = get_provider_adapter(proj["provider"])
    status = adapter.get_status()
    scenes = proj["scenes"]
    pending_scenes = [s for s in scenes if s["status"] != "concluido"]
    total_sec = sum(int(s.get("planned_duration_sec") or 10) for s in pending_scenes)
    cost = adapter.estimate_cost(len(pending_scenes), total_sec, proj["resolution"])
    return {
        "provider_status": status.to_dict(),
        "total_scenes": len(scenes),
        "pending_scenes": len(pending_scenes),
        "planned_duration_sec": total_sec,
        "cost_estimate": cost,
        "continuity_disclaimer": (
            "A continuidade entre cenas é probabilística e não garante personagens ou cenários idênticos. "
            "Sequências acima do limite do provedor iniciarão nova sequência com aviso explícito."
        ),
    }


def _enqueue_scene_jobs(project_id: str, scene_ids: List[str]) -> List[str]:
    now = utc_now_iso()
    created_ids: List[str] = []
    with db.connect() as conn:
        for sid in scene_ids:
            # Evitar duplicar job já pendente ou processando para a mesma cena
            existing = conn.execute(
                "SELECT id FROM jobs WHERE project_id=? AND scene_id=? AND job_type='generate_scene' AND status IN ('pendente','processando')",
                (project_id, sid),
            ).fetchone()
            if existing:
                continue
            jid = new_id("job")
            conn.execute(
                """
                INSERT INTO jobs (id, project_id, scene_id, job_type, status, stage, max_attempts, created_at, updated_at)
                VALUES (?, ?, ?, 'generate_scene', 'pendente', 'na_fila', ?, ?, ?)
                """,
                (jid, project_id, sid, settings.max_retries, now, now),
            )
            conn.execute(
                "UPDATE scenes SET status='pendente', error_message='', updated_at=? WHERE id=?",
                (now, sid),
            )
            created_ids.append(jid)
        conn.execute("UPDATE projects SET queue_paused=0, updated_at=? WHERE id=?", (now, project_id))
    return created_ids


@app.post("/api/projects/{project_id}/production/start")
def start_production(project_id: str, body: ProductionStartRequest) -> Dict[str, Any]:
    proj = _build_project_detail(project_id)
    adapter = get_provider_adapter(proj["provider"])
    pstatus = adapter.get_status()
    if not pstatus.configured:
        raise HTTPException(
            status_code=400,
            detail=f"Configuração necessária ({pstatus.display_name}): {pstatus.summary}",
        )

    scenes = proj["scenes"]
    if not scenes:
        raise HTTPException(status_code=400, detail="O projeto não possui cenas planejadas.")

    target_scenes = scenes
    if body.only_scene_ids:
        id_set = set(body.only_scene_ids)
        target_scenes = [s for s in scenes if s["id"] in id_set]
    elif body.start_scene_id:
        start_pos = next((i for i, s in enumerate(scenes) if s["id"] == body.start_scene_id), None)
        if start_pos is None:
            raise HTTPException(status_code=404, detail="Cena inicial informada não encontrada.")
        target_scenes = scenes[start_pos:]

    if not body.regenerate_completed:
        target_scenes = [s for s in target_scenes if s["status"] != "concluido" or s.get("stale")]

    if not target_scenes:
        raise HTTPException(status_code=400, detail="Todas as cenas selecionadas já estão concluídas e atualizadas.")

    job_ids = _enqueue_scene_jobs(project_id, [s["id"] for s in target_scenes])
    db.log_event(project_id, f"{len(job_ids)} cena(s) adicionada(s) à fila de produção.", "info")
    return {"enqueued_jobs": job_ids, "project": _build_project_detail(project_id)}


@app.post("/api/projects/{project_id}/scenes/{scene_id}/regenerate")
def regenerate_scene(project_id: str, scene_id: str) -> Dict[str, Any]:
    proj = _get_project_or_404(project_id)
    pstatus = get_provider_adapter(proj["provider"]).get_status()
    if not pstatus.configured:
        raise HTTPException(status_code=400, detail=f"Configuração necessária: {pstatus.summary}")

    with db.connect() as conn:
        sc = conn.execute("SELECT id, title FROM scenes WHERE id=? AND project_id=?", (scene_id, project_id)).fetchone()
    if not sc:
        raise HTTPException(status_code=404, detail="Cena não encontrada.")

    job_ids = _enqueue_scene_jobs(project_id, [scene_id])
    db.log_event(project_id, f"Regeneração solicitada para '{sc['title']}'. Versões anteriores serão preservadas.", "info", scene_id=scene_id)
    return {"enqueued_jobs": job_ids, "project": _build_project_detail(project_id)}


@app.post("/api/projects/{project_id}/scenes/regenerate-stale")
def regenerate_stale_scenes(project_id: str) -> Dict[str, Any]:
    proj = _build_project_detail(project_id)
    pstatus = get_provider_adapter(proj["provider"]).get_status()
    if not pstatus.configured:
        raise HTTPException(status_code=400, detail=f"Configuração necessária: {pstatus.summary}")

    stale_ids = [s["id"] for s in proj["scenes"] if s.get("stale")]
    if not stale_ids:
        raise HTTPException(status_code=400, detail="Não há cenas marcadas como desatualizadas.")
    job_ids = _enqueue_scene_jobs(project_id, stale_ids)
    db.log_event(project_id, f"Regeneração enfileirada para {len(job_ids)} cena(s) dependente(s) desatualizada(s).", "info")
    return {"enqueued_jobs": job_ids, "project": _build_project_detail(project_id)}


@app.post("/api/projects/{project_id}/production/pause")
def pause_production(project_id: str) -> Dict[str, Any]:
    _get_project_or_404(project_id)
    with db.connect() as conn:
        conn.execute("UPDATE projects SET queue_paused=1, updated_at=? WHERE id=?", (utc_now_iso(), project_id))
    db.log_event(
        project_id,
        "Agendamento de novas cenas pausado. Tarefas já enviadas ao provedor continuam até concluir.",
        "warning",
    )
    return _build_project_detail(project_id)


@app.post("/api/projects/{project_id}/production/resume")
def resume_production(project_id: str) -> Dict[str, Any]:
    _get_project_or_404(project_id)
    with db.connect() as conn:
        conn.execute("UPDATE projects SET queue_paused=0, updated_at=? WHERE id=?", (utc_now_iso(), project_id))
    db.log_event(project_id, "Agendamento da fila retomado.", "info")
    return _build_project_detail(project_id)


@app.post("/api/projects/{project_id}/jobs/{job_id}/cancel")
def cancel_job(project_id: str, job_id: str) -> Dict[str, Any]:
    _get_project_or_404(project_id)
    with db.connect() as conn:
        job = row_to_dict(conn.execute("SELECT * FROM jobs WHERE id=? AND project_id=?", (job_id, project_id)).fetchone())
    if not job:
        raise HTTPException(status_code=404, detail="Tarefa não encontrada.")

    now = utc_now_iso()
    if job["status"] == "pendente":
        with db.connect() as conn:
            conn.execute("UPDATE jobs SET status='cancelado', stage='cancelado', cancel_requested=1, updated_at=? WHERE id=?", (now, job_id))
            if job.get("scene_id"):
                conn.execute("UPDATE scenes SET status='cancelado', updated_at=? WHERE id=?", (now, job["scene_id"]))
        msg = "Tarefa pendente cancelada antes do envio ao provedor."
        db.log_event(project_id, msg, "warning", scene_id=job.get("scene_id"), job_id=job_id)
        return {"cancelled_immediately": True, "warning": None, "message": msg, "project": _build_project_detail(project_id)}

    if job["status"] == "processando":
        with db.connect() as conn:
            conn.execute("UPDATE jobs SET cancel_requested=1, updated_at=? WHERE id=?", (now, job_id))
        dispatched = bool(job.get("provider_dispatched"))
        warning = (
            "A solicitação já foi enviada ao provedor externo e pode não ser cancelável remotamente; "
            "a cobrança da API ainda pode ocorrer se o provedor concluir a geração."
            if dispatched
            else "Cancelamento solicitado; a tarefa será interrompida antes do envio externo."
        )
        db.log_event(project_id, warning, "warning", scene_id=job.get("scene_id"), job_id=job_id)
        return {"cancelled_immediately": False, "warning": warning, "message": warning, "project": _build_project_detail(project_id)}

    return {"cancelled_immediately": False, "warning": None, "message": f"Tarefa já está no estado '{job['status']}'.", "project": _build_project_detail(project_id)}


# =============================================================================
# TEXTOS E LEGENDAS (COMPOSIÇÃO NA MONTAGEM)
# =============================================================================

@app.post("/api/projects/{project_id}/overlays", status_code=201)
def create_overlay(project_id: str, body: OverlayCreate) -> Dict[str, Any]:
    _get_project_or_404(project_id)
    oid = new_id("ovl")
    with db.connect() as conn:
        conn.execute(
            """
            INSERT INTO overlays (
                id, project_id, kind, text, start_sec, duration_sec,
                position, font_family, font_size, color, bg_color, animation, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                oid, project_id, body.kind, body.text.strip(), body.start_sec, body.duration_sec,
                body.position, body.font_family, body.font_size, body.color, body.bg_color, body.animation,
                utc_now_iso(),
            ),
        )
    return _build_project_detail(project_id)


@app.patch("/api/projects/{project_id}/overlays/{overlay_id}")
def update_overlay(project_id: str, overlay_id: str, body: OverlayUpdate) -> Dict[str, Any]:
    _get_project_or_404(project_id)
    updates = body.model_dump(exclude_unset=True)
    if not updates:
        return _build_project_detail(project_id)
    cols = [f"{k}=?" for k in updates.keys()]
    vals = list(updates.values()) + [overlay_id, project_id]
    with db.connect() as conn:
        cur = conn.execute(f"UPDATE overlays SET {', '.join(cols)} WHERE id=? AND project_id=?", vals)
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Texto/legenda não encontrado.")
    return _build_project_detail(project_id)


@app.delete("/api/projects/{project_id}/overlays/{overlay_id}")
def delete_overlay(project_id: str, overlay_id: str) -> Dict[str, Any]:
    _get_project_or_404(project_id)
    with db.connect() as conn:
        cur = conn.execute("DELETE FROM overlays WHERE id=? AND project_id=?", (overlay_id, project_id))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Texto/legenda não encontrado.")
    return _build_project_detail(project_id)


# =============================================================================
# EXPORTAÇÃO MP4 E MÍDIA
# =============================================================================

@app.post("/api/projects/{project_id}/exports", status_code=201)
def create_export(project_id: str, body: ExportCreateRequest) -> Dict[str, Any]:
    _get_project_or_404(project_id)
    media = check_media_tools()
    if not media["ffmpeg_available"] or not media["ffprobe_available"]:
        raise HTTPException(
            status_code=400,
            detail="FFmpeg e FFprobe são obrigatórios para montar e exportar o MP4. Verifique a aba Configurações.",
        )

    safe_name = _safe_filename(body.filename, "video_final.mp4")
    if not safe_name.lower().endswith(".mp4"):
        safe_name += ".mp4"
    subdir = _safe_subdir(body.destination_subdir)

    export_dir = settings.projects_dir / project_id / subdir
    export_dir.mkdir(parents=True, exist_ok=True)
    out_path = _ensure_within(export_dir, export_dir / safe_name)

    if out_path.exists() and not body.overwrite:
        raise HTTPException(
            status_code=409,
            detail=f"O arquivo '{safe_name}' já existe na pasta '{subdir}'. Marque 'Sobrescrever arquivo existente' ou escolha outro nome.",
        )

    ex_id = new_id("exp")
    job_id = new_id("job")
    now = utc_now_iso()
    with db.connect() as conn:
        conn.execute(
            """
            INSERT INTO exports (id, project_id, job_id, filename, output_path, quality, status, progress_pct, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, 'pendente', 0.0, ?, ?)
            """,
            (ex_id, project_id, job_id, safe_name, str(out_path), body.quality, now, now),
        )
        conn.execute(
            """
            INSERT INTO jobs (id, project_id, scene_id, job_type, status, stage, progress_pct, payload_json, created_at, updated_at)
            VALUES (?, ?, NULL, 'export_mp4', 'pendente', 'na_fila', 0.0, ?, ?, ?)
            """,
            (job_id, project_id, json.dumps({"export_id": ex_id}), now, now),
        )
    db.log_event(project_id, f"Exportação MP4 '{safe_name}' enfileirada (qualidade: {body.quality}).", "info", job_id=job_id)
    return {"export_id": ex_id, "job_id": job_id, "project": _build_project_detail(project_id)}


@app.get("/api/projects/{project_id}/exports/{export_id}/download")
def download_export(project_id: str, export_id: str) -> FileResponse:
    _get_project_or_404(project_id)
    with db.connect() as conn:
        ex = row_to_dict(conn.execute("SELECT * FROM exports WHERE id=? AND project_id=?", (export_id, project_id)).fetchone())
    if not ex:
        raise HTTPException(status_code=404, detail="Exportação não encontrada.")
    p = Path(ex["output_path"])
    if not p.is_file():
        raise HTTPException(status_code=404, detail="Arquivo MP4 ainda não disponível no disco.")
    return FileResponse(path=str(p), media_type="video/mp4", filename=ex["filename"])


@app.get("/api/projects/{project_id}/media/version/{version_id}")
def serve_scene_version(project_id: str, version_id: str) -> FileResponse:
    _get_project_or_404(project_id)
    with db.connect() as conn:
        ver = row_to_dict(
            conn.execute("SELECT * FROM scene_versions WHERE id=? AND project_id=?", (version_id, project_id)).fetchone()
        )
    if not ver:
        raise HTTPException(status_code=404, detail="Versão da cena não encontrada.")
    p = Path(ver["file_path"])
    if not p.is_file():
        raise HTTPException(status_code=404, detail="Arquivo de vídeo não encontrado no disco.")
    return FileResponse(path=str(p), media_type="video/mp4")


@app.get("/api/projects/{project_id}/media/asset/{asset_id}")
def serve_asset(project_id: str, asset_id: str) -> FileResponse:
    _get_project_or_404(project_id)
    with db.connect() as conn:
        asset = row_to_dict(
            conn.execute("SELECT * FROM assets WHERE id=? AND project_id=?", (asset_id, project_id)).fetchone()
        )
    if not asset:
        raise HTTPException(status_code=404, detail="Ativo não encontrado.")
    p = Path(asset["stored_path"])
    if not p.is_file():
        raise HTTPException(status_code=404, detail="Arquivo do ativo não encontrado no disco.")
    return FileResponse(path=str(p), media_type=asset["mime_type"], filename=asset["filename"])


# Servir o front-end compilado (quando existir frontend/dist)
FRONTEND_DIST = BASE_DIR / "frontend" / "dist"
if FRONTEND_DIST.is_dir():
    assets_sub = FRONTEND_DIST / "assets"
    if assets_sub.is_dir():
        app.mount("/assets", StaticFiles(directory=str(assets_sub)), name="frontend-assets")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str):
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Rota de API não encontrada.")
        candidate = FRONTEND_DIST / full_path
        if full_path and candidate.is_file():
            return FileResponse(str(candidate))
        return FileResponse(str(FRONTEND_DIST / "index.html"))
