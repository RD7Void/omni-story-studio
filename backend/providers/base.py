# backend/providers/base.py
from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional


class ProviderError(RuntimeError):
    """Erro estruturado do provedor com classificação para retentativas e mensagens claras."""

    def __init__(
        self,
        message: str,
        code: str = "provider_error",
        retryable: bool = False,
        http_status: Optional[int] = None,
    ):
        super().__init__(message)
        self.code = code
        self.retryable = retryable
        self.http_status = http_status


@dataclass
class ProviderCapabilities:
    provider_id: str
    display_name: str
    is_demo: bool
    official_api_type: str
    default_model_id: str
    supported_aspect_ratios: List[str]
    supported_resolutions: List[str]
    min_scene_duration_sec: int
    max_scene_duration_sec: int
    default_scene_duration_sec: int
    supports_extension: bool
    extension_min_sec: int
    extension_max_sec: int
    extension_context_window_sec: int
    max_sequence_cumulative_sec: int
    supports_previous_interaction_id: bool
    supports_reference_images: bool
    max_reference_images: int
    supports_reference_images_on_extension: bool
    supports_reference_videos: bool
    max_reference_videos_short: int
    max_reference_videos_long: int
    supports_reference_videos_on_extension: bool
    supports_first_frame_fallback: bool
    supports_generated_audio: bool
    supports_remote_cancel: bool
    max_upload_video_duration_sec: int
    regional_restrictions_note: str
    pricing_url: str
    docs_url: str
    limitations: List[str] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass
class ProviderStatus:
    provider_id: str
    display_name: str
    state: str  # "pronto" | "configuracao_necessaria" | "indisponivel" | "demonstracao_local"
    configured: bool
    is_demo: bool
    active_model_id: str
    summary: str
    setup_instructions: List[str]
    checks: Dict[str, Any]
    capabilities: ProviderCapabilities

    def to_dict(self) -> Dict[str, Any]:
        d = asdict(self)
        return d


@dataclass
class GenerationRequest:
    project_id: str
    scene_id: str
    scene_index: int
    scene_title: str
    prompt: str
    model_id: str
    aspect_ratio: str
    resolution: str
    duration_sec: int
    output_path: Path
    operation_mode: str  # "text_to_video" | "extend_interaction" | "extend_upload" | "reference_video" | "first_frame_fallback"
    previous_interaction_id: Optional[str] = None
    source_video_path: Optional[Path] = None
    reference_video_paths: List[Path] = field(default_factory=list)
    reference_image_paths: List[Path] = field(default_factory=list)
    first_frame_path: Optional[Path] = None
    strip_audio: bool = False
    timeout_seconds: int = 600
    on_dispatched: Optional[Callable[[Optional[str]], None]] = None


@dataclass
class GenerationResult:
    output_path: Path
    provider_id: str
    model_id: str
    operation_mode: str
    interaction_id: Optional[str] = None
    includes_prior_segment: bool = False
    continuity_notice: str = ""
    raw_metadata: Dict[str, Any] = field(default_factory=dict)


class VideoProviderAdapter(ABC):
    @abstractmethod
    def get_capabilities(self) -> ProviderCapabilities:
        raise NotImplementedError

    @abstractmethod
    def get_status(self) -> ProviderStatus:
        raise NotImplementedError

    @abstractmethod
    def estimate_cost(self, scene_count: int, total_planned_sec: int, resolution: str) -> Dict[str, Any]:
        raise NotImplementedError

    @abstractmethod
    def generate_scene(self, req: GenerationRequest) -> GenerationResult:
        raise NotImplementedError
