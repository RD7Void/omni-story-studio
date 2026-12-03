# backend/providers/__init__.py
from backend.providers.base import (
    GenerationRequest,
    GenerationResult,
    ProviderCapabilities,
    ProviderError,
    ProviderStatus,
    VideoProviderAdapter,
)
from backend.providers.demo_local import DemoLocalProvider
from backend.providers.gemini_api import GeminiAPIProvider
from backend.providers.google_cloud import GoogleCloudProvider


def get_provider_adapter(provider_id: str) -> VideoProviderAdapter:
    pid = (provider_id or "gemini_api").strip().lower()
    if pid == "gemini_api":
        return GeminiAPIProvider()
    if pid == "google_cloud":
        return GoogleCloudProvider()
    if pid == "demo_local":
        return DemoLocalProvider()
    raise ValueError(f"Provedor desconhecido: '{provider_id}'. Use 'gemini_api', 'google_cloud' ou 'demo_local'.")


def list_all_provider_statuses() -> list[dict]:
    adapters = [GeminiAPIProvider(), GoogleCloudProvider(), DemoLocalProvider()]
    return [a.get_status().to_dict() for a in adapters]
