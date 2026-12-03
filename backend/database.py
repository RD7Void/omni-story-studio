# backend/database.py
from __future__ import annotations

import json
import sqlite3
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Generator, List, Optional

from backend.config import settings


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def new_id(prefix: str = "") -> str:
    raw = uuid.uuid4().hex[:12]
    return f"{prefix}_{raw}" if prefix else raw


SCHEMA_SQL = """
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
    metadata_json TEXT NOT NULL DEFAULT '{}',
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

CREATE INDEX IF NOT EXISTS idx_scenes_project_order ON scenes(project_id, order_index);
CREATE INDEX IF NOT EXISTS idx_versions_scene ON scene_versions(scene_id, version_number);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status, created_at);
CREATE INDEX IF NOT EXISTS idx_events_project ON events(project_id, id DESC);
"""


class Database:
    def __init__(self, db_path: Optional[Path] = None):
        self.db_path = Path(db_path) if db_path else settings.db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self.init_db()

    @contextmanager
    def connect(self) -> Generator[sqlite3.Connection, None, None]:
        conn = sqlite3.connect(str(self.db_path), timeout=30.0, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        try:
            conn.execute("PRAGMA foreign_keys=ON;")
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def init_db(self) -> None:
        with self._lock, self.connect() as conn:
            conn.executescript(SCHEMA_SQL)

    def log_event(
        self,
        project_id: str,
        message: str,
        level: str = "info",
        scene_id: Optional[str] = None,
        job_id: Optional[str] = None,
    ) -> None:
        with self._lock, self.connect() as conn:
            conn.execute(
                """
                INSERT INTO events (project_id, scene_id, job_id, level, message, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (project_id, scene_id, job_id, level, message, utc_now_iso()),
            )

    def recover_interrupted_jobs(self) -> int:
        """
        Ao reiniciar o servidor, recupera tarefas que estavam em 'processando':
        - Se a solicitação NÃO foi enviada ao provedor (provider_dispatched=0), volta para 'pendente'.
        - Se a solicitação JÁ foi enviada ao provedor (provider_dispatched=1), marca como 'falhou'
          com orientação clara para evitar reenvio automático e cobrança duplicada.
        """
        now = utc_now_iso()
        recovered = 0
        with self._lock, self.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM jobs WHERE status = 'processando'"
            ).fetchall()
            for row in rows:
                if row["job_type"] == "generate_scene" and row["provider_dispatched"]:
                    msg = (
                        "Interrompido durante reinício do servidor após envio ao provedor. "
                        "Não reenviado automaticamente para evitar cobrança duplicada. "
                        "Verifique o resultado ou regenere manualmente."
                    )
                    conn.execute(
                        "UPDATE jobs SET status='falhou', stage='interrompido_pos_envio', error_message=?, updated_at=? WHERE id=?",
                        (msg, now, row["id"]),
                    )
                    if row["scene_id"]:
                        conn.execute(
                            "UPDATE scenes SET status='falhou', error_message=?, updated_at=? WHERE id=?",
                            (msg, now, row["scene_id"]),
                        )
                    conn.execute(
                        "INSERT INTO events (project_id, scene_id, job_id, level, message, created_at) VALUES (?, ?, ?, 'warning', ?, ?)",
                        (row["project_id"], row["scene_id"], row["id"], msg, now),
                    )
                else:
                    msg = "Tarefa retomada automaticamente na fila após reinício do servidor."
                    conn.execute(
                        "UPDATE jobs SET status='pendente', stage='retomado_na_fila', updated_at=? WHERE id=?",
                        (now, row["id"]),
                    )
                    if row["scene_id"]:
                        conn.execute(
                            "UPDATE scenes SET status='pendente', updated_at=? WHERE id=?",
                            (now, row["scene_id"]),
                        )
                    conn.execute(
                        "INSERT INTO events (project_id, scene_id, job_id, level, message, created_at) VALUES (?, ?, ?, 'info', ?, ?)",
                        (row["project_id"], row["scene_id"], row["id"], msg, now),
                    )
                recovered += 1
        return recovered


def row_to_dict(row: Optional[sqlite3.Row]) -> Optional[Dict[str, Any]]:
    if row is None:
        return None
    d = dict(row)
    for k in ("metadata_json", "payload_json", "result_json", "ffprobe_json"):
        if k in d and isinstance(d[k], str):
            try:
                d[k[:-5]] = json.loads(d[k])
            except Exception:
                d[k[:-5]] = {}
    return d


def rows_to_list(rows: List[sqlite3.Row]) -> List[Dict[str, Any]]:
    return [row_to_dict(r) for r in rows if r is not None]


db = Database()
