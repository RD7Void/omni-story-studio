// rust-panel/src/config.rs
use regex::Regex;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug)]
pub struct AppConfig {
    pub provider: String,
    pub gemini_api_key: String,
    pub omni_model_id: String,
    pub planner_model_id: String,
    pub region: String,
    pub google_cloud_project: String,
    pub google_cloud_location: String,
    pub google_application_credentials: String,
    pub tts_provider: String,
    pub transcription_provider: String,
    pub data_dir: PathBuf,
    pub max_concurrency: usize,
    pub request_timeout_seconds: u64,
    pub max_retries: i64,
    pub allow_demo_mode: bool,
    pub ffmpeg_path: Option<String>,
    pub ffprobe_path: Option<String>,
}

fn load_dotenv_file(path: &Path) {
    if let Ok(content) = fs::read_to_string(path) {
        for raw_line in content.lines() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            if let Some((k, v)) = line.split_once('=') {
                let key = k.trim();
                let val = v.trim().trim_matches('"').trim_matches('\'');
                if !key.is_empty() && env::var_os(key).is_none() {
                    env::set_var(key, val);
                }
            }
        }
    }
}

fn find_in_path(binary: &str) -> Option<String> {
    let paths = env::var_os("PATH")?;
    for dir in env::split_paths(&paths) {
        let candidate = dir.join(binary);
        if candidate.is_file() {
            return Some(candidate.to_string_lossy().to_string());
        }
        #[cfg(windows)]
        {
            let exe_cand = dir.join(format!("{binary}.exe"));
            if exe_cand.is_file() {
                return Some(exe_cand.to_string_lossy().to_string());
            }
        }
    }
    None
}

pub fn resolve_binary(env_var: &str, name: &str) -> Option<String> {
    if let Ok(explicit) = env::var(env_var) {
        let p = PathBuf::from(explicit.trim());
        if p.is_file() {
            return Some(p.to_string_lossy().to_string());
        }
    }
    if let Ok(exe) = env::current_exe() {
        if let Some(dir) = exe.parent() {
            for rel in [
                format!("{name}.exe"),
                format!("binaries\\{name}.exe"),
                name.to_string(),
                format!("binaries/{name}"),
            ] {
                let cand = dir.join(rel);
                if cand.is_file() {
                    return Some(cand.to_string_lossy().to_string());
                }
            }
        }
    }
    if let Some(found) = find_in_path(name) {
        return Some(found);
    }
    #[cfg(windows)]
    {
        if let Some(local) = dirs::data_local_dir() {
            let nexory = local.join("Nexory Cloud").join("binaries").join(format!("{name}.exe"));
            if nexory.is_file() {
                return Some(nexory.to_string_lossy().to_string());
            }
        }
        let c_ffmpeg = PathBuf::from(format!("C:\\ffmpeg\\bin\\{name}.exe"));
        if c_ffmpeg.is_file() {
            return Some(c_ffmpeg.to_string_lossy().to_string());
        }
    }
    None
}

impl AppConfig {
    pub fn load() -> Self {
        if let Ok(exe) = env::current_exe() {
            if let Some(parent) = exe.parent() {
                load_dotenv_file(&parent.join(".env"));
            }
        }
        if let Ok(cwd) = env::current_dir() {
            load_dotenv_file(&cwd.join(".env"));
        }
        let default_data = dirs::data_local_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("OmniStoryStudio");
        load_dotenv_file(&default_data.join(".env"));

        let data_dir = env::var("OMNI_DATA_DIR")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from)
            .unwrap_or(default_data);

        let _ = fs::create_dir_all(data_dir.join("projects"));

        let cfg = Self {
            provider: env::var("OMNI_PROVIDER")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "gemini_api".to_string()),
            gemini_api_key: env::var("GEMINI_API_KEY").unwrap_or_default().trim().to_string(),
            omni_model_id: env::var("OMNI_MODEL_ID")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "gemini-omni-1.2-flash".to_string()),
            planner_model_id: env::var("OMNI_PLANNER_MODEL_ID")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "gemini-2.5-flash".to_string()),
            region: env::var("OMNI_REGION")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "BR".to_string())
                .to_uppercase(),
            google_cloud_project: env::var("GOOGLE_CLOUD_PROJECT").unwrap_or_default().trim().to_string(),
            google_cloud_location: env::var("GOOGLE_CLOUD_LOCATION")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "us-central1".to_string()),
            google_application_credentials: env::var("GOOGLE_APPLICATION_CREDENTIALS")
                .unwrap_or_default()
                .trim()
                .to_string(),
            tts_provider: env::var("OMNI_TTS_PROVIDER").unwrap_or_default().trim().to_string(),
            transcription_provider: env::var("OMNI_TRANSCRIPTION_PROVIDER")
                .unwrap_or_default()
                .trim()
                .to_string(),
            data_dir,
            max_concurrency: env::var("OMNI_MAX_CONCURRENCY")
                .ok()
                .and_then(|s| s.parse::<usize>().ok())
                .unwrap_or(2)
                .clamp(1, 8),
            request_timeout_seconds: env::var("OMNI_REQUEST_TIMEOUT_SECONDS")
                .ok()
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(600)
                .clamp(30, 3600),
            max_retries: env::var("OMNI_MAX_RETRIES")
                .ok()
                .and_then(|s| s.parse::<i64>().ok())
                .unwrap_or(3)
                .clamp(0, 10),
            allow_demo_mode: env::var("OMNI_ALLOW_DEMO_MODE")
                .map(|v| matches!(v.trim().to_lowercase().as_str(), "1" | "true" | "yes" | "on" | "sim"))
                .unwrap_or(true),
            ffmpeg_path: resolve_binary("FFMPEG_PATH", "ffmpeg"),
            ffprobe_path: resolve_binary("FFPROBE_PATH", "ffprobe"),
        };
        cfg
    }

    pub fn db_path(&self) -> PathBuf {
        self.data_dir.join("omni_story_studio.db")
    }

    pub fn projects_dir(&self) -> PathBuf {
        self.data_dir.join("projects")
    }

    pub fn masked_api_key(&self) -> Option<String> {
        let k = self.gemini_api_key.trim();
        if k.is_empty() {
            return None;
        }
        if k.len() <= 8 {
            return Some("****".to_string());
        }
        Some(format!("{}...{}", &k[..4], &k[k.len() - 4..]))
    }
}

pub fn sanitize_secret_text(input: &str, active_key: &str) -> String {
    if input.is_empty() {
        return String::new();
    }
    let mut s = input.to_string();
    if active_key.len() >= 8 {
        s = s.replace(active_key, "[CHAVE_OCULTADA]");
    }
    if let Ok(re) = Regex::new(r"AIza[0-9A-Za-z_\-]{20,}") {
        s = re.replace_all(&s, "[CHAVE_OCULTADA]").to_string();
    }
    if let Ok(re) = Regex::new(r"AQ\.[0-9A-Za-z_\-]{16,}") {
        s = re.replace_all(&s, "[CHAVE_OCULTADA]").to_string();
    }
    if let Ok(re) = Regex::new(r"ya29\.[0-9A-Za-z_\-]+") {
        s = re.replace_all(&s, "[TOKEN_OCULTADO]").to_string();
    }
    if let Ok(re) = Regex::new(r"(?i)Bearer\s+[A-Za-z0-9_\-\.]+") {
        s = re.replace_all(&s, "Bearer [TOKEN_OCULTADO]").to_string();
    }
    if let Ok(re) = Regex::new(r"([?&](?:key|api_key|apiKey|access_token|auth|signature)=)[^&\s\x22'<>()]+") {
        s = re.replace_all(&s, "${1}[OCULTADO]").to_string();
    }
    let collapsed = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.len() > 600 {
        format!("{}...", &collapsed[..597])
    } else {
        collapsed
    }
}
