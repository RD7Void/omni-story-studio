# backend/providers/gemini_api.py
from __future__ import annotations

import mimetypes
import os
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

from backend.config import sanitize_secret_text, settings
from backend.providers.base import (
    GenerationRequest,
    GenerationResult,
    ProviderCapabilities,
    ProviderError,
    ProviderStatus,
    VideoProviderAdapter,
)

EEA_RESTRICTED_REGIONS = {
    "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU",
    "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES",
    "SE", "IS", "LI", "NO", "CH", "UK", "GB", "EU", "EEA",
}


class GeminiAPIProvider(VideoProviderAdapter):
    """
    Integração principal oficial via Gemini API usando o SDK oficial `google-genai`
    (Interactions API + Files API) para o modelo `gemini-omni-1.2-flash`.
    Externa ao Google Flow (não utiliza automação de interface nem endpoints não documentados).
    """

    def get_capabilities(self) -> ProviderCapabilities:
        return ProviderCapabilities(
            provider_id="gemini_api",
            display_name="Gemini API (SDK google-genai • Interactions API)",
            is_demo=False,
            official_api_type="Gemini API — Interactions API + Files API (google-genai)",
            default_model_id=settings.omni_model_id,
            supported_aspect_ratios=["16:9", "9:16"],
            supported_resolutions=["360p", "720p", "1080p", "4k"],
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
            supports_remote_cancel=False,
            max_upload_video_duration_sec=15,
            regional_restrictions_note=(
                "O envio de vídeos para edição, extensão ou vídeo de referência NÃO está disponível "
                "no EEE (União Europeia/Islândia/Liechtenstein/Noruega), Suíça, Reino Unido e alguns estados dos EUA."
            ),
            pricing_url="https://ai.google.dev/gemini-api/docs/pricing",
            docs_url="https://aistudio.google.com/docs/omni.md",
            limitations=[
                "Aplicação externa ao Google Flow: não acessa projetos existentes no Google Flow.",
                "Extensões de vídeo suportam de 3s a 10s por turno, até o limite acumulado de 30s por sequência.",
                "A continuidade entre cenas é probabilística e não garante personagens ou cenários 100% idênticos.",
                "Vídeos de referência (R2V) são suportados apenas em novas gerações (até 3 para 3s–10s; máximo 1 para 11s–15s), nunca durante extensões.",
                "Imagens de referência (até 6) são suportadas em novas gerações e extensões guiadas por prompt (sem fixar task='extend').",
                "Solicitações já enviadas à Interactions API não suportam cancelamento remoto garantido.",
                "Resolução 4K exige tempo de processamento maior; recomenda-se timeout de 900s–1200s.",
            ],
        )

    def _sdk_info(self) -> Dict[str, Any]:
        try:
            import google.genai as genai_mod

            version = getattr(genai_mod, "__version__", "desconhecida")
            has_interactions = hasattr(genai_mod.Client, "__init__")
            return {"installed": True, "version": version, "has_interactions": has_interactions}
        except Exception as exc:
            return {"installed": False, "version": None, "error": sanitize_secret_text(str(exc))}

    def get_status(self) -> ProviderStatus:
        caps = self.get_capabilities()
        sdk = self._sdk_info()
        has_key = bool(settings.gemini_api_key)
        region_restricted = settings.region in EEA_RESTRICTED_REGIONS

        checks = {
            "credentials_present": has_key,
            "api_key_masked": settings.masked_api_key(),
            "sdk_installed": sdk["installed"],
            "sdk_version": sdk.get("version"),
            "model_id": settings.omni_model_id,
            "region": settings.region,
            "video_upload_region_warning": region_restricted,
            "billing_and_quota_note": (
                "Verifique faturamento ativo, permissões do projeto e cotas de geração de vídeo "
                "no Google AI Studio antes de executar produções longas."
            ),
        }

        setup_instructions = [
            "1. Crie ou acesse sua chave da Gemini API no Google AI Studio (https://aistudio.google.com/apikey).",
            "2. Habilite faturamento e confirme que o modelo configurado (padrão: gemini-omni-1.2-flash) está liberado para sua conta e região.",
            "3. Configure GEMINI_API_KEY no arquivo .env no servidor (ou na aba Configurações) e reinicie se necessário.",
            "4. Instale o SDK oficial atualizado: pip install -U google-genai.",
        ]

        if not sdk["installed"]:
            return ProviderStatus(
                provider_id="gemini_api",
                display_name=caps.display_name,
                state="configuracao_necessaria",
                configured=False,
                is_demo=False,
                active_model_id=settings.omni_model_id,
                summary="Configuração necessária: SDK oficial google-genai não encontrado no ambiente Python.",
                setup_instructions=setup_instructions,
                checks=checks,
                capabilities=caps,
            )

        if not has_key:
            return ProviderStatus(
                provider_id="gemini_api",
                display_name=caps.display_name,
                state="configuracao_necessaria",
                configured=False,
                is_demo=False,
                active_model_id=settings.omni_model_id,
                summary=(
                    "Configuração necessária: GEMINI_API_KEY não configurada no servidor. "
                    "A geração real está bloqueada até que uma credencial oficial seja fornecida."
                ),
                setup_instructions=setup_instructions,
                checks=checks,
                capabilities=caps,
            )

        summary = f"Configurado para Gemini API com modelo '{settings.omni_model_id}'."
        if region_restricted:
            summary += " Atenção: região informada possui restrição para envio de vídeos de referência/extensão."

        return ProviderStatus(
            provider_id="gemini_api",
            display_name=caps.display_name,
            state="pronto",
            configured=True,
            is_demo=False,
            active_model_id=settings.omni_model_id,
            summary=summary,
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
                "Custo não pôde ser estimado automaticamente porque as tarifas de vídeo do Gemini Omni Flash "
                "variam por resolução, duração, conta e vigência. Consulte a página oficial de preços da Gemini API."
            ),
            "pricing_url": "https://ai.google.dev/gemini-api/docs/pricing",
        }

    def _upload_and_wait(self, client: Any, file_path: Path, fallback_mime: str) -> tuple[str, str]:
        if not file_path.is_file():
            raise ProviderError(f"Arquivo de entrada não encontrado: {file_path.name}", code="missing_file", retryable=False)

        mime_type = mimetypes.guess_type(str(file_path))[0] or fallback_mime
        uploaded = client.files.upload(file=str(file_path))
        file_name = getattr(uploaded, "name", None)
        state = str(getattr(uploaded, "state", "") or "").upper()

        deadline = time.time() + 180
        while state in ("PROCESSING", "STATE_UNSPECIFIED", "FILE_STATE_PROCESSING") and time.time() < deadline:
            time.sleep(2.5)
            uploaded = client.files.get(name=file_name)
            state = str(getattr(uploaded, "state", "") or "").upper()

        if "FAILED" in state:
            raise ProviderError(
                f"Falha no processamento do arquivo enviado à Files API ({file_path.name}).",
                code="upload_failed",
                retryable=True,
            )

        uri = getattr(uploaded, "uri", None)
        if not uri:
            raise ProviderError("Files API não retornou URI válida para o arquivo enviado.", code="upload_failed", retryable=True)
        returned_mime = getattr(uploaded, "mime_type", None) or mime_type
        return str(uri), str(returned_mime)

    def _classify_exception(self, exc: Exception) -> ProviderError:
        if isinstance(exc, ProviderError):
            return exc
        raw = sanitize_secret_text(str(exc), settings.gemini_api_key)
        lower = raw.lower()
        code = getattr(exc, "code", None)

        if code in (401, 403) or "api_key" in lower or "unauthenticated" in lower or "permission_denied" in lower:
            return ProviderError(
                f"Falha de autenticação ou permissão na Gemini API: {raw}",
                code="auth_error",
                retryable=False,
                http_status=code if isinstance(code, int) else 401,
            )
        if code == 429 or "quota" in lower or "resource_exhausted" in lower or "rate limit" in lower:
            return ProviderError(
                f"Limite de cota ou taxa excedido na Gemini API: {raw}",
                code="quota_exceeded",
                retryable=True,
                http_status=429,
            )
        if "region" in lower or "location is not supported" in lower or "eea" in lower or "country" in lower:
            return ProviderError(
                f"Operação bloqueada por restrição regional da API: {raw}",
                code="region_blocked",
                retryable=False,
                http_status=code if isinstance(code, int) else 400,
            )
        if "safety" in lower or "policy" in lower or "prohibited" in lower or "blocked" in lower:
            return ProviderError(
                f"Solicitação bloqueada pela política de conteúdo do provedor: {raw}",
                code="content_policy",
                retryable=False,
                http_status=code if isinstance(code, int) else 400,
            )
        if "timeout" in lower or "timed out" in lower or "deadline" in lower:
            return ProviderError(
                f"Tempo limite excedido ao aguardar resposta da Gemini API: {raw}",
                code="timeout",
                retryable=True,
                http_status=504,
            )
        if code in (500, 502, 503, 504) or "unavailable" in lower or "internal" in lower:
            return ProviderError(
                f"Serviço da Gemini API temporariamente indisponível: {raw}",
                code="service_unavailable",
                retryable=True,
                http_status=code if isinstance(code, int) else 503,
            )
        return ProviderError(f"Erro na Gemini API: {raw}", code="api_error", retryable=False)

    def generate_scene(self, req: GenerationRequest) -> GenerationResult:
        if not settings.gemini_api_key:
            raise ProviderError(
                "Configuração necessária: defina GEMINI_API_KEY no servidor antes de gerar cenas reais.",
                code="not_configured",
                retryable=False,
            )

        try:
            from google import genai
            from google.genai import types
        except ImportError as exc:
            raise ProviderError(
                "SDK oficial google-genai não instalado. Execute: pip install -U google-genai.",
                code="sdk_missing",
                retryable=False,
            ) from exc

        caps = self.get_capabilities()

        # Validar duração e parâmetros de acordo com as regras oficiais da Gemini API
        duration_sec = int(req.duration_sec)
        if req.operation_mode in ("extend_interaction", "extend_upload"):
            duration_sec = max(caps.extension_min_sec, min(caps.extension_max_sec, duration_sec))
        else:
            duration_sec = max(caps.min_scene_duration_sec, min(caps.max_scene_duration_sec, duration_sec))

        if len(req.reference_image_paths) > caps.max_reference_images:
            raise ProviderError(
                f"A Gemini API aceita no máximo {caps.max_reference_images} imagens de referência.",
                code="invalid_params",
                retryable=False,
            )

        if req.reference_video_paths and req.operation_mode in ("extend_interaction", "extend_upload"):
            raise ProviderError(
                "Vídeos de referência (R2V) não podem ser combinados com extensão de vídeo na Gemini API.",
                code="invalid_params",
                retryable=False,
            )

        timeout_ms = max(60, int(req.timeout_seconds)) * 1000
        client = genai.Client(
            api_key=settings.gemini_api_key,
            http_options=types.HttpOptions(timeout=timeout_ms),
        )

        input_parts: List[Dict[str, Any]] = []
        prompt_text = req.prompt.strip()
        continuity_notice = (
            "Continuidade probabilística: o modelo preserva contexto visual, mas não garante "
            "personagens ou cenários 100% idênticos."
        )

        try:
            # 1. Primeiro quadro (fallback quando nova sequência não usa vídeo de referência)
            if req.operation_mode == "first_frame_fallback" and req.first_frame_path:
                f_uri, f_mime = self._upload_and_wait(client, req.first_frame_path, "image/png")
                input_parts.append({"type": "image", "uri": f_uri, "mime_type": f_mime})
                if "starting frame" not in prompt_text.lower() and "quadro inicial" not in prompt_text.lower():
                    prompt_text = (
                        f"Use the first image as the starting frame. {prompt_text}"
                    )
                continuity_notice = (
                    "Nova sequência iniciada a partir do último quadro da cena anterior + imagens de referência. "
                    "Pode haver leve mudança visual na transição."
                )

            # 2. Imagens de referência (até 6 — suportadas em geração nova e extensão guiada por prompt)
            for img_path in req.reference_image_paths[: caps.max_reference_images]:
                img_uri, img_mime = self._upload_and_wait(client, img_path, "image/png")
                input_parts.append({"type": "image", "uri": img_uri, "mime_type": img_mime})

            # 3. Vídeo fonte para extensão via upload (quando não há previous_interaction_id)
            if req.operation_mode == "extend_upload" and req.source_video_path:
                v_uri, v_mime = self._upload_and_wait(client, req.source_video_path, "video/mp4")
                input_parts.append({"type": "video", "uri": v_uri, "mime_type": v_mime})
                if not any(tok in prompt_text.lower() for tok in ("extend", "continue", "continua", "estenda")):
                    prompt_text = f"Extend this video seamlessly. {prompt_text}"

            # 4. Vídeos de referência (R2V — somente em nova sequência/geração nova)
            if req.operation_mode == "reference_video" and req.reference_video_paths:
                max_rv = caps.max_reference_videos_long if duration_sec > 10 else caps.max_reference_videos_short
                for rv_path in req.reference_video_paths[:max_rv]:
                    rv_uri, rv_mime = self._upload_and_wait(client, rv_path, "video/mp4")
                    input_parts.append({"type": "video", "uri": rv_uri, "mime_type": rv_mime})
                continuity_notice = (
                    "Nova sequência gerada usando vídeo de referência (R2V) da cena anterior. "
                    "Diferente da extensão direta, pode apresentar corte visual e exigir revisão."
                )

            # 5. Extensão via previous_interaction_id
            if req.operation_mode == "extend_interaction":
                if not any(tok in prompt_text.lower() for tok in ("extend", "continue", "continua", "estenda")):
                    prompt_text = f"Extend this video seamlessly. {prompt_text}"

            input_parts.append({"type": "text", "text": prompt_text})

            response_format: Dict[str, Any] = {
                "type": "video",
                "delivery": "uri",
                "aspect_ratio": req.aspect_ratio,
                "duration": f"{duration_sec}s",
                "resolution": req.resolution,
            }

            create_kwargs: Dict[str, Any] = {
                "model": req.model_id or settings.omni_model_id,
                "input": input_parts,
                "response_format": response_format,
            }
            if req.operation_mode == "extend_interaction" and req.previous_interaction_id:
                create_kwargs["previous_interaction_id"] = req.previous_interaction_id

            if not hasattr(client, "interactions"):
                raise ProviderError(
                    "Sua versão instalada do SDK google-genai não expõe `client.interactions`. "
                    "Atualize com: pip install -U google-genai.",
                    code="sdk_outdated",
                    retryable=False,
                )

            if req.on_dispatched:
                req.on_dispatched(None)

            interaction = client.interactions.create(**create_kwargs)
            interaction_id = getattr(interaction, "id", None)
            output_video = getattr(interaction, "output_video", None)
            video_uri = getattr(output_video, "uri", None) if output_video else None

            if not video_uri:
                msg = "A Gemini API concluiu a interação sem retornar conteúdo de vídeo."
                if req.operation_mode in ("extend_upload", "reference_video"):
                    msg += f" {caps.regional_restrictions_note}"
                raise ProviderError(msg, code="empty_video_output", retryable=False)

            video_bytes = client.files.download(file=video_uri)
            req.output_path.parent.mkdir(parents=True, exist_ok=True)
            req.output_path.write_bytes(video_bytes)

            return GenerationResult(
                output_path=req.output_path,
                provider_id="gemini_api",
                model_id=req.model_id or settings.omni_model_id,
                operation_mode=req.operation_mode,
                interaction_id=str(interaction_id) if interaction_id else None,
                includes_prior_segment=(req.operation_mode in ("extend_interaction", "extend_upload")),
                continuity_notice=continuity_notice,
                raw_metadata={"interaction_id": interaction_id},
            )
        except Exception as exc:
            raise self._classify_exception(exc) from exc
