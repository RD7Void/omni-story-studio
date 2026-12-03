# backend/config.py
from __future__ import annotations

import os
import re
import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env", override=False)


def _env_bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None:
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on", "sim")


def _env_int(name: str, default: int, minimum: int = 1, maximum: int = 10000) -> int:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    try:
        val = int(raw.strip())
        return max(minimum, min(maximum, val))
    except ValueError:
        return default


def resolve_binary(env_var: str, binary_name: str) -> Optional[str]:
    explicit = os.environ.get(env_var, "").strip()
    if explicit and Path(explicit).is_file():
        return str(Path(explicit).resolve())
    found = shutil.which(binary_name)
    if found:
        return found
    return None


@dataclass
class Settings:
    provider: str = field(default_factory=lambda: os.environ.get("OMNI_PROVIDER", "gemini_api").strip() or "gemini_api")
    gemini_api_key: str = field(default_factory=lambda: os.environ.get("GEMINI_API_KEY", "").strip())
    omni_model_id: str = field(default_factory=lambda: os.environ.get("OMNI_MODEL_ID", "gemini-omni-1.2-flash").strip() or "gemini-omni-1.2-flash")
    planner_model_id: str = field(default_factory=lambda: os.environ.get("OMNI_PLANNER_MODEL_ID", "gemini-2.5-flash").strip() or "gemini-2.5-flash")
    region: str = field(default_factory=lambda: os.environ.get("OMNI_REGION", "BR").strip().upper() or "BR")

    google_cloud_project: str = field(default_factory=lambda: os.environ.get("GOOGLE_CLOUD_PROJECT", "").strip())
    google_cloud_location: str = field(default_factory=lambda: os.environ.get("GOOGLE_CLOUD_LOCATION", "us-central1").strip())
    google_application_credentials: str = field(default_factory=lambda: os.environ.get("GOOGLE_APPLICATION_CREDENTIALS", "").strip())

    tts_provider: str = field(default_factory=lambda: os.environ.get("OMNI_TTS_PROVIDER", "").strip())
    transcription_provider: str = field(default_factory=lambda: os.environ.get("OMNI_TRANSCRIPTION_PROVIDER", "").strip())

    data_dir: Path = field(default_factory=lambda: Path(os.environ.get("OMNI_DATA_DIR", str(BASE_DIR / "data"))).resolve())
    max_concurrency: int = field(default_factory=lambda: _env_int("OMNI_MAX_CONCURRENCY", 2, 1, 8))
    request_timeout_seconds: int = field(default_factory=lambda: _env_int("OMNI_REQUEST_TIMEOUT_SECONDS", 600, 30, 3600))
    max_retries: int = field(default_factory=lambda: _env_int("OMNI_MAX_RETRIES", 3, 0, 10))
    embedded_worker: bool = field(default_factory=lambda: _env_bool("OMNI_EMBEDDED_WORKER", True))
    allow_demo_mode: bool = field(default_factory=lambda: _env_bool("OMNI_ALLOW_DEMO_MODE", True))
    host: str = field(default_factory=lambda: os.environ.get("OMNI_HOST", "127.0.0.1").strip())
    port: int = field(default_factory=lambda: _env_int("OMNI_PORT", 8000, 1, 65535))

    ffmpeg_path: Optional[str] = field(default_factory=lambda: resolve_binary("FFMPEG_PATH", "ffmpeg"))
    ffprobe_path: Optional[str] = field(default_factory=lambda: resolve_binary("FFPROBE_PATH", "ffprobe"))

    @property
    def db_path(self) -> Path:
        return self.data_dir / "omni_story_studio.db"

    @property
    def projects_dir(self) -> Path:
        return self.data_dir / "projects"

    def ensure_dirs(self) -> None:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.projects_dir.mkdir(parents=True, exist_ok=True)

    def masked_api_key(self) -> Optional[str]:
        if not self.gemini_api_key:
            return None
        if len(self.gemini_api_key) <= 8:
            return "****"
        return f"{self.gemini_api_key[:4]}...{self.gemini_api_key[-4:]}"


def sanitize_secret_text(text: str, active_key: Optional[str] = None) -> str:
    """Remove chaves de API, tokens OAuth, assinaturas em URL e corpos brutos de mensagens de erro/log."""
    if not text:
        return ""
    s = str(text)
    key = active_key or os.environ.get("GEMINI_API_KEY", "")
    if key and len(key) >= 8:
        s = s.replace(key, "[CHAVE_OCULTADA]")
    s = re.sub(r"AIza[0-9A-Za-z_\-]{20,}", "[CHAVE_OCULTADA]", s)
    s = re.sub(r"AQ\.[0-9A-Za-z_\-]{16,}", "[CHAVE_OCULTADA]", s)
    s = re.sub(r"ya29\.[0-9A-Za-z_\-]+", "[TOKEN_OCULTADO]", s)
    s = re.sub(r"Bearer\s+[A-Za-z0-9_\-\.]+", "Bearer [TOKEN_OCULTADO]", s, flags=re.IGNORECASE)
    s = re.sub(r"([?&](?:key|api_key|apiKey|access_token|auth|signature)=)[^&\s\"'<>()]+", r"\1[OCULTADO]", s)
    s = re.sub(r"\bbody\s*=.*\Z", "body=[CORPO_OCULTADO]", s, flags=re.IGNORECASE | re.DOTALL)
    s = re.sub(r"\s+", " ", s).strip()
    if len(s) > 600:
        s = s[:597] + "..."
    return s


settings = Settings()
settings.ensure_dirs()
