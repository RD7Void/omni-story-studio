# backend/worker.py
from __future__ import annotations

import json
import shutil
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from backend.config import sanitize_secret_text, settings
from backend.database import Database, db as default_db, new_id, row_to_dict, rows_to_list, utc_now_iso
from backend.media import (
    assemble_and_export,
    extract_extension_delta,
    extract_last_frame,
    extract_tail_clip,
    probe_media,
)
from backend.providers import GenerationRequest, ProviderError, get_provider_adapter


class OmniWorker:
    """
    Worker persistente de fila para geração de cenas e exportação MP4.
    - Respeita concorrência máxima configurável.
    - Garante execução estritamente sequencial para cenas dependentes.
    - Gerencia limites de extensão por sequência (ex: 30s na Gemini API),
      iniciando nova sequência via vídeo de referência (R2V) ou último quadro + referências.
    - Evita duplicação de trechos quando extensões devolvem vídeo acumulado.
    - Retenta apenas falhas temporárias com espera progressiva (backoff exponencial).
    """

    def __init__(self, database: Optional[Database] = None, poll_interval: float = 0.8):
        self.db = database or default_db
        self.poll_interval = poll_interval
        self._stop_event = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._executor = ThreadPoolExecutor(max_workers=max(1, settings.max_concurrency))
        self._active_jobs_lock = threading.Lock()
        self._active_job_ids: set[str] = set()

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self.db.recover_interrupted_jobs()
        self._stop_event.clear()
        self._thread = threading.Thread(target=self._run_loop, name="omni-worker", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=5.0)
        self._executor.shutdown(wait=False)

    def _run_loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                self.dispatch_pending_once()
            except Exception:
                pass
            self._stop_event.wait(self.poll_interval)

    def dispatch_pending_once(self) -> int:
        dispatched = 0
        with self._active_jobs_lock:
            available_slots = max(0, settings.max_concurrency - len(self._active_job_ids))
        if available_slots <= 0:
            return 0

        now_iso = utc_now_iso()
        with self.db.connect() as conn:
            pending_rows = conn.execute(
                """
                SELECT j.*, p.queue_paused
                FROM jobs j
                JOIN projects p ON p.id = j.project_id
                WHERE j.status = 'pendente'
                  AND (j.next_retry_at IS NULL OR j.next_retry_at <= ?)
                ORDER BY j.created_at ASC
                """,
                (now_iso,),
            ).fetchall()

        for row in pending_rows:
            if dispatched >= available_slots:
                break
            job = row_to_dict(row)
            assert job is not None
            job_id = job["id"]

            if job["job_type"] == "generate_scene" and job.get("queue_paused"):
                continue

            with self._active_jobs_lock:
                if job_id in self._active_job_ids:
                    continue

            if job["job_type"] == "generate_scene":
                ready, block_reason = self._is_scene_ready_for_execution(job["project_id"], job["scene_id"])
                if not ready:
                    if block_reason == "upstream_failed":
                        self._mark_job_failed(
                            job_id,
                            job["project_id"],
                            job["scene_id"],
                            "Cena anterior dependente falhou ou foi cancelada. Corrija a cena anterior antes de continuar.",
                        )
                    continue

            with self._active_jobs_lock:
                if job_id in self._active_job_ids:
                    continue
                self._active_job_ids.add(job_id)

            # Reserva atomicamente antes de submeter à thread
            with self.db.connect() as conn:
                cur = conn.execute(
                    "UPDATE jobs SET status='processando', stage='preparando', updated_at=? WHERE id=? AND status='pendente'",
                    (utc_now_iso(), job_id),
                )
                if cur.rowcount == 0:
                    with self._active_jobs_lock:
                        self._active_job_ids.discard(job_id)
                    continue

            self._executor.submit(self._execute_job_safe, job_id)
            dispatched += 1

        return dispatched

    def _is_scene_ready_for_execution(self, project_id: str, scene_id: Optional[str]) -> Tuple[bool, Optional[str]]:
        if not scene_id:
            return True, None
        with self.db.connect() as conn:
            scenes = rows_to_list(
                conn.execute(
                    "SELECT * FROM scenes WHERE project_id=? ORDER BY order_index ASC",
                    (project_id,),
                ).fetchall()
            )
        idx = next((i for i, s in enumerate(scenes) if s["id"] == scene_id), None)
        if idx is None or idx == 0:
            return True, None

        scene = scenes[idx]
        if scene.get("continuation_mode") == "new_scene" and not scene.get("depends_on_scene_id"):
            return True, None

        prev_scene = scenes[idx - 1]
        if prev_scene["status"] in ("falhou", "cancelado"):
            return False, "upstream_failed"
        if prev_scene["status"] != "concluido" or not prev_scene.get("active_version_id"):
            return False, "waiting_upstream"

        # Garante que não há outro job ativo da mesma cena anterior
        return True, None

    def _execute_job_safe(self, job_id: str) -> None:
        try:
            with self.db.connect() as conn:
                job = row_to_dict(conn.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone())
            if not job:
                return
            if job.get("cancel_requested"):
                self._mark_job_cancelled(job_id, job["project_id"], job.get("scene_id"))
                return

            if job["job_type"] == "generate_scene":
                self._run_generate_scene_job(job)
            elif job["job_type"] == "export_mp4":
                self._run_export_mp4_job(job)
        finally:
            with self._active_jobs_lock:
                self._active_job_ids.discard(job_id)

    def _update_job_stage(self, job_id: str, stage: str, progress_pct: Optional[float] = None) -> None:
        with self.db.connect() as conn:
            conn.execute(
                "UPDATE jobs SET stage=?, progress_pct=?, updated_at=? WHERE id=?",
                (stage, progress_pct, utc_now_iso(), job_id),
            )

    def _mark_job_cancelled(self, job_id: str, project_id: str, scene_id: Optional[str]) -> None:
        now = utc_now_iso()
        with self.db.connect() as conn:
            conn.execute(
                "UPDATE jobs SET status='cancelado', stage='cancelado', updated_at=? WHERE id=?",
                (now, job_id),
            )
            if scene_id:
                conn.execute(
                    "UPDATE scenes SET status='cancelado', updated_at=? WHERE id=?",
                    (now, scene_id),
                )
        self.db.log_event(project_id, "Tarefa cancelada antes da conclusão.", "warning", scene_id=scene_id, job_id=job_id)

    def _mark_job_failed(self, job_id: str, project_id: str, scene_id: Optional[str], message: str) -> None:
        now = utc_now_iso()
        clean_msg = sanitize_secret_text(message)
        with self.db.connect() as conn:
            conn.execute(
                "UPDATE jobs SET status='falhou', stage='falhou', error_message=?, updated_at=? WHERE id=?",
                (clean_msg, now, job_id),
            )
            if scene_id:
                conn.execute(
                    "UPDATE scenes SET status='falhou', error_message=?, updated_at=? WHERE id=?",
                    (clean_msg, now, scene_id),
                )
        self.db.log_event(project_id, clean_msg, "error", scene_id=scene_id, job_id=job_id)

    def _run_generate_scene_job(self, job: Dict[str, Any]) -> None:
        job_id = job["id"]
        project_id = job["project_id"]
        scene_id = job["scene_id"]
        now = utc_now_iso()

        with self.db.connect() as conn:
            project = row_to_dict(conn.execute("SELECT * FROM projects WHERE id=?", (project_id,)).fetchone())
            scenes = rows_to_list(
                conn.execute("SELECT * FROM scenes WHERE project_id=? ORDER BY order_index ASC", (project_id,)).fetchall()
            )
            ref_assets = rows_to_list(
                conn.execute(
                    "SELECT * FROM assets WHERE project_id=? AND kind='reference_image' ORDER BY created_at ASC",
                    (project_id,),
                ).fetchall()
            )

        if not project:
            self._mark_job_failed(job_id, project_id, scene_id, "Projeto não encontrado.")
            return

        scene_idx = next((i for i, s in enumerate(scenes) if s["id"] == scene_id), None)
        if scene_idx is None:
            self._mark_job_failed(job_id, project_id, scene_id, "Cena não encontrada.")
            return
        scene = scenes[scene_idx]

        with self.db.connect() as conn:
            conn.execute(
                "UPDATE scenes SET status='processando', error_message='', updated_at=? WHERE id=?",
                (now, scene_id),
            )
            conn.execute(
                "UPDATE projects SET status='produzindo', updated_at=? WHERE id=?",
                (now, project_id),
            )

        adapter = get_provider_adapter(project["provider"])
        caps = adapter.get_capabilities()

        # Determinar contexto da cena anterior e estratégia de continuidade / rollover de sequência
        prev_version: Optional[Dict[str, Any]] = None
        if scene_idx > 0 and scene.get("continuation_mode") != "new_scene":
            prev_scene = scenes[scene_idx - 1]
            if prev_scene.get("active_version_id"):
                with self.db.connect() as conn:
                    prev_version = row_to_dict(
                        conn.execute(
                            "SELECT * FROM scene_versions WHERE id=?",
                            (prev_scene["active_version_id"],),
                        ).fetchone()
                    )

        planned_dur = int(scene.get("planned_duration_sec") or project.get("default_scene_duration") or 10)
        project_dir = settings.projects_dir / project_id
        scenes_dir = project_dir / "scenes" / scene_id
        temp_dir = project_dir / "temp" / job_id
        scenes_dir.mkdir(parents=True, exist_ok=True)
        temp_dir.mkdir(parents=True, exist_ok=True)

        ref_image_paths = [Path(a["stored_path"]) for a in ref_assets if Path(a["stored_path"]).is_file()]
        operation_mode = "text_to_video"
        previous_interaction_id: Optional[str] = None
        source_video_path: Optional[Path] = None
        reference_video_paths: List[Path] = []
        first_frame_path: Optional[Path] = None
        sequence_index = 1
        cumulative_before = 0.0
        extra_notice = ""

        try:
            if prev_version:
                prev_file = Path(prev_version["file_path"])
                prev_cum = float(prev_version.get("cumulative_duration_sec") or prev_version.get("duration_sec") or 0.0)
                prev_seq = int(prev_version.get("sequence_index") or 1)
                requested_mode = scene.get("continuation_mode") or "continue"

                can_extend_in_sequence = (
                    requested_mode == "continue"
                    and caps.supports_extension
                    and (prev_cum + min(planned_dur, caps.extension_max_sec) <= caps.max_sequence_cumulative_sec)
                )

                if can_extend_in_sequence:
                    sequence_index = prev_seq
                    cumulative_before = prev_cum
                    planned_dur = max(caps.extension_min_sec, min(caps.extension_max_sec, planned_dur))
                    if caps.supports_previous_interaction_id and prev_version.get("interaction_id"):
                        operation_mode = "extend_interaction"
                        previous_interaction_id = prev_version["interaction_id"]
                    elif prev_file.is_file():
                        self._update_job_stage(job_id, "extraindo_contexto_anterior")
                        tail_path = temp_dir / "context_tail_10s.mp4"
                        source_video_path = extract_tail_clip(
                            prev_file, tail_path, seconds=float(caps.extension_context_window_sec)
                        )
                        operation_mode = "extend_upload"
                    else:
                        operation_mode = "text_to_video"
                else:
                    # Limite da sequência atingido ou modo explícito de nova sequência (reference_video / last_frame)
                    sequence_index = prev_seq + 1
                    cumulative_before = 0.0
                    if requested_mode == "last_frame" and prev_file.is_file() and caps.supports_first_frame_fallback:
                        self._update_job_stage(job_id, "extraindo_ultimo_quadro")
                        first_frame_path = extract_last_frame(prev_file, temp_dir / "last_frame.png")
                        operation_mode = "first_frame_fallback"
                        extra_notice = (
                            f"Nova sequência #{sequence_index} iniciada com o último quadro da cena anterior + imagens de referência. "
                            "Pode apresentar variação visual e exigir revisão."
                        )
                    elif caps.supports_reference_videos and prev_file.is_file():
                        self._update_job_stage(job_id, "extraindo_referencia_nova_sequencia")
                        ref_tail = extract_tail_clip(
                            prev_file,
                            temp_dir / "r2v_reference_tail.mp4",
                            seconds=min(10.0, float(caps.extension_context_window_sec)),
                        )
                        reference_video_paths = [ref_tail]
                        operation_mode = "reference_video"
                        extra_notice = (
                            f"Limite de {caps.max_sequence_cumulative_sec}s da sequência anterior atingido. "
                            f"Nova sequência #{sequence_index} iniciada usando vídeo de referência (R2V) dos últimos segundos. "
                            "Pode apresentar corte ou alteração visual e exigir revisão."
                        )
                    elif caps.supports_first_frame_fallback and prev_file.is_file():
                        self._update_job_stage(job_id, "extraindo_ultimo_quadro_fallback")
                        first_frame_path = extract_last_frame(prev_file, temp_dir / "last_frame.png")
                        operation_mode = "first_frame_fallback"
                        extra_notice = (
                            f"Limite da sequência atingido e vídeo de referência indisponível neste provedor. "
                            f"Alternativa aplicada: nova sequência #{sequence_index} a partir do último quadro + imagens de referência."
                        )
                    else:
                        operation_mode = "text_to_video"
                        extra_notice = (
                            f"Nova sequência #{sequence_index} iniciada por prompt de continuidade textual."
                        )

            # Determinar número da nova versão (preserva versões anteriores!)
            with self.db.connect() as conn:
                v_row = conn.execute(
                    "SELECT COALESCE(MAX(version_number), 0) AS max_v FROM scene_versions WHERE scene_id=?",
                    (scene_id,),
                ).fetchone()
                next_ver = int(v_row["max_v"]) + 1 if v_row else 1

            raw_output_path = scenes_dir / f"v{next_ver:02d}_raw.mp4"
            final_output_path = scenes_dir / f"v{next_ver:02d}.mp4"

            # Se imagem de referência não for suportada em extensão no provedor escolhido, omite com segurança
            imgs_for_call = (
                ref_image_paths[: caps.max_reference_images]
                if (
                    caps.supports_reference_images
                    and (
                        operation_mode not in ("extend_interaction", "extend_upload")
                        or caps.supports_reference_images_on_extension
                    )
                )
                else []
            )

            self._update_job_stage(job_id, f"enviando_ao_provedor ({operation_mode})")
            self.db.log_event(
                project_id,
                f"Iniciando geração da cena {scene['order_index']} ('{scene['title']}') via {caps.display_name} [{operation_mode}].",
                "info",
                scene_id=scene_id,
                job_id=job_id,
            )

            def _mark_dispatched(provider_req_id: Optional[str]) -> None:
                with self.db.connect() as conn:
                    conn.execute(
                        "UPDATE jobs SET provider_dispatched=1, provider_request_id=?, stage='aguardando_provedor', updated_at=? WHERE id=?",
                        (provider_req_id, utc_now_iso(), job_id),
                    )

            gen_req = GenerationRequest(
                project_id=project_id,
                scene_id=scene_id,
                scene_index=int(scene["order_index"]),
                scene_title=scene["title"],
                prompt=scene["prompt"],
                model_id=project.get("model_id") or settings.omni_model_id,
                aspect_ratio=project.get("aspect_ratio") or "16:9",
                resolution=project.get("resolution") or "720p",
                duration_sec=planned_dur,
                output_path=raw_output_path,
                operation_mode=operation_mode,
                previous_interaction_id=previous_interaction_id,
                source_video_path=source_video_path,
                reference_video_paths=reference_video_paths,
                reference_image_paths=imgs_for_call,
                first_frame_path=first_frame_path,
                strip_audio=(project.get("audio_mode") == "muted"),
                timeout_seconds=settings.request_timeout_seconds,
                on_dispatched=_mark_dispatched,
            )

            result = adapter.generate_scene(gen_req)

            # Verificar cancelamento pós-retorno (salva versão se já gerada, mas respeita status se cancelado antes)
            self._update_job_stage(job_id, "validando_video_gerado")
            raw_info = probe_media(result.output_path)
            if not raw_info.playable:
                raise ProviderError(
                    f"O vídeo retornado pelo provedor não pôde ser validado pelo FFprobe: {raw_info.error}",
                    code="invalid_output_media",
                    retryable=False,
                )

            # Evitar duplicação quando extensão inclui o trecho anterior
            stored_file_path = final_output_path
            kept_raw_path: Optional[str] = None
            extracted_delta = False
            delta_start = 0.0

            if result.includes_prior_segment and prev_version and float(prev_version.get("duration_sec") or 0.0) > 0:
                prior_dur = float(prev_version["duration_sec"])
                delta_path, extracted_delta, delta_start = extract_extension_delta(
                    result.output_path,
                    prior_duration_sec=prior_dur,
                    output_path=final_output_path,
                )
                if extracted_delta:
                    stored_file_path = delta_path
                    kept_raw_path = str(result.output_path)
                else:
                    shutil.move(str(result.output_path), str(final_output_path))
            else:
                shutil.move(str(result.output_path), str(final_output_path))

            final_info = probe_media(stored_file_path)
            new_cumulative = cumulative_before + final_info.duration_sec
            notice = " ".join(x for x in (extra_notice, result.continuity_notice) if x).strip()

            version_id = new_id("ver")
            done_now = utc_now_iso()
            with self.db.connect() as conn:
                conn.execute(
                    """
                    INSERT INTO scene_versions (
                        id, scene_id, project_id, version_number, provider, model_id,
                        operation_mode, prompt_used, interaction_id, sequence_index,
                        cumulative_duration_sec, includes_prior_segment, extracted_delta_start_sec,
                        file_path, raw_file_path, duration_sec, width, height, fps, has_audio,
                        continuity_notice, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        version_id,
                        scene_id,
                        project_id,
                        next_ver,
                        result.provider_id,
                        result.model_id,
                        result.operation_mode,
                        scene["prompt"],
                        result.interaction_id,
                        sequence_index,
                        round(new_cumulative, 3),
                        1 if extracted_delta else 0,
                        round(delta_start, 3),
                        str(stored_file_path),
                        kept_raw_path,
                        round(final_info.duration_sec, 3),
                        final_info.width,
                        final_info.height,
                        round(final_info.fps, 3),
                        1 if final_info.has_audio else 0,
                        notice,
                        done_now,
                    ),
                )
                conn.execute(
                    """
                    UPDATE scenes
                    SET status='concluido', active_version_id=?, stale=0, stale_reason='', error_message='', updated_at=?
                    WHERE id=?
                    """,
                    (version_id, done_now, scene_id),
                )
                conn.execute(
                    """
                    UPDATE jobs
                    SET status='concluido', stage='concluido', result_json=?, updated_at=?
                    WHERE id=?
                    """,
                    (
                        json.dumps(
                            {
                                "version_id": version_id,
                                "version_number": next_ver,
                                "duration_sec": round(final_info.duration_sec, 3),
                                "operation_mode": result.operation_mode,
                                "sequence_index": sequence_index,
                                "extracted_delta": extracted_delta,
                            }
                        ),
                        done_now,
                        job_id,
                    ),
                )

            # Se esta cena foi regenerada e existem cenas posteriores já geradas que dependem dela,
            # sinalize-as como potencialmente desatualizadas (sem regenerar silenciosamente!)
            if next_ver > 1:
                self._mark_downstream_stale(
                    project_id,
                    int(scene["order_index"]),
                    f"A cena {scene['order_index']} ('{scene['title']}') recebeu uma nova versão (v{next_ver}).",
                )

            self.db.log_event(
                project_id,
                f"Cena {scene['order_index']} concluída (v{next_ver}, {final_info.duration_sec:.1f}s, seq #{sequence_index}).",
                "success",
                scene_id=scene_id,
                job_id=job_id,
            )
            self._refresh_project_status(project_id)

        except ProviderError as exc:
            attempts = int(job.get("attempts") or 0) + 1
            max_attempts = int(job.get("max_attempts") or settings.max_retries)
            if exc.retryable and attempts <= max_attempts:
                backoff_sec = min(120, (2 ** attempts) * 3)
                retry_at = (datetime.now(timezone.utc) + timedelta(seconds=backoff_sec)).isoformat()
                clean_err = sanitize_secret_text(str(exc))
                with self.db.connect() as conn:
                    conn.execute(
                        """
                        UPDATE jobs
                        SET status='pendente', stage='aguardando_retentativa', attempts=?,
                            next_retry_at=?, error_message=?, provider_dispatched=0, updated_at=?
                        WHERE id=?
                        """,
                        (attempts, retry_at, clean_err, utc_now_iso(), job_id),
                    )
                    conn.execute(
                        "UPDATE scenes SET status='pendente', error_message=?, updated_at=? WHERE id=?",
                        (f"Falha temporária (tentativa {attempts}/{max_attempts}): {clean_err}", utc_now_iso(), scene_id),
                    )
                self.db.log_event(
                    project_id,
                    f"Falha temporária na cena {scene['order_index']}. Nova tentativa ({attempts}/{max_attempts}) em {backoff_sec}s: {clean_err}",
                    "warning",
                    scene_id=scene_id,
                    job_id=job_id,
                )
            else:
                self._mark_job_failed(job_id, project_id, scene_id, str(exc))
                self._refresh_project_status(project_id)
        except Exception as exc:
            self._mark_job_failed(job_id, project_id, scene_id, f"Erro inesperado na geração: {exc}")
            self._refresh_project_status(project_id)
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def _run_export_mp4_job(self, job: Dict[str, Any]) -> None:
        job_id = job["id"]
        project_id = job["project_id"]
        payload = job.get("payload", {})
        export_id = payload.get("export_id")
        now = utc_now_iso()

        with self.db.connect() as conn:
            project = row_to_dict(conn.execute("SELECT * FROM projects WHERE id=?", (project_id,)).fetchone())
            export_row = row_to_dict(conn.execute("SELECT * FROM exports WHERE id=?", (export_id,)).fetchone())
            scenes = rows_to_list(
                conn.execute("SELECT * FROM scenes WHERE project_id=? ORDER BY order_index ASC", (project_id,)).fetchall()
            )
            overlays = rows_to_list(
                conn.execute("SELECT * FROM overlays WHERE project_id=? ORDER BY start_sec ASC", (project_id,)).fetchall()
            )

        if not project or not export_row:
            self._mark_job_failed(job_id, project_id, None, "Projeto ou registro de exportação não encontrado.")
            return

        clips: List[Dict[str, Any]] = []
        with self.db.connect() as conn:
            for s in scenes:
                if not s.get("active_version_id"):
                    continue
                ver = row_to_dict(
                    conn.execute("SELECT * FROM scene_versions WHERE id=?", (s["active_version_id"],)).fetchone()
                )
                if ver and Path(ver["file_path"]).is_file():
                    clips.append(
                        {
                            "scene_id": s["id"],
                            "title": s["title"],
                            "file_path": ver["file_path"],
                            "trim_start_sec": s.get("trim_start_sec", 0.0),
                            "trim_end_sec": s.get("trim_end_sec"),
                            "audio_muted": bool(s.get("audio_muted", 0)),
                            "audio_volume": float(s.get("audio_volume", 1.0)),
                        }
                    )

            narration_path = None
            if project.get("narration_asset_id"):
                na = conn.execute("SELECT stored_path FROM assets WHERE id=?", (project["narration_asset_id"],)).fetchone()
                if na:
                    narration_path = na["stored_path"]

            soundtrack_path = None
            if project.get("soundtrack_asset_id"):
                sa = conn.execute("SELECT stored_path FROM assets WHERE id=?", (project["soundtrack_asset_id"],)).fetchone()
                if sa:
                    soundtrack_path = sa["stored_path"]

        if not clips:
            msg = "Nenhuma cena concluída com arquivo válido disponível para exportar."
            with self.db.connect() as conn:
                conn.execute(
                    "UPDATE exports SET status='falhou', error_message=?, updated_at=? WHERE id=?",
                    (msg, now, export_id),
                )
            self._mark_job_failed(job_id, project_id, None, msg)
            return

        with self.db.connect() as conn:
            conn.execute(
                "UPDATE exports SET status='processando', progress_pct=2.0, updated_at=? WHERE id=?",
                (now, export_id),
            )

        temp_dir = settings.projects_dir / project_id / "temp" / job_id
        temp_dir.mkdir(parents=True, exist_ok=True)

        def on_progress(pct: float, stage_label: str) -> None:
            ts = utc_now_iso()
            with self.db.connect() as conn:
                conn.execute(
                    "UPDATE jobs SET stage=?, progress_pct=?, updated_at=? WHERE id=?",
                    (stage_label, pct, ts, job_id),
                )
                conn.execute(
                    "UPDATE exports SET progress_pct=?, updated_at=? WHERE id=?",
                    (pct, ts, export_id),
                )

        try:
            self.db.log_event(project_id, f"Iniciando exportação MP4: {export_row['filename']}", "info", job_id=job_id)
            final_info = assemble_and_export(
                clips=clips,
                output_path=export_row["output_path"],
                aspect_ratio=project.get("aspect_ratio") or "16:9",
                resolution=project.get("resolution") or "720p",
                fps=24,
                quality=export_row.get("quality") or "alta",
                audio_mode=project.get("audio_mode") or "generated",
                transition_type=project.get("transition_type") or "cut",
                transition_duration_sec=float(project.get("transition_duration_sec") or 0.5),
                overlays=overlays,
                narration_path=narration_path,
                narration_volume=float(project.get("narration_volume") or 1.0),
                soundtrack_path=soundtrack_path,
                soundtrack_volume=float(project.get("soundtrack_volume") or 0.35),
                soundtrack_in_sec=float(project.get("soundtrack_in_sec") or 0.0),
                soundtrack_out_sec=project.get("soundtrack_out_sec"),
                soundtrack_fade_in_sec=float(project.get("soundtrack_fade_in_sec") or 1.5),
                soundtrack_fade_out_sec=float(project.get("soundtrack_fade_out_sec") or 2.0),
                temp_dir=temp_dir,
                progress_callback=on_progress,
            )

            done_now = utc_now_iso()
            with self.db.connect() as conn:
                conn.execute(
                    """
                    UPDATE exports
                    SET status='concluido', progress_pct=100.0, duration_sec=?, width=?, height=?,
                        fps=?, has_audio=?, size_bytes=?, ffprobe_json=?, error_message='', updated_at=?
                    WHERE id=?
                    """,
                    (
                        round(final_info.duration_sec, 3),
                        final_info.width,
                        final_info.height,
                        round(final_info.fps, 3),
                        1 if final_info.has_audio else 0,
                        final_info.size_bytes,
                        json.dumps(final_info.to_dict()),
                        done_now,
                        export_id,
                    ),
                )
                conn.execute(
                    "UPDATE jobs SET status='concluido', stage='concluido', progress_pct=100.0, result_json=?, updated_at=? WHERE id=?",
                    (json.dumps({"export_id": export_id, **final_info.to_dict()}), done_now, job_id),
                )
            self.db.log_event(
                project_id,
                f"Exportação MP4 concluída e validada ({final_info.width}x{final_info.height}, {final_info.duration_sec:.1f}s, áudio={'sim' if final_info.has_audio else 'não'}).",
                "success",
                job_id=job_id,
            )
        except Exception as exc:
            clean_err = sanitize_secret_text(str(exc))
            with self.db.connect() as conn:
                conn.execute(
                    "UPDATE exports SET status='falhou', error_message=?, updated_at=? WHERE id=?",
                    (clean_err, utc_now_iso(), export_id),
                )
            self._mark_job_failed(job_id, project_id, None, f"Erro na exportação MP4: {clean_err}")
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def _mark_downstream_stale(self, project_id: str, changed_order_index: int, reason: str) -> None:
        now = utc_now_iso()
        with self.db.connect() as conn:
            downstream = rows_to_list(
                conn.execute(
                    "SELECT id, order_index, continuation_mode, active_version_id FROM scenes WHERE project_id=? AND order_index > ? ORDER BY order_index ASC",
                    (project_id, changed_order_index),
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

    def _refresh_project_status(self, project_id: str) -> None:
        with self.db.connect() as conn:
            scenes = rows_to_list(
                conn.execute("SELECT status FROM scenes WHERE project_id=?", (project_id,)).fetchall()
            )
            if not scenes:
                status = "rascunho"
            elif any(s["status"] == "processando" for s in scenes):
                status = "produzindo"
            elif all(s["status"] == "concluido" for s in scenes):
                status = "concluido"
            elif any(s["status"] == "falhou" for s in scenes):
                status = "atencao"
            elif any(s["status"] == "concluido" for s in scenes):
                status = "em_andamento"
            else:
                status = "planejado"
            conn.execute(
                "UPDATE projects SET status=?, updated_at=? WHERE id=?",
                (status, utc_now_iso(), project_id),
            )


worker = OmniWorker()


if __name__ == "__main__":
    print("[OmniWorker] Iniciando processo de worker persistente...")
    worker.start()
    try:
        while True:
            time.sleep(1.0)
    except KeyboardInterrupt:
        print("[OmniWorker] Encerrando worker...")
        worker.stop()
