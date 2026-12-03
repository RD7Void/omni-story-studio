# backend/models.py
from __future__ import annotations

from typing import List, Literal, Optional
from pydantic import BaseModel, Field


VisualStyle = Literal["cinematografico", "realista", "animacao", "documentario", "personalizado"]
AspectRatio = Literal["16:9", "9:16"]
Resolution = Literal["360p", "720p", "1080p", "4k"]
AudioMode = Literal["generated", "muted", "user_narration", "user_soundtrack", "mixed"]
ContinuationMode = Literal["new_scene", "continue", "reference_video", "last_frame"]
TransitionType = Literal["cut", "fade"]
OverlayKind = Literal["title", "subtitle", "text"]
OverlayPosition = Literal["top", "center", "bottom", "top_left", "bottom_left"]
OverlayAnimation = Literal["none", "fade", "slide_up", "slide_left"]
ExportQuality = Literal["rascunho", "padrao", "alta"]


class ProjectCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    language: str = Field(default="pt-BR", max_length=20)
    script_text: str = Field(default="")
    visual_style: VisualStyle = Field(default="cinematografico")
    custom_style: str = Field(default="")
    aspect_ratio: AspectRatio = Field(default="16:9")
    resolution: Resolution = Field(default="720p")
    default_scene_duration: int = Field(default=10, ge=3, le=15)
    target_duration_seconds: Optional[int] = Field(default=None, ge=3, le=3600)
    world_bible: str = Field(default="")
    provider: Optional[str] = Field(default=None)
    model_id: Optional[str] = Field(default=None)


class ProjectUpdate(BaseModel):
    title: Optional[str] = Field(default=None, min_length=1, max_length=200)
    language: Optional[str] = Field(default=None, max_length=20)
    script_text: Optional[str] = None
    visual_style: Optional[VisualStyle] = None
    custom_style: Optional[str] = None
    aspect_ratio: Optional[AspectRatio] = None
    resolution: Optional[Resolution] = None
    default_scene_duration: Optional[int] = Field(default=None, ge=3, le=15)
    target_duration_seconds: Optional[int] = Field(default=None, ge=3, le=3600)
    world_bible: Optional[str] = None
    provider: Optional[str] = None
    model_id: Optional[str] = None
    audio_mode: Optional[AudioMode] = None
    narration_asset_id: Optional[str] = None
    narration_volume: Optional[float] = Field(default=None, ge=0.0, le=3.0)
    soundtrack_asset_id: Optional[str] = None
    soundtrack_volume: Optional[float] = Field(default=None, ge=0.0, le=3.0)
    soundtrack_in_sec: Optional[float] = Field(default=None, ge=0.0)
    soundtrack_out_sec: Optional[float] = Field(default=None, ge=0.0)
    soundtrack_fade_in_sec: Optional[float] = Field(default=None, ge=0.0, le=30.0)
    soundtrack_fade_out_sec: Optional[float] = Field(default=None, ge=0.0, le=30.0)
    transition_type: Optional[TransitionType] = None
    transition_duration_sec: Optional[float] = Field(default=None, ge=0.1, le=3.0)


class SceneCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    script_excerpt: str = ""
    visual_description: str = ""
    environment_characters: str = ""
    camera_framing: str = ""
    lighting_style: str = ""
    dialogue_audio: str = ""
    continuity_state: str = ""
    prompt: str = Field(..., min_length=1)
    planned_duration_sec: int = Field(default=10, ge=3, le=15)
    continuation_mode: ContinuationMode = Field(default="continue")
    order_index: Optional[int] = None


class SceneUpdate(BaseModel):
    title: Optional[str] = Field(default=None, min_length=1, max_length=200)
    script_excerpt: Optional[str] = None
    visual_description: Optional[str] = None
    environment_characters: Optional[str] = None
    camera_framing: Optional[str] = None
    lighting_style: Optional[str] = None
    dialogue_audio: Optional[str] = None
    continuity_state: Optional[str] = None
    prompt: Optional[str] = None
    planned_duration_sec: Optional[int] = Field(default=None, ge=3, le=15)
    continuation_mode: Optional[ContinuationMode] = None
    audio_muted: Optional[bool] = None
    audio_volume: Optional[float] = Field(default=None, ge=0.0, le=3.0)
    trim_start_sec: Optional[float] = Field(default=None, ge=0.0)
    trim_end_sec: Optional[float] = Field(default=None, ge=0.0)
    active_version_id: Optional[str] = None


class SceneReorderRequest(BaseModel):
    scene_ids: List[str]


class PlanRequest(BaseModel):
    use_ai_if_available: bool = True
    replace_existing: bool = True


class ProductionStartRequest(BaseModel):
    start_scene_id: Optional[str] = None
    only_scene_ids: Optional[List[str]] = None
    regenerate_completed: bool = False


class OverlayCreate(BaseModel):
    kind: OverlayKind = "subtitle"
    text: str = Field(..., min_length=1, max_length=500)
    start_sec: float = Field(default=0.0, ge=0.0)
    duration_sec: float = Field(default=4.0, gt=0.1, le=600.0)
    position: OverlayPosition = "bottom"
    font_family: str = "Sans"
    font_size: int = Field(default=36, ge=12, le=120)
    color: str = "#FFFFFF"
    bg_color: str = "rgba(11,11,16,0.65)"
    animation: OverlayAnimation = "fade"


class OverlayUpdate(BaseModel):
    kind: Optional[OverlayKind] = None
    text: Optional[str] = Field(default=None, min_length=1, max_length=500)
    start_sec: Optional[float] = Field(default=None, ge=0.0)
    duration_sec: Optional[float] = Field(default=None, gt=0.1, le=600.0)
    position: Optional[OverlayPosition] = None
    font_family: Optional[str] = None
    font_size: Optional[int] = Field(default=None, ge=12, le=120)
    color: Optional[str] = None
    bg_color: Optional[str] = None
    animation: Optional[OverlayAnimation] = None


class ExportCreateRequest(BaseModel):
    filename: str = Field(default="video_final.mp4", min_length=1, max_length=160)
    destination_subdir: str = Field(default="exports", max_length=100)
    quality: ExportQuality = Field(default="alta")
    overwrite: bool = Field(default=False)


class SettingsUpdateRequest(BaseModel):
    provider: Optional[str] = None
    omni_model_id: Optional[str] = None
    planner_model_id: Optional[str] = None
    region: Optional[str] = None
    max_concurrency: Optional[int] = Field(default=None, ge=1, le=8)
    request_timeout_seconds: Optional[int] = Field(default=None, ge=30, le=3600)
    gemini_api_key: Optional[str] = None
    google_cloud_project: Optional[str] = None
    google_cloud_location: Optional[str] = None
