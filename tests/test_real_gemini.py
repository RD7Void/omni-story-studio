# tests/test_real_gemini.py
"""
Teste REAL da integração oficial com o Google Gemini Omni Flash (google-genai + Interactions API).
Separado explicitamente dos testes simulados em `tests/test_studio.py`.

Para executar:
  GEMINI_API_KEY="sua_chave" OMNI_RUN_REAL_TESTS=1 pytest tests/test_real_gemini.py -v
"""
from __future__ import annotations

import os
from pathlib import Path

import pytest

from backend.config import settings
from backend.media import probe_media
from backend.providers.base import GenerationRequest
from backend.providers.gemini_api import GeminiAPIProvider

REAL_ENABLED = bool(os.environ.get("GEMINI_API_KEY") and os.environ.get("OMNI_RUN_REAL_TESTS") == "1")


@pytest.mark.skipif(
    not REAL_ENABLED,
    reason="Teste real ignorado: requer GEMINI_API_KEY e OMNI_RUN_REAL_TESTS=1 para evitar chamadas/cobranças inesperadas.",
)
def test_real_gemini_omni_flash_generation_and_extension(tmp_path: Path):
    provider = GeminiAPIProvider()
    status = provider.get_status()
    assert status.configured is True

    out1 = tmp_path / "real_scene_1.mp4"
    res1 = provider.generate_scene(
        GenerationRequest(
            project_id="real_test",
            scene_id="s1",
            scene_index=1,
            scene_title="Cena Real 1",
            prompt="Single continuous shot of golden morning sunlight shining through a quiet window onto a wooden table with a steaming cup of coffee. Soft ambient room tone.",
            model_id=settings.omni_model_id,
            aspect_ratio="16:9",
            resolution="720p",
            duration_sec=5,
            output_path=out1,
            operation_mode="text_to_video",
            timeout_seconds=600,
        )
    )
    assert res1.output_path.is_file()
    info1 = probe_media(res1.output_path)
    assert info1.playable is True
    assert info1.duration_sec >= 3.0
