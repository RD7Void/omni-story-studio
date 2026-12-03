// frontend/src/types.ts
export type TabId =
  | "estudio"
  | "projetos"
  | "roteiro"
  | "cenas"
  | "producao"
  | "montagem"
  | "exportacao"
  | "configuracoes";

export interface ProviderCapabilities {
  provider_id: string;
  display_name: string;
  is_demo: boolean;
  official_api_type: string;
  default_model_id: string;
  supported_aspect_ratios: string[];
  supported_resolutions: string[];
  min_scene_duration_sec: number;
  max_scene_duration_sec: number;
  default_scene_duration_sec: number;
  supports_extension: boolean;
  extension_min_sec: number;
  extension_max_sec: number;
  extension_context_window_sec: number;
  max_sequence_cumulative_sec: number;
  supports_previous_interaction_id: boolean;
  supports_reference_images: boolean;
  max_reference_images: number;
  supports_reference_images_on_extension: boolean;
  supports_reference_videos: boolean;
  max_reference_videos_short: number;
  max_reference_videos_long: number;
  supports_reference_videos_on_extension: boolean;
  supports_first_frame_fallback: boolean;
  supports_generated_audio: boolean;
  supports_remote_cancel: boolean;
  max_upload_video_duration_sec: number;
  regional_restrictions_note: string;
  pricing_url: string;
  docs_url: string;
  limitations: string[];
}

export interface ProviderStatus {
  provider_id: string;
  display_name: string;
  state: "pronto" | "configuracao_necessaria" | "indisponivel" | "demonstracao_local";
  configured: boolean;
  is_demo: boolean;
  active_model_id: string;
  summary: string;
  setup_instructions: string[];
  checks: Record<string, unknown>;
  capabilities: ProviderCapabilities;
}

export interface SystemStatus {
  active_provider: string;
  active_provider_status: ProviderStatus;
  providers: ProviderStatus[];
  flow_connected?: boolean;
  media_tools: {
    ffmpeg_available: boolean;
    ffprobe_available: boolean;
    ffmpeg_path: string | null;
    ffprobe_path: string | null;
    ffmpeg_version: string | null;
  };
  settings: {
    provider: string;
    omni_model_id: string;
    planner_model_id: string;
    region: string;
    max_concurrency: number;
    request_timeout_seconds: number;
    max_retries: number;
    allow_demo_mode: boolean;
    data_dir: string;
    gemini_api_key_configured: boolean;
    gemini_api_key_masked: string | null;
    google_cloud_project: string | null;
    google_cloud_location: string;
  };
  optional_services: {
    tts: { available: boolean; provider: string | null; message: string };
    transcription: { available: boolean; provider: string | null; message: string };
  };
}

export interface AssetItem {
  id: string;
  project_id: string;
  kind: "reference_image" | "narration" | "soundtrack";
  filename: string;
  mime_type: string;
  size_bytes: number;
  url: string;
  created_at: string;
}

export interface SceneVersion {
  id: string;
  scene_id: string;
  version_number: number;
  provider: string;
  model_id: string;
  operation_mode: string;
  prompt_used: string;
  interaction_id: string | null;
  sequence_index: number;
  cumulative_duration_sec: number;
  includes_prior_segment: number;
  extracted_delta_start_sec: number;
  duration_sec: number;
  width: number;
  height: number;
  fps: number;
  has_audio: number;
  continuity_notice: string;
  preview_url: string;
  created_at: string;
}

export interface SceneItem {
  id: string;
  project_id: string;
  order_index: number;
  title: string;
  script_excerpt: string;
  visual_description: string;
  environment_characters: string;
  camera_framing: string;
  lighting_style: string;
  dialogue_audio: string;
  continuity_state: string;
  prompt: string;
  planned_duration_sec: number;
  continuation_mode: "new_scene" | "continue" | "reference_video" | "last_frame";
  depends_on_scene_id: string | null;
  status: "pendente" | "processando" | "concluido" | "falhou" | "cancelado";
  stale: boolean;
  stale_reason: string;
  active_version_id: string | null;
  active_version: SceneVersion | null;
  versions: SceneVersion[];
  audio_muted: boolean;
  audio_volume: number;
  trim_start_sec: number;
  trim_end_sec: number | null;
  error_message: string;
  updated_at: string;
}

export interface OverlayItem {
  id: string;
  project_id: string;
  kind: "title" | "subtitle" | "text";
  text: string;
  start_sec: number;
  duration_sec: number;
  position: "top" | "center" | "bottom" | "top_left" | "bottom_left";
  font_family: string;
  font_size: number;
  color: string;
  bg_color: string;
  animation: "none" | "fade" | "slide_up" | "slide_left";
}

export interface JobItem {
  id: string;
  project_id: string;
  scene_id: string | null;
  job_type: "generate_scene" | "export_mp4";
  status: "pendente" | "processando" | "concluido" | "falhou" | "cancelado";
  stage: string;
  progress_pct: number | null;
  attempts: number;
  max_attempts: number;
  provider_dispatched: number;
  cancel_requested: number;
  error_message: string;
  created_at: string;
  updated_at: string;
}

export interface EventItem {
  id: number;
  project_id: string;
  scene_id: string | null;
  job_id: string | null;
  level: "info" | "warning" | "error" | "success";
  message: string;
  created_at: string;
}

export interface ExportItem {
  id: string;
  project_id: string;
  job_id: string | null;
  filename: string;
  output_path: string;
  quality: "rascunho" | "padrao" | "alta";
  status: "pendente" | "processando" | "concluido" | "falhou" | "cancelado";
  progress_pct: number;
  duration_sec: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  has_audio: number | null;
  size_bytes: number | null;
  error_message: string;
  download_url: string;
  created_at: string;
  updated_at: string;
}

export interface ProjectSummary {
  archived?: boolean;
  id: string;
  title: string;
  status: string;
  provider: string;
  model_id: string;
  aspect_ratio: string;
  resolution: string;
  scene_count?: number;
  completed_scene_count?: number;
  updated_at: string;
  created_at: string;
}

export interface ProjectDetail extends ProjectSummary {
  language: string;
  script_text: string;
  visual_style: "cinematografico" | "realista" | "animacao" | "documentario" | "personalizado";
  custom_style: string;
  default_scene_duration: number;
  target_duration_seconds: number | null;
  world_bible: string;
  audio_mode: "generated" | "muted" | "user_narration" | "user_soundtrack" | "mixed";
  narration_asset_id: string | null;
  narration_volume: number;
  soundtrack_asset_id: string | null;
  soundtrack_volume: number;
  soundtrack_in_sec: number;
  soundtrack_out_sec: number | null;
  soundtrack_fade_in_sec: number;
  soundtrack_fade_out_sec: number;
  transition_type: "cut" | "fade";
  transition_duration_sec: number;
  queue_paused: boolean;
  scenes: SceneItem[];
  assets: AssetItem[];
  overlays: OverlayItem[];
  jobs: JobItem[];
  events: EventItem[];
  exports: ExportItem[];
  planner_note?: string;
}

export interface PreflightInfo {
  provider_status: ProviderStatus;
  total_scenes: number;
  pending_scenes: number;
  planned_duration_sec: number;
  cost_estimate: {
    estimable: boolean;
    approximate: boolean;
    scene_count: number;
    total_planned_sec: number;
    resolution: string;
    estimated_usd?: number;
    message: string;
    pricing_url: string;
  };
  continuity_disclaimer: string;
}
