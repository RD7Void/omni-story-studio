# backend/providers/demo_local.py
from __future__ import annotations

import time
from typing import Any, Dict

from backend.config import settings
from backend.media import generate_synthetic_demo_clip
from backend.providers.base import (
    GenerationRequest,
    GenerationResult,
    ProviderCapabilities,
    ProviderError,
    ProviderStatus,
    VideoProviderAdapter,
)


class DemoLocalProvider(VideoProviderAdapter):
    """
    Modo de DEMONSTRAÇÃO LOCAL (explicitamente identificado).
    Gera clipes MP4 sintéticos com FFmpeg apenas para testar fila, continuidade,
    limite de sequência, deduplicação de extensão e exportação sem credenciais Google.
    """

    def get_capabilities(self) -> ProviderCapabilities:
        return ProviderCapabilities(
            provider_id="demo_local",
            display_name="MODO DEMONSTRAÇÃO LOCAL (FFmpeg — NÃO É GOOGLE)",
            is_demo=True,
            official_api_type="Demonstração local sintética (sem chamadas à API do Google)",
            default_model_id="demo-local-ffmpeg",
            supported_aspect_ratios=["16:9", "9:16"],
            supported_resolutions=["360p", "720p", "1080p"],
            min_scene_duration_sec=3,
            max_scene_duration_sec=15,
            default_scene_duration_sec=10,
            supports_extension=True,
            extension_min_sec=3,
            extension_max_sec=10,
            extension_context_window_sec=10,
            max_sequence_cumulative_sec=30,
            supports_previous_interaction_id=True,
            supports_reference_images=True,
            max_reference_images=6,
            supports_reference_images_on_extension=True,
            supports_reference_videos=True,
            max_reference_videos_short=3,
            max_reference_videos_long=1,
            supports_reference_videos_on_extension=False,
            supports_first_frame_fallback=True,
            supports_generated_audio=True,
            supports_remote_cancel=True,
            max_upload_video_duration_sec=15,
            regional_restrictions_note="Execução 100% local. Apenas para demonstração da interface e pipeline FFmpeg.",
            pricing_url="https://ai.google.dev/gemini-api/docs/pricing",
            docs_url="https://aistudio.google.com/docs/omni.md",
            limitations=[
                "MODO DEMONSTRAÇÃO: gera vídeos sintéticos locais com FFmpeg, não usa Gemini Omni Flash.",
                "Use apenas para validar o fluxo de edição, fila, continuidade e exportação MP4 sem credenciais.",
            ],
        )

    def get_status(self) -> ProviderStatus:
        caps = self.get_capabilities()
        enabled = settings.allow_demo_mode
        return ProviderStatus(
            provider_id="demo_local",
            display_name=caps.display_name,
            state="demonstracao_local" if enabled else "indisponivel",
            configured=enabled,
            is_demo=True,
            active_model_id="demo-local-ffmpeg",
            summary=(
                "MODO DEMONSTRAÇÃO LOCAL ATIVO — gera clipes sintéticos via FFmpeg para testes locais. "
                "Não representa geração real do Google Gemini Omni Flash."
                if enabled
                else "Modo demonstração local desabilitado em OMNI_ALLOW_DEMO_MODE."
            ),
            setup_instructions=[
                "Este modo existe apenas para demonstração local sem chave de API.",
                "Para geração real com Gemini Omni Flash, selecione 'gemini_api' e configure GEMINI_API_KEY.",
            ],
            checks={"is_demo": True, "allow_demo_mode": enabled},
            capabilities=caps,
        )

    def estimate_cost(self, scene_count: int, total_planned_sec: int, resolution: str) -> Dict[str, Any]:
        return {
            "estimable": True,
            "approximate": True,
            "scene_count": scene_count,
            "total_planned_sec": total_planned_sec,
            "resolution": resolution,
            "estimated_usd": 0.0,
            "message": "MODO DEMONSTRAÇÃO LOCAL: custo R$ 0,00 (execução local com FFmpeg, sem chamadas ao Google).",
            "pricing_url": "https://ai.google.dev/gemini-api/docs/pricing",
        }

    def generate_scene(self, req: GenerationRequest) -> GenerationResult:
        if not settings.allow_demo_mode:
            raise ProviderError("Modo demonstração local está desabilitado no servidor.", code="demo_disabled")

        if req.on_dispatched:
            req.on_dispatched(f"demo_{req.scene_id}")

        time.sleep(0.15)
        duration = max(3, min(15, int(req.duration_sec)))
        generate_synthetic_demo_clip(
            output_path=req.output_path,
            duration_sec=duration,
            aspect_ratio=req.aspect_ratio,
            resolution=req.resolution if req.resolution in ("360p", "720p", "1080p") else "720p",
            scene_index=req.scene_index,
            scene_title=req.scene_title,
            include_audio=not req.strip_audio,
        )
        return GenerationResult(
            output_path=req.output_path,
            provider_id="demo_local",
            model_id="demo-local-ffmpeg",
            operation_mode=f"demo:{req.operation_mode}",
            interaction_id=f"demo_int_{req.scene_id}_{int(time.time())}",
            includes_prior_segment=False,
            continuity_notice=(
                "MODO DEMONSTRAÇÃO LOCAL: clipe sintético gerado via FFmpeg apenas para teste do fluxo."
            ),
            raw_metadata={"demo": True, "requested_mode": req.operation_mode},
        )
