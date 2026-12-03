# backend/providers/google_cloud.py
from __future__ import annotations

from pathlib import Path
from typing import Any, Dict

from backend.config import settings
from backend.providers.base import (
    GenerationRequest,
    GenerationResult,
    ProviderCapabilities,
    ProviderError,
    ProviderStatus,
    VideoProviderAdapter,
)


class GoogleCloudProvider(VideoProviderAdapter):
    """
    Adaptador secundário dedicado ao Google Cloud / Gemini Enterprise Agent Platform.
    Mantém parâmetros, limites e credenciais estritamente separados da Gemini API.
    """

    def get_capabilities(self) -> ProviderCapabilities:
        return ProviderCapabilities(
            provider_id="google_cloud",
            display_name="Google Cloud / Gemini Enterprise Agent Platform",
            is_demo=False,
            official_api_type="Google Cloud / Vertex AI (credenciais de projeto GCP)",
            default_model_id=settings.omni_model_id,
            supported_aspect_ratios=["16:9", "9:16"],
            supported_resolutions=["720p", "1080p"],
            min_scene_duration_sec=4,
            max_scene_duration_sec=10,
            default_scene_duration_sec=10,
            supports_extension=True,
            extension_min_sec=4,
            extension_max_sec=10,
            extension_context_window_sec=10,
            max_sequence_cumulative_sec=30,
            supports_previous_interaction_id=False,
            supports_reference_images=True,
            max_reference_images=3,
            supports_reference_images_on_extension=False,
            supports_reference_videos=False,
            max_reference_videos_short=0,
            max_reference_videos_long=0,
            supports_reference_videos_on_extension=False,
            supports_first_frame_fallback=True,
            supports_generated_audio=True,
            supports_remote_cancel=False,
            max_upload_video_duration_sec=10,
            regional_restrictions_note=(
                "Disponibilidade sujeita à região configurada em GOOGLE_CLOUD_LOCATION, "
                "habilitação do modelo no projeto GCP e políticas de IAM da organização."
            ),
            pricing_url="https://cloud.google.com/vertex-ai/generative-ai/pricing",
            docs_url="https://cloud.google.com/vertex-ai/generative-ai/docs",
            limitations=[
                "Parâmetros e limites distintos da Gemini API (AI Studio): não misture configurações entre provedores.",
                "Requer GOOGLE_CLOUD_PROJECT, GOOGLE_CLOUD_LOCATION e credenciais ADC/Service Account configuradas.",
                "A disponibilidade do modelo gemini-omni-1.2-flash no Vertex AI / Enterprise depende da liberação oficial para o projeto e região.",
            ],
        )

    def get_status(self) -> ProviderStatus:
        caps = self.get_capabilities()
        has_project = bool(settings.google_cloud_project)
        creds_path = settings.google_application_credentials
        creds_exists = bool(creds_path and Path(creds_path).is_file())
        configured = has_project and creds_exists

        checks: Dict[str, Any] = {
            "google_cloud_project": settings.google_cloud_project or None,
            "google_cloud_location": settings.google_cloud_location,
            "credentials_file_configured": bool(creds_path),
            "credentials_file_exists": creds_exists,
            "model_id": settings.omni_model_id,
        }

        setup_instructions = [
            "1. Configure GOOGLE_CLOUD_PROJECT e GOOGLE_CLOUD_LOCATION no arquivo .env.",
            "2. Defina GOOGLE_APPLICATION_CREDENTIALS apontando para o JSON de Service Account com permissão Vertex AI User.",
            "3. Confirme no console Google Cloud se o modelo configurado está habilitado na região escolhida.",
            "Observação: a integração principal recomendada neste projeto é 'gemini_api' (SDK google-genai + Interactions API).",
        ]

        if not configured:
            return ProviderStatus(
                provider_id="google_cloud",
                display_name=caps.display_name,
                state="configuracao_necessaria",
                configured=False,
                is_demo=False,
                active_model_id=settings.omni_model_id,
                summary=(
                    "Configuração necessária: defina GOOGLE_CLOUD_PROJECT e GOOGLE_APPLICATION_CREDENTIALS "
                    "para habilitar o adaptador Google Cloud, ou utilize a integração principal 'gemini_api'."
                ),
                setup_instructions=setup_instructions,
                checks=checks,
                capabilities=caps,
            )

        return ProviderStatus(
            provider_id="google_cloud",
            display_name=caps.display_name,
            state="pronto",
            configured=True,
            is_demo=False,
            active_model_id=settings.omni_model_id,
            summary=f"Credenciais Google Cloud detectadas para o projeto '{settings.google_cloud_project}' ({settings.google_cloud_location}).",
            setup_instructions=setup_instructions,
            checks=checks,
            capabilities=caps,
        )

    def estimate_cost(self, scene_count: int, total_planned_sec: int, resolution: str) -> Dict[str, Any]:
        return {
            "estimable": False,
            "approximate": True,
            "scene_count": scene_count,
            "total_planned_sec": total_planned_sec,
            "resolution": resolution,
            "message": (
                "Custo não pôde ser estimado automaticamente. Consulte a tabela oficial de preços do Google Cloud / Vertex AI."
            ),
            "pricing_url": "https://cloud.google.com/vertex-ai/generative-ai/pricing",
        }

    def generate_scene(self, req: GenerationRequest) -> GenerationResult:
        status = self.get_status()
        if not status.configured:
            raise ProviderError(
                "Configuração necessária para Google Cloud: informe GOOGLE_CLOUD_PROJECT e GOOGLE_APPLICATION_CREDENTIALS válidos.",
                code="not_configured",
                retryable=False,
            )
        raise ProviderError(
            "A integração principal implementada para Gemini Omni Flash usa a Gemini API (google-genai + Interactions API). "
            "Para execução real de gemini-omni-1.2-flash, selecione o provedor 'gemini_api' com GEMINI_API_KEY.",
            code="provider_not_primary",
            retryable=False,
        )
