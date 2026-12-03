# backend/media.py
from __future__ import annotations

import json
import math
import os
import re
import shutil
import subprocess
import tempfile
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from backend.config import sanitize_secret_text, settings


RESOLUTION_DIMENSIONS: Dict[str, Dict[str, Tuple[int, int]]] = {
    "16:9": {
        "360p": (640, 360),
        "720p": (1280, 720),
        "1080p": (1920, 1080),
        "4k": (3840, 2160),
    },
    "9:16": {
        "360p": (360, 640),
        "720p": (720, 1280),
        "1080p": (1080, 1920),
        "4k": (2160, 3840),
    },
}

QUALITY_PRESETS: Dict[str, Dict[str, Any]] = {
    "rascunho": {"crf": "28", "preset": "veryfast", "audio_bitrate": "128k"},
    "padrao": {"crf": "23", "preset": "medium", "audio_bitrate": "192k"},
    "alta": {"crf": "18", "preset": "slow", "audio_bitrate": "256k"},
}


@dataclass
class MediaInfo:
    path: str
    exists: bool
    playable: bool
    duration_sec: float = 0.0
    width: int = 0
    height: int = 0
    fps: float = 24.0
    has_audio: bool = False
    video_codec: str = ""
    audio_codec: str = ""
    pix_fmt: str = ""
    size_bytes: int = 0
    error: str = ""
    raw: Dict[str, Any] = None  # type: ignore

    def to_dict(self) -> Dict[str, Any]:
        return {
            "path": self.path,
            "exists": self.exists,
            "playable": self.playable,
            "duration_sec": round(self.duration_sec, 3),
            "width": self.width,
            "height": self.height,
            "fps": round(self.fps, 3),
            "has_audio": self.has_audio,
            "video_codec": self.video_codec,
            "audio_codec": self.audio_codec,
            "pix_fmt": self.pix_fmt,
            "size_bytes": self.size_bytes,
            "error": self.error,
        }


def get_ffmpeg_bin() -> str:
    path = settings.ffmpeg_path or shutil.which("ffmpeg")
    if not path:
        raise RuntimeError(
            "FFmpeg não encontrado. Instale o FFmpeg e adicione ao PATH ou configure FFMPEG_PATH no .env."
        )
    return path


def get_ffprobe_bin() -> str:
    path = settings.ffprobe_path or shutil.which("ffprobe")
    if not path:
        raise RuntimeError(
            "FFprobe não encontrado. Instale o FFprobe junto com o FFmpeg ou configure FFPROBE_PATH no .env."
        )
    return path


def check_media_tools() -> Dict[str, Any]:
    ffmpeg_bin = settings.ffmpeg_path or shutil.which("ffmpeg")
    ffprobe_bin = settings.ffprobe_path or shutil.which("ffprobe")
    ffmpeg_version = None
    if ffmpeg_bin:
        try:
            proc = subprocess.run(
                [ffmpeg_bin, "-version"],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                timeout=5,
            )
            if proc.returncode == 0 and proc.stdout:
                ffmpeg_version = proc.stdout.splitlines()[0].strip()
        except Exception:
            ffmpeg_version = None
    return {
        "ffmpeg_available": bool(ffmpeg_bin),
        "ffprobe_available": bool(ffprobe_bin),
        "ffmpeg_path": ffmpeg_bin,
        "ffprobe_path": ffprobe_bin,
        "ffmpeg_version": ffmpeg_version,
    }


def _parse_fps(rate_str: str) -> float:
    if not rate_str or rate_str in ("0/0", "N/A"):
        return 24.0
    if "/" in rate_str:
        num, den = rate_str.split("/", 1)
        try:
            d = float(den)
            return float(num) / d if d != 0 else 24.0
        except ValueError:
            return 24.0
    try:
        return float(rate_str)
    except ValueError:
        return 24.0


def probe_media(file_path: str | Path) -> MediaInfo:
    p = Path(file_path)
    if not p.is_file():
        return MediaInfo(path=str(p), exists=False, playable=False, error="Arquivo não encontrado.", raw={})

    try:
        ffprobe_bin = get_ffprobe_bin()
    except RuntimeError as exc:
        return MediaInfo(
            path=str(p),
            exists=True,
            playable=False,
            size_bytes=p.stat().st_size,
            error=str(exc),
            raw={},
        )

    cmd = [
        ffprobe_bin,
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        str(p),
    ]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if proc.returncode != 0:
        return MediaInfo(
            path=str(p),
            exists=True,
            playable=False,
            size_bytes=p.stat().st_size,
            error=f"Arquivo inválido ou ilegível pelo FFprobe: {sanitize_secret_text(proc.stderr)}",
            raw={},
        )

    try:
        data = json.loads(proc.stdout or "{}")
    except json.JSONDecodeError:
        return MediaInfo(
            path=str(p),
            exists=True,
            playable=False,
            size_bytes=p.stat().st_size,
            error="Falha ao interpretar saída JSON do FFprobe.",
            raw={},
        )

    streams = data.get("streams", [])
    fmt = data.get("format", {})
    v_stream = next((s for s in streams if s.get("codec_type") == "video"), None)
    a_stream = next((s for s in streams if s.get("codec_type") == "audio"), None)

    duration = 0.0
    raw_dur = fmt.get("duration") or (v_stream.get("duration") if v_stream else None) or (a_stream.get("duration") if a_stream else None)
    if raw_dur not in (None, "N/A"):
        try:
            duration = float(raw_dur)
        except ValueError:
            duration = 0.0

    playable = bool(v_stream or a_stream) and duration > 0.0
    return MediaInfo(
        path=str(p),
        exists=True,
        playable=playable,
        duration_sec=duration,
        width=int(v_stream.get("width", 0)) if v_stream else 0,
        height=int(v_stream.get("height", 0)) if v_stream else 0,
        fps=_parse_fps(v_stream.get("avg_frame_rate") or v_stream.get("r_frame_rate") or "24/1") if v_stream else 0.0,
        has_audio=a_stream is not None,
        video_codec=str(v_stream.get("codec_name", "")) if v_stream else "",
        audio_codec=str(a_stream.get("codec_name", "")) if a_stream else "",
        pix_fmt=str(v_stream.get("pix_fmt", "")) if v_stream else "",
        size_bytes=p.stat().st_size,
        error="" if playable else "Nenhuma faixa reproduzível encontrada.",
        raw=data,
    )


def extract_tail_clip(source_path: str | Path, output_path: str | Path, seconds: float = 10.0) -> Path:
    """Extrai os últimos N segundos de um vídeo para usar como contexto ou referência."""
    ffmpeg_bin = get_ffmpeg_bin()
    info = probe_media(source_path)
    if not info.playable:
        raise RuntimeError(f"Vídeo de origem inválido para extração de trecho final: {info.error}")

    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    start = max(0.0, info.duration_sec - seconds)
    dur = min(seconds, info.duration_sec)

    cmd = [
        ffmpeg_bin,
        "-y",
        "-ss",
        f"{start:.3f}",
        "-i",
        str(source_path),
        "-t",
        f"{dur:.3f}",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "20",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        str(out),
    ]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"FFmpeg falhou ao extrair últimos {seconds}s: {sanitize_secret_text(proc.stderr)}")
    return out


def extract_last_frame(source_path: str | Path, output_path: str | Path) -> Path:
    """Extrai o último quadro do vídeo como PNG para fallback de nova sequência."""
    ffmpeg_bin = get_ffmpeg_bin()
    info = probe_media(source_path)
    if not info.playable:
        raise RuntimeError(f"Vídeo de origem inválido para extração do último quadro: {info.error}")

    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    seek = max(0.0, info.duration_sec - 0.15)
    cmd = [
        ffmpeg_bin,
        "-y",
        "-ss",
        f"{seek:.3f}",
        "-i",
        str(source_path),
        "-frames:v",
        "1",
        str(out),
    ]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if proc.returncode != 0 or not out.is_file():
        raise RuntimeError(f"FFmpeg falhou ao extrair último quadro: {sanitize_secret_text(proc.stderr)}")
    return out


def extract_extension_delta(
    extended_path: str | Path,
    prior_duration_sec: float,
    output_path: str | Path,
    min_delta_sec: float = 1.0,
) -> Tuple[Path, bool, float]:
    """
    Evita duplicação quando a resposta de extensão inclui o trecho original + novo trecho.
    Retorna (caminho_final, extraiu_delta, offset_inicial_sec).
    """
    info = probe_media(extended_path)
    if not info.playable:
        raise RuntimeError(f"Arquivo de extensão inválido: {info.error}")

    # Heurística segura: se a duração devolvida é substancialmente maior que o trecho anterior
    # (ex: anterior 10s e retorno ~20s), extraímos somente o segmento novo a partir de prior_duration_sec.
    if prior_duration_sec > 0.5 and info.duration_sec >= prior_duration_sec + min_delta_sec:
        ffmpeg_bin = get_ffmpeg_bin()
        out = Path(output_path)
        out.parent.mkdir(parents=True, exist_ok=True)
        cmd = [
            ffmpeg_bin,
            "-y",
            "-ss",
            f"{prior_duration_sec:.3f}",
            "-i",
            str(extended_path),
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "19",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            str(out),
        ]
        proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        if proc.returncode != 0:
            raise RuntimeError(f"FFmpeg falhou ao extrair trecho novo da extensão: {sanitize_secret_text(proc.stderr)}")
        delta_info = probe_media(out)
        if delta_info.playable and delta_info.duration_sec >= 0.5:
            return out, True, prior_duration_sec

    return Path(extended_path), False, 0.0


def generate_synthetic_demo_clip(
    output_path: str | Path,
    duration_sec: int,
    aspect_ratio: str,
    resolution: str,
    scene_index: int,
    scene_title: str,
    include_audio: bool = True,
) -> Path:
    """
    Gera um clipe MP4 local sintético APENAS para o Modo Demonstração Local.
    Nunca é usado quando um provedor Google real está selecionado.
    """
    ffmpeg_bin = get_ffmpeg_bin()
    dims = RESOLUTION_DIMENSIONS.get(aspect_ratio, RESOLUTION_DIMENSIONS["16:9"]).get(resolution, (1280, 720))
    width, height = dims
    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)

    palette = [
        "0x1b1035",
        "0x25134d",
        "0x161a3b",
        "0x2d1447",
        "0x132238",
        "0x311442",
    ]
    bg_color = palette[(scene_index - 1) % len(palette)]
    safe_title = _escape_drawtext(f"DEMO LOCAL | Cena {scene_index}: {scene_title[:42]}")
    freq = 220 + ((scene_index - 1) % 6) * 40

    fontfile = _resolve_system_fontfile()
    font_arg = f":fontfile='{fontfile}'" if fontfile else ""
    vf = (
        f"drawbox=x=0:y=0:w={width}:h=8:color=0x8b5cf6:t=fill,"
        f"drawbox=x=40:y={height - 110}:w={width - 80}:h=72:color=0x0b0b10@0.75:t=fill,"
        f"drawtext=text='{safe_title}'{font_arg}:fontcolor=white:fontsize={max(22, int(height * 0.036))}:"
        f"x=(w-text_w)/2:y={height - 88}"
    )

    cmd = [
        ffmpeg_bin,
        "-y",
        "-f",
        "lavfi",
        "-i",
        f"color=c={bg_color}:s={width}x{height}:r=24:d={duration_sec}",
    ]
    if include_audio:
        cmd += [
            "-f",
            "lavfi",
            "-i",
            f"sine=frequency={freq}:sample_rate=48000:duration={duration_sec}",
            "-af",
            f"volume=0.08,afade=t=in:st=0:d=0.4,afade=t=out:st={max(0.0, duration_sec - 0.4):.2f}:d=0.4",
        ]
    cmd += [
        "-vf",
        vf,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "24",
        "-pix_fmt",
        "yuv420p",
    ]
    if include_audio:
        cmd += ["-c:a", "aac", "-b:a", "128k", "-ac", "2", "-ar", "48000"]
    else:
        cmd += ["-an"]
    cmd += ["-movflags", "+faststart", str(out)]

    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if proc.returncode != 0:
        # Fallback sem drawtext caso a build do ffmpeg não tenha libfreetype/fontconfig
        cmd_simple = [
            ffmpeg_bin,
            "-y",
            "-f",
            "lavfi",
            "-i",
            f"color=c={bg_color}:s={width}x{height}:r=24:d={duration_sec}",
        ]
        if include_audio:
            cmd_simple += [
                "-f",
                "lavfi",
                "-i",
                f"sine=frequency={freq}:sample_rate=48000:duration={duration_sec}",
                "-af",
                "volume=0.08",
            ]
        cmd_simple += [
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "24",
            "-pix_fmt",
            "yuv420p",
        ]
        if include_audio:
            cmd_simple += ["-c:a", "aac", "-b:a", "128k", "-ac", "2", "-ar", "48000"]
        else:
            cmd_simple += ["-an"]
        cmd_simple += ["-movflags", "+faststart", str(out)]
        proc2 = subprocess.run(cmd_simple, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        if proc2.returncode != 0:
            raise RuntimeError(f"FFmpeg falhou ao gerar clipe de demonstração: {sanitize_secret_text(proc2.stderr)}")
    return out


def _resolve_system_fontfile() -> Optional[str]:
    candidates = [
        "C:/Windows/Fonts/segoeui.ttf",
        "C:/Windows/Fonts/arial.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
        "/System/Library/Fonts/Helvetica.ttc",
    ]
    for c in candidates:
        if Path(c).is_file():
            # Escapa ':' para sintaxe de filtro do FFmpeg (ex: C\:/Windows/Fonts/arial.ttf)
            return c.replace("\\", "/").replace(":", "\\:")
    return None


def _escape_drawtext(text: str) -> str:
    return (
        text.replace("\\", "\\\\")
        .replace(":", "\\:")
        .replace("'", "\\'")
        .replace("%", "\\%")
        .replace("\n", " ")
    )


def _normalize_color_for_ffmpeg(color: str, default: str = "white") -> str:
    c = (color or "").strip()
    if re.fullmatch(r"#[0-9A-Fa-f]{6}", c):
        return "0x" + c[1:]
    rgba = re.fullmatch(
        r"rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([0-9.]+)\s*\)",
        c,
    )
    if rgba:
        r, g, b, a = int(rgba.group(1)), int(rgba.group(2)), int(rgba.group(3)), float(rgba.group(4))
        return f"0x{r:02x}{g:02x}{b:02x}@{max(0.0, min(1.0, a)):.2f}"
    return default


def _build_overlay_filters(overlays: List[Dict[str, Any]], width: int, height: int) -> List[str]:
    filters: List[str] = []
    for ov in overlays:
        txt = _escape_drawtext(str(ov.get("text", "")).strip())
        if not txt:
            continue
        start = float(ov.get("start_sec", 0.0))
        dur = float(ov.get("duration_sec", 4.0))
        end = start + dur
        pos = str(ov.get("position", "bottom"))
        font_size = max(14, min(120, int(ov.get("font_size", 36))))
        color = _normalize_color_for_ffmpeg(str(ov.get("color", "#FFFFFF")), "white")
        box_color = _normalize_color_for_ffmpeg(str(ov.get("bg_color", "rgba(11,11,16,0.65)")), "0x0b0b10@0.65")
        anim = str(ov.get("animation", "fade"))

        if pos == "top":
            x_expr = "(w-text_w)/2"
            y_base = f"{int(height * 0.08)}"
        elif pos == "center":
            x_expr = "(w-text_w)/2"
            y_base = "(h-text_h)/2"
        elif pos == "top_left":
            x_expr = f"{int(width * 0.06)}"
            y_base = f"{int(height * 0.08)}"
        elif pos == "bottom_left":
            x_expr = f"{int(width * 0.06)}"
            y_base = f"h-text_h-{int(height * 0.10)}"
        else:  # bottom
            x_expr = "(w-text_w)/2"
            y_base = f"h-text_h-{int(height * 0.10)}"

        y_expr = y_base
        alpha_expr = "1"
        fade_d = min(0.5, dur / 4.0)
        if anim == "fade":
            alpha_expr = (
                f"if(lt(t,{start + fade_d:.3f}),(t-{start:.3f})/{fade_d:.3f},"
                f"if(gt(t,{end - fade_d:.3f}),({end:.3f}-t)/{fade_d:.3f},1))"
            )
        elif anim == "slide_up":
            y_expr = f"({y_base})+if(lt(t,{start + fade_d:.3f}),(1-(t-{start:.3f})/{fade_d:.3f})*35,0)"
            alpha_expr = f"if(lt(t,{start + fade_d:.3f}),(t-{start:.3f})/{fade_d:.3f},1)"
        elif anim == "slide_left":
            x_expr = f"({x_expr})+if(lt(t,{start + fade_d:.3f}),(1-(t-{start:.3f})/{fade_d:.3f})*60,0)"
            alpha_expr = f"if(lt(t,{start + fade_d:.3f}),(t-{start:.3f})/{fade_d:.3f},1)"

        fontfile = _resolve_system_fontfile()
        font_arg = f":fontfile='{fontfile}'" if fontfile else ""
        f = (
            f"drawtext=text='{txt}'{font_arg}:fontcolor={color}:fontsize={font_size}:"
            f"box=1:boxcolor={box_color}:boxborderw=14:"
            f"x={x_expr}:y={y_expr}:alpha='{alpha_expr}':"
            f"enable='between(t,{start:.3f},{end:.3f})'"
        )
        filters.append(f)
    return filters


def assemble_and_export(
    clips: List[Dict[str, Any]],
    output_path: str | Path,
    aspect_ratio: str = "16:9",
    resolution: str = "720p",
    fps: int = 24,
    quality: str = "alta",
    audio_mode: str = "generated",
    transition_type: str = "cut",
    transition_duration_sec: float = 0.5,
    overlays: Optional[List[Dict[str, Any]]] = None,
    narration_path: Optional[str] = None,
    narration_volume: float = 1.0,
    soundtrack_path: Optional[str] = None,
    soundtrack_volume: float = 0.35,
    soundtrack_in_sec: float = 0.0,
    soundtrack_out_sec: Optional[float] = None,
    soundtrack_fade_in_sec: float = 1.5,
    soundtrack_fade_out_sec: float = 2.0,
    temp_dir: Optional[Path] = None,
    progress_callback: Optional[Callable[[float, str], None]] = None,
) -> MediaInfo:
    """
    Inspeciona, normaliza, aplica cortes/transições, compõe legendas/textos e áudio,
    exporta MP4 H.264/AAC/yuv420p e valida o arquivo final com FFprobe.
    """
    if not clips:
        raise ValueError("Nenhuma cena concluída disponível para montagem e exportação.")

    ffmpeg_bin = get_ffmpeg_bin()
    target_w, target_h = RESOLUTION_DIMENSIONS.get(aspect_ratio, RESOLUTION_DIMENSIONS["16:9"]).get(
        resolution, (1280, 720)
    )
    q = QUALITY_PRESETS.get(quality, QUALITY_PRESETS["alta"])
    out_path = Path(output_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    work_dir = Path(temp_dir) if temp_dir else Path(tempfile.mkdtemp(prefix="omni_export_"))
    work_dir.mkdir(parents=True, exist_ok=True)
    created_temp = temp_dir is None

    try:
        # 1. Validar e normalizar cada clipe na ordem escolhida
        normalized_clips: List[Tuple[Path, float, bool]] = []
        total_clips = len(clips)

        for idx, clip in enumerate(clips):
            if progress_callback:
                pct = round((idx / max(1, total_clips)) * 35.0, 1)
                progress_callback(pct, f"Validando e normalizando cena {idx + 1}/{total_clips}")

            src_path = Path(clip["file_path"])
            info = probe_media(src_path)
            if not info.exists or not info.playable:
                raise RuntimeError(
                    f"Cena {idx + 1} ('{clip.get('title', src_path.name)}') não é reproduzível: {info.error}"
                )

            trim_start = max(0.0, float(clip.get("trim_start_sec") or 0.0))
            trim_end = clip.get("trim_end_sec")
            if trim_end is not None and float(trim_end) > trim_start:
                effective_dur = min(info.duration_sec - trim_start, float(trim_end) - trim_start)
            else:
                effective_dur = max(0.2, info.duration_sec - trim_start)

            if effective_dur <= 0.1:
                raise RuntimeError(
                    f"Cena {idx + 1} ficou sem duração útil após ajuste de corte (início={trim_start}s)."
                )

            scene_muted = bool(clip.get("audio_muted", False)) or audio_mode == "muted"
            scene_vol = max(0.0, float(clip.get("audio_volume", 1.0)))
            want_scene_audio = (audio_mode in ("generated", "mixed")) and (not scene_muted) and info.has_audio

            norm_path = work_dir / f"norm_{idx:03d}_{uuid.uuid4().hex[:6]}.mp4"
            vf_norm = (
                f"scale={target_w}:{target_h}:force_original_aspect_ratio=decrease,"
                f"pad={target_w}:{target_h}:(ow-iw)/2:(oh-ih)/2:color=black,"
                f"fps={fps},format=yuv420p"
            )

            cmd = [ffmpeg_bin, "-y"]
            if trim_start > 0:
                cmd += ["-ss", f"{trim_start:.3f}"]
            cmd += ["-i", str(src_path)]

            if want_scene_audio:
                cmd += [
                    "-t",
                    f"{effective_dur:.3f}",
                    "-vf",
                    vf_norm,
                    "-af",
                    f"volume={scene_vol:.3f},aresample=48000",
                    "-c:v",
                    "libx264",
                    "-preset",
                    "veryfast",
                    "-crf",
                    "18",
                    "-pix_fmt",
                    "yuv420p",
                    "-c:a",
                    "aac",
                    "-b:a",
                    "192k",
                    "-ac",
                    "2",
                    "-ar",
                    "48000",
                    str(norm_path),
                ]
            else:
                # Adiciona faixa silenciosa padronizada para permitir concat/xfade uniforme sem erro de áudio
                cmd += [
                    "-f",
                    "lavfi",
                    "-t",
                    f"{effective_dur:.3f}",
                    "-i",
                    "anullsrc=channel_layout=stereo:sample_rate=48000",
                    "-map",
                    "0:v:0",
                    "-map",
                    "1:a:0",
                    "-t",
                    f"{effective_dur:.3f}",
                    "-vf",
                    vf_norm,
                    "-c:v",
                    "libx264",
                    "-preset",
                    "veryfast",
                    "-crf",
                    "18",
                    "-pix_fmt",
                    "yuv420p",
                    "-c:a",
                    "aac",
                    "-b:a",
                    "128k",
                    "-ac",
                    "2",
                    "-ar",
                    "48000",
                    str(norm_path),
                ]

            proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            if proc.returncode != 0:
                raise RuntimeError(
                    f"Falha ao normalizar cena {idx + 1}: {sanitize_secret_text(proc.stderr)}"
                )

            norm_info = probe_media(norm_path)
            if not norm_info.playable:
                raise RuntimeError(f"Clipe normalizado da cena {idx + 1} falhou na verificação do FFprobe.")
            normalized_clips.append((norm_path, norm_info.duration_sec, want_scene_audio))

        # 2. Concatenar clipes (corte direto ou transição fade)
        if progress_callback:
            progress_callback(40.0, "Montando sequência de cenas")

        stitched_path = work_dir / f"stitched_{uuid.uuid4().hex[:6]}.mp4"
        if len(normalized_clips) == 1:
            shutil.copy2(normalized_clips[0][0], stitched_path)
            total_duration = normalized_clips[0][1]
        elif transition_type == "fade" and len(normalized_clips) > 1:
            td = min(transition_duration_sec, min(c[1] for c in normalized_clips) * 0.4)
            cmd_xf = [ffmpeg_bin, "-y"]
            for p, _, _ in normalized_clips:
                cmd_xf += ["-i", str(p)]

            v_filters: List[str] = []
            a_filters: List[str] = []
            v_prev = "[0:v]"
            a_prev = "[0:a]"
            running_dur = normalized_clips[0][1]
            for i in range(1, len(normalized_clips)):
                offset = max(0.0, running_dur - td)
                v_out = f"[v{i}]" if i < len(normalized_clips) - 1 else "[vout]"
                a_out = f"[a{i}]" if i < len(normalized_clips) - 1 else "[aout]"
                v_filters.append(f"{v_prev}[{i}:v]xfade=transition=fade:duration={td:.3f}:offset={offset:.3f}{v_out}")
                a_filters.append(f"{a_prev}[{i}:a]acrossfade=d={td:.3f}{a_out}")
                v_prev = v_out
                a_prev = a_out
                running_dur = offset + normalized_clips[i][1]

            filter_complex = ";".join(v_filters + a_filters)
            cmd_xf += [
                "-filter_complex",
                filter_complex,
                "-map",
                "[vout]",
                "-map",
                "[aout]",
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "18",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-b:a",
                "192k",
                str(stitched_path),
            ]
            proc_xf = subprocess.run(cmd_xf, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            if proc_xf.returncode != 0:
                raise RuntimeError(f"Falha ao aplicar transições entre cenas: {sanitize_secret_text(proc_xf.stderr)}")
            total_duration = running_dur
        else:
            concat_list = work_dir / "concat.txt"
            lines = []
            total_duration = 0.0
            for p, d, _ in normalized_clips:
                escaped = str(p).replace("\\", "/").replace("'", "'\\''")
                lines.append(f"file '{escaped}'")
                total_duration += d
            concat_list.write_text("\n".join(lines), encoding="utf-8")

            cmd_concat = [
                ffmpeg_bin,
                "-y",
                "-f",
                "concat",
                "-safe",
                "0",
                "-i",
                str(concat_list),
                "-c",
                "copy",
                str(stitched_path),
            ]
            proc_c = subprocess.run(cmd_concat, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            if proc_c.returncode != 0:
                raise RuntimeError(f"Falha na concatenação de cenas: {sanitize_secret_text(proc_c.stderr)}")

        # 3. Composição final: textos/legendas + narração/trilha + exportação MP4 H.264/AAC
        if progress_callback:
            progress_callback(55.0, "Compondo textos, áudio e renderizando MP4 final")

        has_any_scene_audio = any(c[2] for c in normalized_clips)
        use_narration = bool(narration_path and Path(narration_path).is_file()) and audio_mode in ("user_narration", "mixed")
        use_soundtrack = bool(soundtrack_path and Path(soundtrack_path).is_file()) and audio_mode in ("user_soundtrack", "mixed")
        final_has_audio = (audio_mode != "muted") and (has_any_scene_audio or use_narration or use_soundtrack)

        overlay_filters = _build_overlay_filters(overlays or [], target_w, target_h)

        cmd_final = [ffmpeg_bin, "-y", "-i", str(stitched_path)]
        input_idx = 1
        audio_mix_labels: List[str] = []
        filter_parts: List[str] = []

        if has_any_scene_audio and audio_mode in ("generated", "mixed"):
            filter_parts.append("[0:a]aresample=48000[a_scenes]")
            audio_mix_labels.append("[a_scenes]")

        if use_narration and narration_path:
            cmd_final += ["-i", str(narration_path)]
            filter_parts.append(
                f"[{input_idx}:a]aresample=48000,volume={max(0.0, narration_volume):.3f}[a_narr]"
            )
            audio_mix_labels.append("[a_narr]")
            input_idx += 1

        if use_soundtrack and soundtrack_path:
            cmd_final += ["-i", str(soundtrack_path)]
            st_chain = [f"[{input_idx}:a]aresample=48000"]
            if soundtrack_in_sec > 0 or soundtrack_out_sec is not None:
                trim_args = [f"start={soundtrack_in_sec:.3f}"]
                if soundtrack_out_sec is not None and soundtrack_out_sec > soundtrack_in_sec:
                    trim_args.append(f"end={soundtrack_out_sec:.3f}")
                st_chain.append("atrim=" + ":".join(trim_args))
                st_chain.append("asetpts=PTS-STARTPTS")
            if soundtrack_fade_in_sec > 0:
                st_chain.append(f"afade=t=in:st=0:d={soundtrack_fade_in_sec:.2f}")
            if soundtrack_fade_out_sec > 0 and total_duration > soundtrack_fade_out_sec:
                fade_start = max(0.0, total_duration - soundtrack_fade_out_sec)
                st_chain.append(f"afade=t=out:st={fade_start:.2f}:d={soundtrack_fade_out_sec:.2f}")
            st_chain.append(f"volume={max(0.0, soundtrack_volume):.3f}")
            filter_parts.append(",".join(st_chain) + "[a_music]")
            audio_mix_labels.append("[a_music]")
            input_idx += 1

        video_map = "0:v:0"
        if overlay_filters:
            filter_parts.append("[0:v]" + ",".join(overlay_filters) + "[v_final]")
            video_map = "[v_final]"

        audio_map: Optional[str] = None
        if final_has_audio and audio_mix_labels:
            if len(audio_mix_labels) == 1:
                audio_map = audio_mix_labels[0]
            else:
                filter_parts.append(
                    "".join(audio_mix_labels)
                    + f"amix=inputs={len(audio_mix_labels)}:duration=first:dropout_transition=2:normalize=0[a_final]"
                )
                audio_map = "[a_final]"

        if filter_parts:
            cmd_final += ["-filter_complex", ";".join(filter_parts)]

        cmd_final += ["-map", video_map]
        if audio_map:
            cmd_final += ["-map", audio_map, "-c:a", "aac", "-b:a", q["audio_bitrate"], "-ac", "2", "-ar", "48000"]
        else:
            cmd_final += ["-an"]

        cmd_final += [
            "-t",
            f"{total_duration:.3f}",
            "-c:v",
            "libx264",
            "-preset",
            q["preset"],
            "-crf",
            q["crf"],
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            "-progress",
            "pipe:1",
            "-nostats",
            str(out_path),
        ]

        _run_ffmpeg_with_progress(cmd_final, total_duration, progress_callback)

        # 4. Validar MP4 final com FFprobe
        if progress_callback:
            progress_callback(96.0, "Validando MP4 final com FFprobe")

        final_info = probe_media(out_path)
        if not final_info.playable:
            raise RuntimeError(f"O arquivo MP4 exportado falhou na validação do FFprobe: {final_info.error}")

        if progress_callback:
            progress_callback(100.0, "Exportação concluída e validada")

        return final_info
    finally:
        if created_temp and work_dir.exists():
            shutil.rmtree(work_dir, ignore_errors=True)


def _run_ffmpeg_with_progress(
    cmd: List[str],
    total_duration_sec: float,
    progress_callback: Optional[Callable[[float, str], None]],
) -> None:
    import threading

    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        bufsize=1,
    )
    assert proc.stdout is not None
    assert proc.stderr is not None

    stderr_chunks: List[str] = []

    def _drain_stderr() -> None:
        assert proc.stderr is not None
        stderr_chunks.append(proc.stderr.read())

    t = threading.Thread(target=_drain_stderr, daemon=True)
    t.start()

    for line in proc.stdout:
        line = line.strip()
        if line.startswith("out_time_us=") and total_duration_sec > 0 and progress_callback:
            try:
                us = int(line.split("=", 1)[1])
                ratio = min(1.0, max(0.0, (us / 1_000_000.0) / total_duration_sec))
                pct = round(55.0 + ratio * 40.0, 1)
                progress_callback(pct, "Renderizando MP4 final (H.264 / AAC)")
            except ValueError:
                pass

    ret = proc.wait()
    t.join(timeout=5.0)
    stderr_text = "".join(stderr_chunks)
    if ret != 0:
        raise RuntimeError(f"Erro na renderização final do FFmpeg: {sanitize_secret_text(stderr_text)}")
