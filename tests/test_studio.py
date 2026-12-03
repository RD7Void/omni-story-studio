# tests/test_studio.py
"""
Suíte de testes automatizados LOCAIS / SIMULADOS do Omni Story Studio.
Estes testes validam persistência, planejamento, fila, tratamento de erros,
passagem de contexto, limite de sequência, deduplicação de extensões e exportação
MP4 real via FFmpeg/FFprobe.

NOTA: Estes testes NÃO validam a API real do Google. Para validação real com
credenciais GEMINI_API_KEY, execute `tests/test_real_gemini.py`.
"""
from __future__ import annotations

import os
import shutil
import time
from pathlib import Path
from typing import List

import pytest
from fastapi.testclient import TestClient

from backend.config import sanitize_secret_text, settings
from backend.database import Database, new_id, utc_now_iso
from backend.media import (
    assemble_and_export,
    check_media_tools,
    extract_extension_delta,
    generate_synthetic_demo_clip,
    probe_media,
)
from backend.providers import GenerationRequest, GenerationResult, ProviderError, get_provider_adapter
from backend.providers.gemini_api import GeminiAPIProvider
from backend.worker import OmniWorker


def _ffmpeg_available() -> bool:
    info = check_media_tools()
    return bool(info["ffmpeg_available"] and info["ffprobe_available"])


@pytest.fixture()
def isolated_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Isola banco SQLite, diretório de projetos e desabilita worker embutido automático."""
    data_dir = tmp_path / "data"
    projects_dir = data_dir / "projects"
    projects_dir.mkdir(parents=True, exist_ok=True)

    monkeypatch.setattr(settings, "data_dir", data_dir)
    monkeypatch.setattr(settings, "embedded_worker", False)
    monkeypatch.setattr(settings, "gemini_api_key", "")
    monkeypatch.setattr(settings, "provider", "gemini_api")
    monkeypatch.setattr(settings, "allow_demo_mode", True)

    test_db = Database(data_dir / "test_omni.db")
    import backend.app as app_mod
    import backend.worker as worker_mod

    monkeypatch.setattr(app_mod, "db", test_db)
    monkeypatch.setattr(worker_mod, "default_db", test_db)
    test_worker = OmniWorker(database=test_db, poll_interval=0.1)
    monkeypatch.setattr(app_mod, "worker", test_worker)

    client = TestClient(app_mod.app)
    yield client, test_db, test_worker, data_dir
    test_worker.stop()


def test_1_project_creation_retrieval_and_secret_free_metadata(isolated_env):
    client, _, _, _ = isolated_env
    res = client.post(
        "/api/projects",
        json={
            "title": "Curta Teste",
            "script_text": "CENA 1\nUma rua chuvosa à noite.",
            "aspect_ratio": "16:9",
            "resolution": "720p",
            "default_scene_duration": 10,
        },
    )
    assert res.status_code == 201
    proj = res.json()
    pid = proj["id"]
    assert proj["title"] == "Curta Teste"

    # Recuperação
    got = client.get(f"/api/projects/{pid}")
    assert got.status_code == 200
    assert got.json()["id"] == pid

    # Duplicação
    dup = client.post(f"/api/projects/{pid}/duplicate")
    assert dup.status_code == 201
    assert "(Cópia)" in dup.json()["title"]

    # Exportação de metadados sem segredos
    meta = client.get(f"/api/projects/{pid}/metadata-export")
    assert meta.status_code == 200
    body = meta.json()
    assert body["credentials_included"] is False
    assert "AIza" not in str(body)


def test_2_editable_script_planning_and_stale_dependency_flag(isolated_env):
    client, test_db, _, _ = isolated_env
    script = (
        "## CENA 1 — Abertura\n"
        "Clara caminha pela estação sob neblina.\n\n"
        "## CENA 2 — O Relógio\n"
        "Ela olha para o relógio parado na plataforma.\n\n"
        "## CENA 3 — O Trem\n"
        "O trem surge ao longe iluminando os trilhos."
    )
    proj = client.post("/api/projects", json={"title": "Planejamento", "script_text": script}).json()
    pid = proj["id"]

    planned = client.post(f"/api/projects/{pid}/plan", json={"use_ai_if_available": False, "replace_existing": True})
    assert planned.status_code == 200
    scenes = planned.json()["scenes"]
    assert len(scenes) == 3
    assert scenes[0]["order_index"] == 1
    assert scenes[1]["depends_on_scene_id"] == scenes[0]["id"]
    assert scenes[2]["depends_on_scene_id"] == scenes[1]["id"]

    # Simula que cena 2 já possui uma versão concluída e edita o prompt da cena 1
    with test_db.connect() as conn:
        ver_id = new_id("ver")
        conn.execute(
            """
            INSERT INTO scene_versions (
                id, scene_id, project_id, version_number, provider, model_id, operation_mode,
                prompt_used, file_path, duration_sec, created_at
            ) VALUES (?, ?, ?, 1, 'demo_local', 'demo', 'text_to_video', 'p', 'fake.mp4', 10.0, ?)
            """,
            (ver_id, scenes[1]["id"], pid, utc_now_iso()),
        )
        conn.execute("UPDATE scenes SET status='concluido', active_version_id=? WHERE id=?", (ver_id, scenes[1]["id"]))

    edited = client.patch(
        f"/api/projects/{pid}/scenes/{scenes[0]['id']}",
        json={"prompt": "Novo prompt editado da Cena 1"},
    )
    assert edited.status_code == 200
    updated_scenes = edited.json()["scenes"]
    assert updated_scenes[0]["prompt"] == "Novo prompt editado da Cena 1"
    assert updated_scenes[1]["stale"] is True


def test_3_queue_persistence_and_restart_recovery_without_duplicate_billing(isolated_env):
    client, test_db, _, _ = isolated_env
    proj = client.post("/api/projects", json={"title": "Fila Persistente", "script_text": "CENA 1\nTeste\n\nCENA 2\nTeste 2"}).json()
    pid = proj["id"]
    scenes = client.post(f"/api/projects/{pid}/plan", json={"use_ai_if_available": False}).json()["scenes"]

    now = utc_now_iso()
    j_pre = new_id("job")
    j_post = new_id("job")
    with test_db.connect() as conn:
        # Job interrompido ANTES de enviar ao provedor -> deve voltar para 'pendente'
        conn.execute(
            "INSERT INTO jobs (id, project_id, scene_id, job_type, status, stage, provider_dispatched, created_at, updated_at) VALUES (?, ?, ?, 'generate_scene', 'processando', 'preparando', 0, ?, ?)",
            (j_pre, pid, scenes[0]["id"], now, now),
        )
        # Job interrompido APÓS enviar ao provedor -> NÃO deve reenviar automaticamente (evita cobrança duplicada)
        conn.execute(
            "INSERT INTO jobs (id, project_id, scene_id, job_type, status, stage, provider_dispatched, created_at, updated_at) VALUES (?, ?, ?, 'generate_scene', 'processando', 'aguardando_provedor', 1, ?, ?)",
            (j_post, pid, scenes[1]["id"], now, now),
        )

    recovered = test_db.recover_interrupted_jobs()
    assert recovered == 2

    with test_db.connect() as conn:
        row_pre = conn.execute("SELECT status FROM jobs WHERE id=?", (j_pre,)).fetchone()
        row_post = conn.execute("SELECT status, error_message FROM jobs WHERE id=?", (j_post,)).fetchone()

    assert row_pre["status"] == "pendente"
    assert row_post["status"] == "falhou"
    assert "cobrança duplicada" in row_post["error_message"].lower()


def test_4_missing_credentials_and_api_error_classification(isolated_env):
    client, _, _, _ = isolated_env
    status = client.get("/api/system/status").json()
    assert status["active_provider_status"]["state"] == "configuracao_necessaria"
    assert status["active_provider_status"]["configured"] is False

    proj = client.post("/api/projects", json={"title": "Sem Chave", "script_text": "CENA 1\nTeste"}).json()
    client.post(f"/api/projects/{proj['id']}/plan", json={"use_ai_if_available": False})

    # Tentar iniciar produção sem GEMINI_API_KEY deve falhar explicitamente (nunca simular)
    start_res = client.post(f"/api/projects/{proj['id']}/production/start", json={})
    assert start_res.status_code == 400
    assert "Configuração necessária" in start_res.json()["detail"]

    # Classificação de erros e sanitização de segredos
    gem = GeminiAPIProvider()
    err_quota = gem._classify_exception(RuntimeError("429 RESOURCE_EXHAUSTED quota exceeded key=AIzaSySecretKey12345678901234567890"))
    assert err_quota.code == "quota_exceeded"
    assert err_quota.retryable is True
    assert "AIzaSySecretKey" not in str(err_quota)

    err_region = gem._classify_exception(RuntimeError("Video upload is not available in EEA region"))
    assert err_region.code == "region_blocked"
    assert err_region.retryable is False

    err_policy = gem._classify_exception(RuntimeError("Request blocked due to safety policy"))
    assert err_policy.code == "content_policy"
    assert err_policy.retryable is False

    sanitized = sanitize_secret_text("Bearer ya29.secret_token_xyz ?key=abc123")
    assert "ya29.secret_token_xyz" not in sanitized
    assert "abc123" not in sanitized


@pytest.mark.skipif(not _ffmpeg_available(), reason="FFmpeg/FFprobe necessários para testes de vídeo")
def test_5_and_6_context_passing_sequence_limit_and_rollover(isolated_env, monkeypatch: pytest.MonkeyPatch):
    """
    Valida:
    - Cena 1 -> text_to_video (10s, seq #1, cum 10s)
    - Cena 2 -> extend_interaction passando previous_interaction_id da cena 1 (10s, seq #1, cum 20s)
    - Cena 3 -> extend_interaction passando previous_interaction_id da cena 2 (10s, seq #1, cum 30s)
    - Cena 4 -> limite de 30s atingido -> inicia nova sequência #2 via reference_video com trecho extraído da cena 3!
    """
    client, test_db, test_worker, _ = isolated_env
    recorded_calls: List[GenerationRequest] = []

    class SpyAdapter:
        def __init__(self):
            self._base = get_provider_adapter("gemini_api")

        def get_capabilities(self):
            return self._base.get_capabilities()

        def get_status(self):
            st = self._base.get_status()
            st.configured = True
            st.state = "pronto"
            return st

        def estimate_cost(self, sc, sec, res):
            return self._base.estimate_cost(sc, sec, res)

        def generate_scene(self, req: GenerationRequest) -> GenerationResult:
            recorded_calls.append(req)
            if req.on_dispatched:
                req.on_dispatched(f"spy_{req.scene_index}")
            generate_synthetic_demo_clip(
                output_path=req.output_path,
                duration_sec=req.duration_sec,
                aspect_ratio=req.aspect_ratio,
                resolution="360p",
                scene_index=req.scene_index,
                scene_title=req.scene_title,
            )
            return GenerationResult(
                output_path=req.output_path,
                provider_id="gemini_api",
                model_id=req.model_id,
                operation_mode=req.operation_mode,
                interaction_id=f"int_scene_{req.scene_index}",
                includes_prior_segment=False,
                continuity_notice="Continuidade verificada em teste simulado.",
            )

    spy = SpyAdapter()
    import backend.app as app_mod
    import backend.worker as worker_mod

    monkeypatch.setattr(app_mod, "get_provider_adapter", lambda _pid: spy)
    monkeypatch.setattr(worker_mod, "get_provider_adapter", lambda _pid: spy)

    script = "Cena 1.\n\nCena 2.\n\nCena 3.\n\nCena 4."
    proj = client.post("/api/projects", json={"title": "Sequencia 40s", "script_text": script, "resolution": "360p"}).json()
    pid = proj["id"]
    client.post(f"/api/projects/{pid}/plan", json={"use_ai_if_available": False})
    res = client.post(f"/api/projects/{pid}/production/start", json={})
    assert res.status_code == 200

    # Executa a fila sequencialmente até concluir todas as 4 cenas
    for _ in range(40):
        test_worker.dispatch_pending_once()
        time.sleep(0.2)
        detail = client.get(f"/api/projects/{pid}").json()
        if all(s["status"] == "concluido" for s in detail["scenes"]):
            break

    detail = client.get(f"/api/projects/{pid}").json()
    assert len(recorded_calls) == 4
    assert recorded_calls[0].operation_mode == "text_to_video"
    assert recorded_calls[1].operation_mode == "extend_interaction"
    assert recorded_calls[1].previous_interaction_id == "int_scene_1"
    assert recorded_calls[2].operation_mode == "extend_interaction"
    assert recorded_calls[2].previous_interaction_id == "int_scene_2"
    # Cena 4 ultrapassaria 30s acumulados -> inicia nova sequência #2 usando vídeo de referência (R2V)
    assert recorded_calls[3].operation_mode == "reference_video"
    assert len(recorded_calls[3].reference_video_paths) == 1
    assert detail["scenes"][3]["active_version"]["sequence_index"] == 2


@pytest.mark.skipif(not _ffmpeg_available(), reason="FFmpeg/FFprobe necessários para testes de vídeo")
def test_7_and_8_extension_deduplication_and_mp4_export_validation(tmp_path: Path):
    """
    Valida:
    - Deduplicação de extensão: se o provedor devolver 9s (5s originais + 4s novos),
      extrai apenas os 4s novos para não duplicar o trecho anterior na montagem.
    - Montagem + composição de texto/legenda + exportação MP4 H.264/AAC/yuv420p
      com cenas de durações variáveis e validação final via FFprobe.
    """
    clip1 = generate_synthetic_demo_clip(tmp_path / "c1.mp4", 4, "16:9", "360p", 1, "Cena 1")
    extended_cumulative = generate_synthetic_demo_clip(tmp_path / "c2_ext_cum.mp4", 7, "16:9", "360p", 2, "Cena 2")

    delta_path, extracted, offset = extract_extension_delta(
        extended_cumulative, prior_duration_sec=4.0, output_path=tmp_path / "c2_delta.mp4"
    )
    assert extracted is True
    assert offset == 4.0
    delta_info = probe_media(delta_path)
    assert delta_info.playable is True
    assert 2.5 <= delta_info.duration_sec <= 3.5  # apenas os ~3s novos, sem duplicar os 4s anteriores

    # Exportação final com 2 cenas de duração variável (4s + 3s = ~7s) + legenda composta
    final_mp4 = tmp_path / "final_export.mp4"
    info = assemble_and_export(
        clips=[
            {"title": "Cena 1", "file_path": str(clip1), "audio_muted": False, "audio_volume": 1.0},
            {"title": "Cena 2", "file_path": str(delta_path), "audio_muted": False, "audio_volume": 1.0},
        ],
        output_path=final_mp4,
        aspect_ratio="16:9",
        resolution="360p",
        fps=24,
        quality="rascunho",
        audio_mode="generated",
        transition_type="cut",
        overlays=[
            {
                "kind": "title",
                "text": "Omni Story Studio",
                "start_sec": 0.5,
                "duration_sec": 2.5,
                "position": "bottom",
                "font_size": 28,
                "color": "#FFFFFF",
                "bg_color": "rgba(11,11,16,0.65)",
                "animation": "fade",
            }
        ],
    )
    assert final_mp4.is_file()
    assert info.playable is True
    assert info.width == 640 and info.height == 360
    assert info.video_codec == "h264"
    assert info.pix_fmt == "yuv420p"
    assert info.has_audio is True
    assert info.audio_codec == "aac"
    assert 6.2 <= info.duration_sec <= 7.8  # soma sem duplicação (~4s + ~3s)
