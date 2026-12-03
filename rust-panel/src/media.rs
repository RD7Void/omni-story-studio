// rust-panel/src/media.rs
use crate::config::{sanitize_secret_text, AppConfig};
use serde_json::{json, Value};
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

fn new_cmd(bin: &str) -> Command {
    let mut cmd = Command::new(bin);
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

#[derive(Clone, Debug, Default)]
pub struct MediaInfo {
    pub playable: bool,
    pub duration_sec: f64,
    pub width: i64,
    pub height: i64,
    pub fps: f64,
    pub has_audio: bool,
    pub size_bytes: u64,
    pub error: String,
}

pub fn resolution_dims(aspect: &str, res: &str) -> (i64, i64) {
    match (aspect, res) {
        ("9:16", "360p") => (360, 640),
        ("9:16", "1080p") => (1080, 1920),
        ("9:16", "4k") => (2160, 3840),
        ("9:16", _) => (720, 1280),
        (_, "360p") => (640, 360),
        (_, "1080p") => (1920, 1080),
        (_, "4k") => (3840, 2160),
        _ => (1280, 720),
    }
}

pub fn check_media_tools(cfg: &AppConfig) -> Value {
    let ffmpeg_version = cfg.ffmpeg_path.as_deref().and_then(|bin| {
        let out = new_cmd(bin).arg("-version").output().ok()?;
        if out.status.success() {
            String::from_utf8_lossy(&out.stdout)
                .lines()
                .next()
                .map(|s| s.trim().to_string())
        } else {
            None
        }
    });
    json!({
        "ffmpeg_available": cfg.ffmpeg_path.is_some(),
        "ffprobe_available": cfg.ffprobe_path.is_some(),
        "ffmpeg_path": cfg.ffmpeg_path,
        "ffprobe_path": cfg.ffprobe_path,
        "ffmpeg_version": ffmpeg_version,
    })
}

fn parse_fps(s: &str) -> f64 {
    if let Some((a, b)) = s.split_once('/') {
        let n: f64 = a.parse().unwrap_or(24.0);
        let d: f64 = b.parse().unwrap_or(1.0);
        if d > 0.0 { n / d } else { 24.0 }
    } else {
        s.parse().unwrap_or(24.0)
    }
}

pub fn probe_media(cfg: &AppConfig, path: &Path) -> MediaInfo {
    if !path.is_file() {
        return MediaInfo {
            error: "Arquivo não encontrado.".to_string(),
            ..Default::default()
        };
    }
    let size_bytes = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let Some(ffprobe) = cfg.ffprobe_path.as_deref() else {
        return MediaInfo {
            size_bytes,
            error: "FFprobe não encontrado no sistema.".to_string(),
            ..Default::default()
        };
    };

    let out = match new_cmd(ffprobe)
        .args(["-v", "error", "-print_format", "json", "-show_format", "-show_streams"])
        .arg(path)
        .output()
    {
        Ok(o) => o,
        Err(e) => {
            return MediaInfo {
                size_bytes,
                error: format!("Erro ao executar FFprobe: {e}"),
                ..Default::default()
            }
        }
    };

    if !out.status.success() {
        return MediaInfo {
            size_bytes,
            error: sanitize_secret_text(&String::from_utf8_lossy(&out.stderr), ""),
            ..Default::default()
        };
    }

    let val: Value = serde_json::from_slice(&out.stdout).unwrap_or(Value::Null);
    let streams = val["streams"].as_array().cloned().unwrap_or_default();
    let v = streams.iter().find(|s| s["codec_type"] == "video");
    let a = streams.iter().find(|s| s["codec_type"] == "audio");

    let dur = val["format"]["duration"]
        .as_str()
        .and_then(|s| s.parse::<f64>().ok())
        .or_else(|| v.and_then(|s| s["duration"].as_str()).and_then(|s| s.parse::<f64>().ok()))
        .unwrap_or(0.0);

    let playable = (v.is_some() || a.is_some()) && dur > 0.0;
    MediaInfo {
        playable,
        duration_sec: dur,
        width: v.and_then(|s| s["width"].as_i64()).unwrap_or(0),
        height: v.and_then(|s| s["height"].as_i64()).unwrap_or(0),
        fps: v
            .and_then(|s| s["avg_frame_rate"].as_str().or_else(|| s["r_frame_rate"].as_str()))
            .map(parse_fps)
            .unwrap_or(24.0),
        has_audio: a.is_some(),
        size_bytes,
        error: if playable { String::new() } else { "Sem faixa reproduzível.".into() },
    }
}

fn system_fontfile() -> Option<String> {
    let candidates = [
        "C:/Windows/Fonts/segoeui.ttf",
        "C:/Windows/Fonts/arial.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ];
    for c in candidates {
        if Path::new(c).is_file() {
            return Some(c.replace('\\', "/").replace(':', "\\:"));
        }
    }
    None
}

fn escape_drawtext(text: &str) -> String {
    text.replace('\\', "\\\\")
        .replace(':', "\\:")
        .replace('\'', "\\'")
        .replace('%', "\\%")
        .replace('\n', " ")
}

pub fn extract_tail_clip(cfg: &AppConfig, src: &Path, out: &Path, seconds: f64) -> Result<PathBuf, String> {
    let ffmpeg = cfg.ffmpeg_path.as_deref().ok_or("FFmpeg não encontrado.")?;
    let info = probe_media(cfg, src);
    if !info.playable {
        return Err(format!("Vídeo inválido: {}", info.error));
    }
    if let Some(p) = out.parent() {
        let _ = fs::create_dir_all(p);
    }
    let start = (info.duration_sec - seconds).max(0.0);
    let dur = seconds.min(info.duration_sec);
    let res = new_cmd(ffmpeg)
        .args([
            "-y",
            "-ss",
            &format!("{start:.3}"),
            "-i",
        ])
        .arg(src)
        .args([
            "-t",
            &format!("{dur:.3}"),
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
        ])
        .arg(out)
        .output()
        .map_err(|e| e.to_string())?;
    if !res.status.success() {
        return Err(sanitize_secret_text(&String::from_utf8_lossy(&res.stderr), ""));
    }
    Ok(out.to_path_buf())
}

pub fn extract_last_frame(cfg: &AppConfig, src: &Path, out: &Path) -> Result<PathBuf, String> {
    let ffmpeg = cfg.ffmpeg_path.as_deref().ok_or("FFmpeg não encontrado.")?;
    let info = probe_media(cfg, src);
    if !info.playable {
        return Err(format!("Vídeo inválido: {}", info.error));
    }
    if let Some(p) = out.parent() {
        let _ = fs::create_dir_all(p);
    }
    let seek = (info.duration_sec - 0.15).max(0.0);
    let res = new_cmd(ffmpeg)
        .args(["-y", "-ss", &format!("{seek:.3}"), "-i"])
        .arg(src)
        .args(["-frames:v", "1"])
        .arg(out)
        .output()
        .map_err(|e| e.to_string())?;
    if !res.status.success() || !out.is_file() {
        return Err(sanitize_secret_text(&String::from_utf8_lossy(&res.stderr), ""));
    }
    Ok(out.to_path_buf())
}

// Compare samples in the preserved prefix, allowing small changes from re-encoding.
pub fn verify_flow_prefix(cfg: &AppConfig, original: &Path, extended: &Path, boundary: f64) -> Result<(), String> {
    let old = probe_media(cfg, original);
    if !old.playable || boundary + 0.55 < old.duration_sec {
        return Err("Não foi possível localizar o clipe anterior dentro da extensão.".into());
    }
    let ffmpeg = cfg.ffmpeg_path.as_deref().ok_or("FFmpeg não encontrado.")?;
    let sample = |file: &Path, at: f64| -> Result<Vec<u8>, String> {
        let frame = new_cmd(ffmpeg).args(["-v", "error", "-ss", &format!("{at:.3}"), "-i"])
            .arg(file).args(["-frames:v", "1", "-vf", "scale=32:32,format=gray", "-f", "rawvideo", "-"])
            .output().map_err(|e| e.to_string())?;
        if !frame.status.success() || frame.stdout.len() != 1024 {
            return Err("FFmpeg não conseguiu ler o quadro de referência.".into());
        }
        Ok(frame.stdout)
    };
    let offset = (boundary - old.duration_sec).max(0.0);
    for ratio in [0.30, 0.80] {
        let time = old.duration_sec * ratio;
        let a = sample(original, time)?;
        let b = sample(extended, offset + time)?;
        let difference = a.iter().zip(&b).map(|(a, b)| a.abs_diff(*b) as f64).sum::<f64>() / 1024.0;
        if difference > 18.0 {
            return Err("O vídeo retornado não preserva o trecho anterior. A cena não foi aceita como continuação.".into());
        }
    }
    Ok(())
}

pub fn extract_extension_delta(
    cfg: &AppConfig,
    extended_path: &Path,
    prior_dur: f64,
    out: &Path,
) -> Result<(PathBuf, bool, f64), String> {
    let info = probe_media(cfg, extended_path);
    if !info.playable {
        return Err(format!("Extensão inválida: {}", info.error));
    }
    if prior_dur > 0.5 && info.duration_sec >= prior_dur + 1.0 {
        let ffmpeg = cfg.ffmpeg_path.as_deref().ok_or("FFmpeg não encontrado.")?;
        if let Some(p) = out.parent() {
            let _ = fs::create_dir_all(p);
        }
        let res = new_cmd(ffmpeg)
            .args(["-y", "-ss", &format!("{prior_dur:.3}"), "-i"])
            .arg(extended_path)
            .args([
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-b:a", "192k",
            ])
            .arg(out)
            .output()
            .map_err(|e| e.to_string())?;
        if res.status.success() {
            let dinfo = probe_media(cfg, out);
            if dinfo.playable && dinfo.duration_sec >= 0.5 {
                return Ok((out.to_path_buf(), true, prior_dur));
            }
        }
    }
    Ok((extended_path.to_path_buf(), false, 0.0))
}

pub fn generate_synthetic_demo_clip(
    cfg: &AppConfig,
    out: &Path,
    duration_sec: i64,
    aspect: &str,
    res: &str,
    scene_index: i64,
    scene_title: &str,
    include_audio: bool,
) -> Result<PathBuf, String> {
    let ffmpeg = cfg.ffmpeg_path.as_deref().ok_or("FFmpeg não encontrado.")?;
    let (w, h) = resolution_dims(aspect, res);
    if let Some(p) = out.parent() {
        let _ = fs::create_dir_all(p);
    }
    let palette = ["0x1b1035", "0x25134d", "0x161a3b", "0x2d1447", "0x132238", "0x311442"];
    let bg = palette[((scene_index.max(1) - 1) as usize) % palette.len()];
    let label = escape_drawtext(&format!(
        "DEMO LOCAL | Cena {}: {}",
        scene_index,
        scene_title.chars().take(40).collect::<String>()
    ));
    let font_arg = system_fontfile()
        .map(|f| format!(":fontfile='{f}'"))
        .unwrap_or_default();
    let vf = format!(
        "drawbox=x=0:y=0:w={w}:h=8:color=0x8b5cf6:t=fill,\
         drawbox=x=32:y={}:w={}:h=64:color=0x0b0b10@0.75:t=fill,\
         drawtext=text='{label}'{font_arg}:fontcolor=white:fontsize={}:x=(w-text_w)/2:y={}",
        h - 96,
        w - 64,
        ((h as f64) * 0.036).max(18.0) as i64,
        h - 76
    );
    let freq = 220 + (((scene_index.max(1) - 1) % 6) * 40);

    let mut cmd = new_cmd(ffmpeg);
    cmd.args(["-y", "-f", "lavfi", "-i", &format!("color=c={bg}:s={w}x{h}:r=24:d={duration_sec}")]);
    if include_audio {
        cmd.args([
            "-f", "lavfi", "-i", &format!("sine=frequency={freq}:sample_rate=48000:duration={duration_sec}"),
            "-af", "volume=0.08",
        ]);
    }
    cmd.args(["-vf", &vf, "-c:v", "libx264", "-preset", "veryfast", "-crf", "24", "-pix_fmt", "yuv420p"]);
    if include_audio {
        cmd.args(["-c:a", "aac", "-b:a", "128k", "-ac", "2", "-ar", "48000"]);
    } else {
        cmd.arg("-an");
    }
    cmd.args(["-movflags", "+faststart"]).arg(out);

    let r = cmd.output().map_err(|e| e.to_string())?;
    if !r.status.success() {
        return Err(sanitize_secret_text(&String::from_utf8_lossy(&r.stderr), ""));
    }
    Ok(out.to_path_buf())
}

pub struct ClipSpec {
    pub title: String,
    pub file_path: PathBuf,
    pub trim_start_sec: f64,
    pub trim_end_sec: Option<f64>,
    pub audio_muted: bool,
    pub audio_volume: f64,
}

pub fn assemble_and_export<F: Fn(f64, &str)>(
    cfg: &AppConfig,
    clips: &[ClipSpec],
    output_path: &Path,
    aspect: &str,
    res: &str,
    quality: &str,
    audio_mode: &str,
    overlays: &[Value],
    narration_path: Option<&Path>,
    narration_vol: f64,
    soundtrack_path: Option<&Path>,
    soundtrack_vol: f64,
    soundtrack_in: f64,
    soundtrack_out: Option<f64>,
    soundtrack_fade_in: f64,
    soundtrack_fade_out: f64,
    temp_dir: &Path,
    on_progress: F,
) -> Result<MediaInfo, String> {
    if clips.is_empty() {
        return Err("Nenhuma cena concluída disponível para exportação.".into());
    }
    let ffmpeg = cfg.ffmpeg_path.as_deref().ok_or("FFmpeg não encontrado.")?;
    let (tw, th) = resolution_dims(aspect, res);
    let (crf, preset, abr) = match quality {
        "rascunho" => ("28", "veryfast", "128k"),
        "padrao" => ("23", "medium", "192k"),
        _ => ("18", "slow", "256k"),
    };
    let _ = fs::create_dir_all(temp_dir);
    if let Some(p) = output_path.parent() {
        let _ = fs::create_dir_all(p);
    }

    let mut norm_paths: Vec<(PathBuf, f64, bool)> = Vec::new();
    for (idx, clip) in clips.iter().enumerate() {
        let pct = (idx as f64 / clips.len() as f64) * 40.0;
        on_progress(pct, &format!("Normalizando cena {}/{}", idx + 1, clips.len()));

        let info = probe_media(cfg, &clip.file_path);
        if !info.playable {
            return Err(format!("Cena {} ('{}') inválida: {}", idx + 1, clip.title, info.error));
        }
        let start = clip.trim_start_sec.max(0.0);
        let eff_dur = match clip.trim_end_sec {
            Some(end) if end > start => (info.duration_sec - start).min(end - start),
            _ => (info.duration_sec - start).max(0.2),
        };
        let want_audio = matches!(audio_mode, "generated" | "mixed") && !clip.audio_muted && info.has_audio;
        let norm_out = temp_dir.join(format!("norm_{idx:03}.mp4"));
        let vf = format!(
            "scale={tw}:{th}:force_original_aspect_ratio=decrease,pad={tw}:{th}:(ow-iw)/2:(oh-ih)/2:color=black,fps=24,format=yuv420p"
        );

        let mut cmd = new_cmd(ffmpeg);
        cmd.arg("-y");
        if start > 0.0 {
            cmd.args(["-ss", &format!("{start:.3}")]);
        }
        cmd.arg("-i").arg(&clip.file_path);
        if want_audio {
            cmd.args([
                "-t", &format!("{eff_dur:.3}"), "-vf", &vf,
                "-af", &format!("volume={:.3},aresample=48000", clip.audio_volume.max(0.0)),
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-b:a", "192k", "-ac", "2", "-ar", "48000",
            ]);
        } else {
            cmd.args([
                "-f", "lavfi", "-t", &format!("{eff_dur:.3}"), "-i", "anullsrc=channel_layout=stereo:sample_rate=48000",
                "-map", "0:v:0", "-map", "1:a:0", "-t", &format!("{eff_dur:.3}"), "-vf", &vf,
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-b:a", "128k", "-ac", "2", "-ar", "48000",
            ]);
        }
        cmd.arg(&norm_out);
        let r = cmd.output().map_err(|e| e.to_string())?;
        if !r.status.success() {
            return Err(format!("Erro ao normalizar cena {}: {}", idx + 1, sanitize_secret_text(&String::from_utf8_lossy(&r.stderr), "")));
        }
        let ninfo = probe_media(cfg, &norm_out);
        norm_paths.push((norm_out, ninfo.duration_sec, want_audio));
    }

    on_progress(45.0, "Concatenando cenas na linha do tempo");
    let stitched = temp_dir.join("stitched.mp4");
    let total_dur: f64 = norm_paths.iter().map(|x| x.1).sum();
    let list_file = temp_dir.join("concat.txt");
    let lines: Vec<String> = norm_paths
        .iter()
        .map(|(p, _, _)| format!("file '{}'", p.to_string_lossy().replace('\\', "/").replace('\'', "'\\''")))
        .collect();
    fs::write(&list_file, lines.join("\n")).map_err(|e| e.to_string())?;

    let c_res = new_cmd(ffmpeg)
        .args(["-y", "-f", "concat", "-safe", "0", "-i"])
        .arg(&list_file)
        .args(["-c", "copy"])
        .arg(&stitched)
        .output()
        .map_err(|e| e.to_string())?;
    if !c_res.status.success() {
        return Err(sanitize_secret_text(&String::from_utf8_lossy(&c_res.stderr), ""));
    }

    on_progress(55.0, "Compondo textos, áudio e renderizando MP4 final");
    let font_arg = system_fontfile()
        .map(|f| format!(":fontfile='{f}'"))
        .unwrap_or_default();

    let mut ov_filters: Vec<String> = Vec::new();
    for ov in overlays {
        let txt = escape_drawtext(ov["text"].as_str().unwrap_or(""));
        if txt.is_empty() {
            continue;
        }
        let st = ov["start_sec"].as_f64().unwrap_or(0.0);
        let du = ov["duration_sec"].as_f64().unwrap_or(4.0);
        let en = st + du;
        let sz = ov["font_size"].as_i64().unwrap_or(36).clamp(14, 120);
        let pos = ov["position"].as_str().unwrap_or("bottom");
        let (x_e, y_e) = match pos {
            "top" => ("(w-text_w)/2".to_string(), format!("{}", (th as f64 * 0.08) as i64)),
            "center" => ("(w-text_w)/2".to_string(), "(h-text_h)/2".to_string()),
            "top_left" => (format!("{}", (tw as f64 * 0.06) as i64), format!("{}", (th as f64 * 0.08) as i64)),
            "bottom_left" => (format!("{}", (tw as f64 * 0.06) as i64), format!("h-text_h-{}", (th as f64 * 0.10) as i64)),
            _ => ("(w-text_w)/2".to_string(), format!("h-text_h-{}", (th as f64 * 0.10) as i64)),
        };
        ov_filters.push(format!(
            "drawtext=text='{txt}'{font_arg}:fontcolor=white:fontsize={sz}:box=1:boxcolor=0x0b0b10@0.65:boxborderw=14:x={x_e}:y={y_e}:enable='between(t,{st:.3},{en:.3})'"
        ));
    }

    let has_scene_audio = norm_paths.iter().any(|x| x.2) && matches!(audio_mode, "generated" | "mixed");
    let use_narr = narration_path.map(|p| p.is_file()).unwrap_or(false) && matches!(audio_mode, "user_narration" | "mixed");
    let use_music = soundtrack_path.map(|p| p.is_file()).unwrap_or(false) && matches!(audio_mode, "user_soundtrack" | "mixed");

    let mut cmd = new_cmd(ffmpeg);
    cmd.args(["-y", "-i"]).arg(&stitched);
    let mut in_idx = 1usize;
    let mut filter_parts: Vec<String> = Vec::new();
    let mut audio_labels: Vec<String> = Vec::new();

    if has_scene_audio {
        filter_parts.push("[0:a]aresample=48000[a_scn]".into());
        audio_labels.push("[a_scn]".into());
    }
    if use_narr {
        cmd.arg("-i").arg(narration_path.unwrap());
        filter_parts.push(format!("[{in_idx}:a]aresample=48000,volume={:.3}[a_nar]", narration_vol.max(0.0)));
        audio_labels.push("[a_nar]".into());
        in_idx += 1;
    }
    if use_music {
        cmd.arg("-i").arg(soundtrack_path.unwrap());
        let mut chain = vec![format!("[{in_idx}:a]aresample=48000")];
        if soundtrack_in > 0.0 || soundtrack_out.is_some() {
            let mut ta = format!("start={soundtrack_in:.3}");
            if let Some(o) = soundtrack_out {
                if o > soundtrack_in {
                    ta.push_str(&format!(":end={o:.3}"));
                }
            }
            chain.push(format!("atrim={ta}"));
            chain.push("asetpts=PTS-STARTPTS".into());
        }
        if soundtrack_fade_in > 0.0 {
            chain.push(format!("afade=t=in:st=0:d={soundtrack_fade_in:.2}"));
        }
        if soundtrack_fade_out > 0.0 && total_dur > soundtrack_fade_out {
            chain.push(format!("afade=t=out:st={:.2}:d={soundtrack_fade_out:.2}", (total_dur - soundtrack_fade_out).max(0.0)));
        }
        chain.push(format!("volume={:.3}", soundtrack_vol.max(0.0)));
        filter_parts.push(format!("{}[a_mus]", chain.join(",")));
        audio_labels.push("[a_mus]".into());
    }

    let v_map = if ov_filters.is_empty() {
        "0:v:0".to_string()
    } else {
        filter_parts.push(format!("[0:v]{}[v_out]", ov_filters.join(",")));
        "[v_out]".to_string()
    };

    let a_map = if audio_mode == "muted" || audio_labels.is_empty() {
        None
    } else if audio_labels.len() == 1 {
        Some(audio_labels[0].clone())
    } else {
        filter_parts.push(format!(
            "{}amix=inputs={}:duration=first:dropout_transition=2:normalize=0[a_out]",
            audio_labels.join(""),
            audio_labels.len()
        ));
        Some("[a_out]".to_string())
    };

    if !filter_parts.is_empty() {
        cmd.args(["-filter_complex", &filter_parts.join(";")]);
    }
    cmd.args(["-map", &v_map]);
    if let Some(am) = a_map {
        cmd.args(["-map", &am, "-c:a", "aac", "-b:a", abr, "-ac", "2", "-ar", "48000"]);
    } else {
        cmd.arg("-an");
    }
    cmd.args([
        "-t", &format!("{total_dur:.3}"),
        "-c:v", "libx264", "-preset", preset, "-crf", crf, "-pix_fmt", "yuv420p",
        "-movflags", "+faststart", "-progress", "pipe:1", "-nostats",
    ])
    .arg(output_path)
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());

    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    let err_handle = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = std::io::Read::read_to_string(&mut BufReader::new(stderr), &mut s);
        s
    });

    for line in BufReader::new(stdout).lines().map_while(Result::ok) {
        if let Some(raw_us) = line.trim().strip_prefix("out_time_us=") {
            if let Ok(us) = raw_us.parse::<f64>() {
                if total_dur > 0.0 {
                    let ratio = ((us / 1_000_000.0) / total_dur).clamp(0.0, 1.0);
                    on_progress(55.0 + ratio * 40.0, "Renderizando MP4 final (H.264 / AAC)");
                }
            }
        }
    }

    let status = child.wait().map_err(|e| e.to_string())?;
    let stderr_str = err_handle.join().unwrap_or_default();
    if !status.success() {
        return Err(format!("Falha na renderização FFmpeg: {}", sanitize_secret_text(&stderr_str, "")));
    }

    on_progress(97.0, "Validando MP4 final com FFprobe");
    let final_info = probe_media(cfg, output_path);
    if !final_info.playable {
        return Err(format!("MP4 final falhou na validação FFprobe: {}", final_info.error));
    }
    on_progress(100.0, "Exportação concluída e validada");
    Ok(final_info)
}

#[cfg(test)]
mod flow_continuity_tests {
    use super::{extract_extension_delta, new_cmd, probe_media, verify_flow_prefix, AppConfig};

    #[test]
    fn verifies_prefix_and_trims_only_the_added_video() {
        let cfg = AppConfig::load();
        let ffmpeg = cfg.ffmpeg_path.as_deref().expect("FFmpeg required for the media regression test");
        let dir = std::env::temp_dir().join(format!("omni-flow-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let old = dir.join("original.mp4");
        let extended = dir.join("extended.mp4");
        let wrong = dir.join("unrelated.mp4");
        let delta = dir.join("delta.mp4");
        let make = |color: &str, duration: u32, path: &std::path::Path| {
            assert!(new_cmd(ffmpeg).args(["-v", "error", "-f", "lavfi", "-i"])
                .arg(format!("color={color}:s=160x90:r=24:d={duration}"))
                .args(["-c:v", "libx264", "-pix_fmt", "yuv420p"])
                .arg(path).status().unwrap().success());
        };
        make("black", 3, &old);
        make("black", 6, &extended);
        make("white", 6, &wrong);
        assert!(verify_flow_prefix(&cfg, &old, &extended, 3.0).is_ok());
        assert!(verify_flow_prefix(&cfg, &old, &wrong, 3.0).is_err());
        assert!(extract_extension_delta(&cfg, &extended, 3.0, &delta).unwrap().1);
        assert!((probe_media(&cfg, &delta).duration_sec - 3.0).abs() < 0.08);
        for file in [old, extended, wrong, delta] { std::fs::remove_file(file).unwrap(); }
        std::fs::remove_dir(dir).unwrap();
    }
}
