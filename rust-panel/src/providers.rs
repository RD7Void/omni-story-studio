// rust-panel/src/providers.rs
use crate::config::{sanitize_secret_text, AppConfig};
use crate::media::generate_synthetic_demo_clip;
use reqwest::Client;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Duration;

const EEA_REGIONS: &[&str] = &[
    "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU",
    "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES",
    "SE", "IS", "LI", "NO", "CH", "UK", "GB", "EU", "EEA",
];

#[derive(Clone, Debug)]
pub struct ProviderError {
    pub message: String,
    pub retryable: bool,
}

pub struct GenerationRequest {
    pub project_id: String,
    pub flow_asset: String,
    pub flow_prior_duration: f64,
    pub scene_index: i64,
    pub scene_title: String,
    pub prompt: String,
    pub model_id: String,
    pub aspect_ratio: String,
    pub resolution: String,
    pub duration_sec: i64,
    pub output_path: PathBuf,
    pub operation_mode: String,
    pub previous_interaction_id: Option<String>,
    pub source_video_path: Option<PathBuf>,
    pub reference_video_paths: Vec<PathBuf>,
    pub reference_image_paths: Vec<PathBuf>,
    pub first_frame_path: Option<PathBuf>,
    pub strip_audio: bool,
    pub timeout_seconds: u64,
}

pub struct GenerationResult {
    pub output_path: PathBuf,
    pub provider_id: String,
    pub model_id: String,
    pub operation_mode: String,
    pub interaction_id: Option<String>,
    pub includes_prior_segment: bool,
    pub continuity_notice: String,
}

pub fn provider_status_json(cfg: &AppConfig, provider_id: &str) -> Value {
    match provider_id {
        "flow_chrome" => json!({
            "provider_id": "flow_chrome",
            "display_name": "Google Flow no Chrome",
            "state": "pronto",
            "configured": crate::flow::script().is_some(),
            "is_demo": false,
            "active_model_id": "flow-agent",
            "summary": "Use a sessão do Flow no Chrome e aprove os créditos quando solicitado.",
            "capabilities": {
                "supports_reference_images": true, "max_reference_images": 6,
                "supported_resolutions": ["360p", "720p"],
                "supported_aspect_ratios": ["16:9", "9:16"]
            }
        }),
        "google_cloud" => {
            let has_proj = !cfg.google_cloud_project.is_empty();
            let creds_ok = !cfg.google_application_credentials.is_empty()
                && Path::new(&cfg.google_application_credentials).is_file();
            let configured = has_proj && creds_ok;
            json!({
                "provider_id": "google_cloud",
                "display_name": "Google Cloud / Gemini Enterprise Agent Platform",
                "state": if configured { "pronto" } else { "configuracao_necessaria" },
                "configured": configured,
                "is_demo": false,
                "active_model_id": cfg.omni_model_id,
                "summary": if configured {
                    format!("Credenciais Google Cloud detectadas para '{}' ({}).", cfg.google_cloud_project, cfg.google_cloud_location)
                } else {
                    "Configuração necessária: defina GOOGLE_CLOUD_PROJECT e GOOGLE_APPLICATION_CREDENTIALS ou use a integração principal 'gemini_api'.".to_string()
                },
                "setup_instructions": [
                    "1. Configure GOOGLE_CLOUD_PROJECT e GOOGLE_CLOUD_LOCATION no .env.",
                    "2. Aponte GOOGLE_APPLICATION_CREDENTIALS para o JSON de Service Account.",
                    "3. A integração principal recomendada é 'gemini_api' com GEMINI_API_KEY."
                ],
                "checks": { "google_cloud_project": cfg.google_cloud_project, "google_cloud_location": cfg.google_cloud_location },
                "capabilities": {
                    "provider_id": "google_cloud",
                    "display_name": "Google Cloud / Gemini Enterprise Agent Platform",
                    "is_demo": false,
                    "official_api_type": "Google Cloud / Vertex AI",
                    "default_model_id": cfg.omni_model_id,
                    "supported_aspect_ratios": ["16:9", "9:16"],
                    "supported_resolutions": ["720p", "1080p"],
                    "min_scene_duration_sec": 4,
                    "max_scene_duration_sec": 10,
                    "default_scene_duration_sec": 10,
                    "supports_extension": true,
                    "extension_min_sec": 4,
                    "extension_max_sec": 10,
                    "extension_context_window_sec": 10,
                    "max_sequence_cumulative_sec": 30,
                    "supports_previous_interaction_id": false,
                    "supports_reference_images": true,
                    "max_reference_images": 3,
                    "supports_reference_images_on_extension": false,
                    "supports_reference_videos": false,
                    "max_reference_videos_short": 0,
                    "max_reference_videos_long": 0,
                    "supports_reference_videos_on_extension": false,
                    "supports_first_frame_fallback": true,
                    "supports_generated_audio": true,
                    "supports_remote_cancel": false,
                    "max_upload_video_duration_sec": 10,
                    "regional_restrictions_note": "Disponibilidade sujeita à região GCP e permissões IAM do projeto.",
                    "pricing_url": "https://cloud.google.com/vertex-ai/generative-ai/pricing",
                    "docs_url": "https://cloud.google.com/vertex-ai/generative-ai/docs",
                    "limitations": [
                        "Limites e parâmetros independentes da Gemini API.",
                        "Disponibilidade depende da liberação do modelo na região GCP."
                    ]
                }
            })
        }
        "demo_local" => {
            json!({
                "provider_id": "demo_local",
                "display_name": "MODO DEMONSTRAÇÃO LOCAL (FFmpeg — NÃO É GOOGLE)",
                "state": if cfg.allow_demo_mode { "demonstracao_local" } else { "indisponivel" },
                "configured": cfg.allow_demo_mode,
                "is_demo": true,
                "active_model_id": "demo-local-ffmpeg",
                "summary": "MODO DEMONSTRAÇÃO LOCAL ATIVO — gera clipes sintéticos via FFmpeg para testar fila, linha do tempo e exportação MP4 sem credenciais Google.",
                "setup_instructions": [
                    "Apenas demonstração local. Para geração real, selecione 'gemini_api' e configure GEMINI_API_KEY."
                ],
                "checks": { "is_demo": true },
                "capabilities": {
                    "provider_id": "demo_local",
                    "display_name": "MODO DEMONSTRAÇÃO LOCAL (FFmpeg — NÃO É GOOGLE)",
                    "is_demo": true,
                    "official_api_type": "Demonstração local sintética (sem chamadas ao Google)",
                    "default_model_id": "demo-local-ffmpeg",
                    "supported_aspect_ratios": ["16:9", "9:16"],
                    "supported_resolutions": ["360p", "720p", "1080p"],
                    "min_scene_duration_sec": 3,
                    "max_scene_duration_sec": 15,
                    "default_scene_duration_sec": 10,
                    "supports_extension": true,
                    "extension_min_sec": 3,
                    "extension_max_sec": 10,
                    "extension_context_window_sec": 10,
                    "max_sequence_cumulative_sec": 30,
                    "supports_previous_interaction_id": true,
                    "supports_reference_images": true,
                    "max_reference_images": 6,
                    "supports_reference_images_on_extension": true,
                    "supports_reference_videos": true,
                    "max_reference_videos_short": 3,
                    "max_reference_videos_long": 1,
                    "supports_reference_videos_on_extension": false,
                    "supports_first_frame_fallback": true,
                    "supports_generated_audio": true,
                    "supports_remote_cancel": true,
                    "max_upload_video_duration_sec": 15,
                    "regional_restrictions_note": "Execução 100% local via FFmpeg.",
                    "pricing_url": "https://ai.google.dev/gemini-api/docs/pricing",
                    "docs_url": "https://aistudio.google.com/docs/omni.md",
                    "limitations": [
                        "MODO DEMONSTRAÇÃO: gera vídeos sintéticos locais com FFmpeg, não usa Gemini Omni Flash."
                    ]
                }
            })
        }
        _ => {
            let configured = !cfg.gemini_api_key.is_empty();
            let reg_warn = EEA_REGIONS.contains(&cfg.region.as_str());
            json!({
                "provider_id": "gemini_api",
                "display_name": "Gemini API (Interactions API + Files API)",
                "state": if configured { "pronto" } else { "configuracao_necessaria" },
                "configured": configured,
                "is_demo": false,
                "active_model_id": cfg.omni_model_id,
                "summary": if configured {
                    format!("Configurado para Gemini API com modelo '{}'.{}", cfg.omni_model_id, if reg_warn { " Atenção: região possui restrição para envio de vídeos." } else { "" })
                } else {
                    "Configuração necessária: GEMINI_API_KEY não configurada no servidor. A geração real está bloqueada até que uma chave oficial seja fornecida.".to_string()
                },
                "setup_instructions": [
                    "1. Obtenha sua chave oficial no Google AI Studio (https://aistudio.google.com/apikey).",
                    "2. Confirme faturamento, cotas e disponibilidade do modelo gemini-omni-1.2-flash para sua conta e região.",
                    "3. Informe GEMINI_API_KEY na aba Configurações ou no arquivo .env."
                ],
                "checks": {
                    "credentials_present": configured,
                    "api_key_masked": cfg.masked_api_key(),
                    "model_id": cfg.omni_model_id,
                    "region": cfg.region,
                    "video_upload_region_warning": reg_warn
                },
                "capabilities": {
                    "provider_id": "gemini_api",
                    "display_name": "Gemini API (Interactions API + Files API)",
                    "is_demo": false,
                    "official_api_type": "Gemini API — Interactions API + Files API",
                    "default_model_id": cfg.omni_model_id,
                    "supported_aspect_ratios": ["16:9", "9:16"],
                    "supported_resolutions": ["360p", "720p", "1080p", "4k"],
                    "min_scene_duration_sec": 3,
                    "max_scene_duration_sec": 15,
                    "default_scene_duration_sec": 10,
                    "supports_extension": true,
                    "extension_min_sec": 3,
                    "extension_max_sec": 10,
                    "extension_context_window_sec": 10,
                    "max_sequence_cumulative_sec": 30,
                    "supports_previous_interaction_id": true,
                    "supports_reference_images": true,
                    "max_reference_images": 6,
                    "supports_reference_images_on_extension": true,
                    "supports_reference_videos": true,
                    "max_reference_videos_short": 3,
                    "max_reference_videos_long": 1,
                    "supports_reference_videos_on_extension": false,
                    "supports_first_frame_fallback": true,
                    "supports_generated_audio": true,
                    "supports_remote_cancel": false,
                    "max_upload_video_duration_sec": 15,
                    "regional_restrictions_note": "Envio de vídeos para edição, extensão ou vídeo de referência NÃO está disponível no EEE, Suíça, Reino Unido e alguns estados dos EUA.",
                    "pricing_url": "https://ai.google.dev/gemini-api/docs/pricing",
                    "docs_url": "https://aistudio.google.com/docs/omni.md",
                    "limitations": [
                        "Aplicação externa ao Google Flow: não acessa projetos internos do Google Flow.",
                        "Extensões suportam 3s–10s por turno até o limite acumulado de 30s por sequência.",
                        "A continuidade é probabilística e não garante personagens ou cenários idênticos.",
                        "Vídeos de referência (R2V) funcionam apenas em novas gerações, nunca em extensões.",
                        "Solicitações já enviadas à Interactions API não suportam cancelamento remoto garantido."
                    ]
                }
            })
        }
    }
}

pub fn all_provider_statuses(cfg: &AppConfig) -> Vec<Value> {
    vec![
        provider_status_json(cfg, "flow_chrome"),
        provider_status_json(cfg, "gemini_api"),
        provider_status_json(cfg, "google_cloud"),
        provider_status_json(cfg, "demo_local"),
    ]
}

async fn upload_gemini_file(client: &Client, api_key: &str, path: &Path, mime: &str) -> Result<(String, String), ProviderError> {
    let bytes = std::fs::read(path).map_err(|e| ProviderError {
        message: format!("Falha ao ler arquivo local '{}': {e}", path.display()),
        retryable: false,
    })?;
    let url = format!(
        "https://generativelanguage.googleapis.com/upload/v1beta/files?uploadType=media&key={}",
        api_key
    );
    let resp = client
        .post(&url)
        .header("Content-Type", mime)
        .body(bytes)
        .send()
        .await
        .map_err(|e| ProviderError {
            message: sanitize_secret_text(&format!("Erro de rede no upload Files API: {e}"), api_key),
            retryable: true,
        })?;

    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        let txt = resp.text().await.unwrap_or_default();
        return Err(ProviderError {
            message: sanitize_secret_text(&format!("Files API erro {code}: {txt}"), api_key),
            retryable: matches!(code, 429 | 500 | 502 | 503 | 504),
        });
    }

    let body: Value = resp.json().await.map_err(|e| ProviderError {
        message: format!("Resposta JSON inválida da Files API: {e}"),
        retryable: true,
    })?;
    let file_obj = &body["file"];
    let name = file_obj["name"].as_str().unwrap_or_default().to_string();
    let mut uri = file_obj["uri"].as_str().unwrap_or_default().to_string();
    let mut state = file_obj["state"].as_str().unwrap_or("ACTIVE").to_uppercase();

    for _ in 0..60 {
        if state != "PROCESSING" && state != "STATE_UNSPECIFIED" {
            break;
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
        let poll_url = format!("https://generativelanguage.googleapis.com/v1beta/{}?key={}", name, api_key);
        if let Ok(pr) = client.get(&poll_url).send().await {
            if let Ok(pv) = pr.json::<Value>().await {
                state = pv["state"].as_str().unwrap_or("ACTIVE").to_uppercase();
                if let Some(u) = pv["uri"].as_str() {
                    uri = u.to_string();
                }
            }
        }
    }
    if uri.is_empty() {
        return Err(ProviderError {
            message: "Files API não retornou URI ativa para o arquivo.".into(),
            retryable: true,
        });
    }
    Ok((uri, mime.to_string()))
}

pub async fn execute_generation(
    cfg: &AppConfig,
    provider_id: &str,
    req: GenerationRequest,
) -> Result<GenerationResult, ProviderError> {
    if provider_id == "flow_chrome" {
        if !matches!(req.aspect_ratio.as_str(), "16:9" | "9:16") || !matches!(req.resolution.as_str(), "360p" | "720p") {
            return Err(ProviderError {
                message: "O download original do Flow aceita 360p ou 720p, em 16:9 ou 9:16. Escolha esses valores antes de gerar.".into(),
                retryable: false,
            });
        }
        let extending = req.operation_mode == "flow_extend";
        let mut source = req.previous_interaction_id.clone();
        let mut previous = req.source_video_path.clone();
        let mut prior_duration = req.flow_prior_duration;
        let pieces = if extending && req.duration_sec > 10 {
            vec![req.duration_sec / 2, req.duration_sec - req.duration_sec / 2]
        } else {
            vec![req.duration_sec]
        };
        let fail = |message: String| ProviderError { message, retryable: false };
        let mut final_asset = None;
        let expected = crate::media::resolution_dims(&req.aspect_ratio, &req.resolution);
        for (index, seconds) in pieces.iter().enumerate() {
            let asset = format!("{}-{}", req.flow_asset, index + 1);
            let raw = req.output_path.with_extension(format!("flow-{}.mp4", index + 1));
            if !raw.is_file() {
                crate::flow::request(json!({
                    "command": "generate", "project": req.project_id, "index": req.scene_index,
                    "prompt": if pieces.len() == 1 { req.prompt.clone() } else {
                        format!("Parte {} de {} da mesma cena. {}", index + 1, pieces.len(), req.prompt)
                    },
                    "duration": seconds, "aspect": req.aspect_ratio, "resolution": req.resolution,
                    "references": req.reference_image_paths, "asset": asset, "source": source, "prior": prior_duration,
                    "output": raw, "status": cfg.projects_dir().join(&req.project_id).join("flow-credits.json"),
                    "timeout": req.timeout_seconds.clamp(180, 900)
                })).await.map_err(fail)?;
            }
            let info = crate::media::probe_media(cfg, &raw);
            let expected_duration = prior_duration + *seconds as f64;
            if !info.playable || (info.width, info.height) != expected || (info.duration_sec - expected_duration).abs() > 0.55 {
                return Err(fail(format!(
                    "O Flow retornou {:.2}s em {}×{}. Esperado: {:.2}s em {}×{}. O clipe ficou salvo para conferência.",
                    info.duration_sec, info.width, info.height, expected_duration, expected.0, expected.1)));
            }
            if let Some(original) = previous.as_ref().filter(|_| extending) {
                crate::media::verify_flow_prefix(cfg, original, &raw, prior_duration).map_err(fail)?;
            }
            prior_duration = info.duration_sec;
            previous = Some(raw);
            source = Some(asset.clone());
            final_asset = Some(asset);
        }
        let raw = previous.ok_or_else(|| fail("Nenhum clipe do Flow recebido.".into()))?;
        if extending {
            let (_, cut, _) = crate::media::extract_extension_delta(cfg, &raw, req.flow_prior_duration, &req.output_path)
                .map_err(fail)?;
            let delta = crate::media::probe_media(cfg, &req.output_path);
            if !cut || !delta.playable || (delta.duration_sec - req.duration_sec as f64).abs() > 0.55 {
                return Err(fail("A extensão foi preservada, mas o recorte do trecho novo não passou na validação.".into()));
            }
        } else {
            std::fs::copy(&raw, &req.output_path).map_err(|e| fail(e.to_string()))?;
        }
        return Ok(GenerationResult {
            output_path: req.output_path, provider_id: provider_id.into(), model_id: "flow-agent".into(),
            operation_mode: req.operation_mode, interaction_id: final_asset, includes_prior_segment: false,
            continuity_notice: if extending { "Extensão do clipe anterior. Só o trecho novo entra na montagem.".into() }
                else { "Clipe original gerado no Flow.".into() },
        });
    }
    if provider_id == "demo_local" {
        if !cfg.allow_demo_mode {
            return Err(ProviderError {
                message: "Modo demonstração local desabilitado.".into(),
                retryable: false,
            });
        }
        tokio::time::sleep(Duration::from_millis(120)).await;
        let out = generate_synthetic_demo_clip(
            cfg,
            &req.output_path,
            req.duration_sec.clamp(3, 15),
            &req.aspect_ratio,
            &req.resolution,
            req.scene_index,
            &req.scene_title,
            !req.strip_audio,
        )
        .map_err(|e| ProviderError { message: e, retryable: false })?;
        return Ok(GenerationResult {
            output_path: out,
            provider_id: "demo_local".into(),
            model_id: "demo-local-ffmpeg".into(),
            operation_mode: format!("demo:{}", req.operation_mode),
            interaction_id: Some(format!("demo_int_{}", req.scene_index)),
            includes_prior_segment: false,
            continuity_notice: "MODO DEMONSTRAÇÃO LOCAL: clipe sintético gerado via FFmpeg (não é Google).".into(),
        });
    }

    if provider_id == "google_cloud" {
        return Err(ProviderError {
            message: "Integração principal configurada para Gemini API (Interactions API). Selecione 'gemini_api' com GEMINI_API_KEY para executar gemini-omni-1.2-flash.".into(),
            retryable: false,
        });
    }

    if cfg.gemini_api_key.is_empty() {
        return Err(ProviderError {
            message: "Configuração necessária: defina GEMINI_API_KEY antes de gerar cenas reais.".into(),
            retryable: false,
        });
    }

    let client = Client::builder()
        .timeout(Duration::from_secs(req.timeout_seconds.max(60)))
        .build()
        .map_err(|e| ProviderError { message: e.to_string(), retryable: false })?;

    let mut input_parts: Vec<Value> = Vec::new();
    let mut prompt_text = req.prompt.trim().to_string();

    if req.operation_mode == "first_frame_fallback" {
        if let Some(ff) = &req.first_frame_path {
            let (u, m) = upload_gemini_file(&client, &cfg.gemini_api_key, ff, "image/png").await?;
            input_parts.push(json!({"type": "image", "uri": u, "mime_type": m}));
            prompt_text = format!("Use the first image as the starting frame. {prompt_text}");
        }
    }
    for img in req.reference_image_paths.iter().take(6) {
        let mime = if img.to_string_lossy().to_lowercase().ends_with(".jpg") || img.to_string_lossy().to_lowercase().ends_with(".jpeg") {
            "image/jpeg"
        } else {
            "image/png"
        };
        let (u, m) = upload_gemini_file(&client, &cfg.gemini_api_key, img, mime).await?;
        input_parts.push(json!({"type": "image", "uri": u, "mime_type": m}));
    }
    if req.operation_mode == "extend_upload" {
        if let Some(sv) = &req.source_video_path {
            let (u, m) = upload_gemini_file(&client, &cfg.gemini_api_key, sv, "video/mp4").await?;
            input_parts.push(json!({"type": "video", "uri": u, "mime_type": m}));
            prompt_text = format!("Extend this video seamlessly. {prompt_text}");
        }
    }
    if req.operation_mode == "reference_video" {
        for rv in req.reference_video_paths.iter().take(3) {
            let (u, m) = upload_gemini_file(&client, &cfg.gemini_api_key, rv, "video/mp4").await?;
            input_parts.push(json!({"type": "video", "uri": u, "mime_type": m}));
        }
    }
    if req.operation_mode == "extend_interaction" {
        prompt_text = format!("Extend this video seamlessly. {prompt_text}");
    }
    input_parts.push(json!({"type": "text", "text": prompt_text}));

    let mut body = json!({
        "model": req.model_id,
        "input": input_parts,
        "response_format": {
            "type": "video",
            "delivery": "uri",
            "aspect_ratio": req.aspect_ratio,
            "duration": format!("{}s", req.duration_sec.clamp(3, 15)),
            "resolution": req.resolution,
        }
    });
    if req.operation_mode == "extend_interaction" {
        if let Some(pid) = &req.previous_interaction_id {
            body["previous_interaction_id"] = Value::String(pid.clone());
        }
    }

    let url = format!(
        "https://generativelanguage.googleapis.com/v1beta/interactions?key={}",
        cfg.gemini_api_key
    );
    let resp = client.post(&url).json(&body).send().await.map_err(|e| ProviderError {
        message: sanitize_secret_text(&format!("Erro de conexão com Gemini Interactions API: {e}"), &cfg.gemini_api_key),
        retryable: true,
    })?;

    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        let txt = resp.text().await.unwrap_or_default();
        let lower = txt.to_lowercase();
        if code == 429 && (lower.contains("free tier") || lower.contains("limit: 0")) {
            return Err(ProviderError {
                message: "Cota 0 no plano gratuito (Free Tier) para gemini-omni-1.2-flash. O Google exige faturamento ativo (Paid Tier) no Google AI Studio (https://ai.dev/rate-limit) para gerar vídeos reais. Para testar o app agora sem cobrança, troque o provedor para 'MODO DEMONSTRAÇÃO LOCAL' em Configurações.".into(),
                retryable: false,
            });
        }
        return Err(ProviderError {
            message: sanitize_secret_text(&format!("Gemini API erro HTTP {code}: {txt}"), &cfg.gemini_api_key),
            retryable: matches!(code, 429 | 500 | 502 | 503 | 504),
        });
    }

    let j: Value = resp.json().await.map_err(|e| ProviderError {
        message: format!("Resposta JSON inválida da Interactions API: {e}"),
        retryable: false,
    })?;

    let interaction_id = j["id"].as_str().map(String::from);
    let video_uri = j["output_video"]["uri"]
        .as_str()
        .or_else(|| {
            j["outputs"]
                .as_array()
                .and_then(|arr| arr.iter().find_map(|o| o["uri"].as_str()))
        })
        .map(String::from);

    let Some(uri) = video_uri else {
        return Err(ProviderError {
            message: "A Gemini API concluiu sem retornar vídeo. Verifique restrições regionais (EEE/Reino Unido/Suíça) ou política de conteúdo.".into(),
            retryable: false,
        });
    };

    let dl_url = if uri.contains('?') {
        format!("{uri}&alt=media&key={}", cfg.gemini_api_key)
    } else {
        format!("{uri}?alt=media&key={}", cfg.gemini_api_key)
    };
    let dl = client.get(&dl_url).send().await.map_err(|e| ProviderError {
        message: sanitize_secret_text(&format!("Erro ao baixar vídeo gerado: {e}"), &cfg.gemini_api_key),
        retryable: true,
    })?;
    let bytes = dl.bytes().await.map_err(|e| ProviderError {
        message: format!("Erro ao ler bytes do vídeo: {e}"),
        retryable: true,
    })?;
    if let Some(p) = req.output_path.parent() {
        let _ = std::fs::create_dir_all(p);
    }
    std::fs::write(&req.output_path, &bytes).map_err(|e| ProviderError {
        message: format!("Falha ao salvar vídeo em disco: {e}"),
        retryable: false,
    })?;

    Ok(GenerationResult {
        output_path: req.output_path,
        provider_id: "gemini_api".into(),
        model_id: req.model_id,
        operation_mode: req.operation_mode.clone(),
        interaction_id,
        includes_prior_segment: matches!(req.operation_mode.as_str(), "extend_interaction" | "extend_upload"),
        continuity_notice: "Continuidade probabilística: o modelo preserva contexto visual, sem garantia de personagens ou cenários 100% idênticos.".into(),
    })
}
