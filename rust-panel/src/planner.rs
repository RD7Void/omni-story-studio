// rust-panel/src/planner.rs
use crate::config::{sanitize_secret_text, AppConfig};
use regex::Regex;
use reqwest::Client;
use serde_json::{json, Value};
use std::time::Duration;

#[derive(Clone, Debug)]
pub struct PlannedScene {
    pub title: String,
    pub script_excerpt: String,
    pub visual_description: String,
    pub environment_characters: String,
    pub camera_framing: String,
    pub lighting_style: String,
    pub dialogue_audio: String,
    pub continuity_state: String,
    pub prompt: String,
    pub planned_duration_sec: i64,
    pub continuation_mode: String,
}

#[derive(Clone, Debug)]
pub struct AutoPlanResult {
    pub scenes: Vec<PlannedScene>,
    pub detected_aspect_ratio: Option<String>,
    pub detected_resolution: Option<String>,
    pub final_screen_text: Option<String>,
    pub note: String,
}

fn style_desc(style: &str, custom: &str) -> String {
    if style == "personalizado" && !custom.trim().is_empty() {
        return custom.trim().to_string();
    }
    match style {
        "realista" => "estilo fotorrealista, câmera natural, texturas autênticas, iluminação realista".into(),
        "animacao" => "estilo animação estilizada de alta qualidade, traço consistente, cores expressivas".into(),
        "documentario" => "estilo documentário observacional, câmera na mão sutil, luz ambiente realista".into(),
        _ => "estilo cinematográfico, lente anamórfica, profundidade de campo natural, composição de cinema".into(),
    }
}

fn extract_global_hints(text: &str) -> (Option<String>, Option<String>, Option<i64>, Option<String>) {
    let lower = text.to_lowercase();
    let aspect = if lower.contains("9:16") || lower.contains("vertical") || lower.contains("reels") || lower.contains("tiktok") || lower.contains("shorts") {
        Some("9:16".to_string())
    } else if lower.contains("16:9") || lower.contains("horizontal") || lower.contains("widescreen") {
        Some("16:9".to_string())
    } else {
        None
    };

    let resolution = if lower.contains("4k") {
        Some("4k".to_string())
    } else if lower.contains("1080p") || lower.contains("full hd") {
        Some("1080p".to_string())
    } else if lower.contains("720p") {
        Some("720p".to_string())
    } else if lower.contains("360p") {
        Some("360p".to_string())
    } else {
        None
    };

    // Detecta "cenas de 8 segundos" ou "duração de 8s"
    let scene_dur = Regex::new(r"(?i)cenas?\s+de\s+(\d{1,2})\s*(?:s|seg|segundos)")
        .ok()
        .and_then(|re| re.captures(text))
        .and_then(|c| c.get(1))
        .and_then(|m| m.as_str().parse::<i64>().ok())
        .map(|d| d.clamp(3, 15));

    // Detecta "Texto final na tela: ..."
    let final_text = Regex::new(r#"(?is)texto\s+final(?:\s+na\s+tela)?\s*:\s*["“”']?([^\n"“”']{3,200})["“”']?"#)
        .ok()
        .and_then(|re| re.captures(text))
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().trim().to_string())
        .filter(|s| !s.is_empty());

    (aspect, resolution, scene_dur, final_text)
}

fn extract_scene_duration_from_header(header: &str, default_dur: i64) -> i64 {
    // Ex: "CENA 1 — 0 a 8 segundos" ou "CENA 2 — 8 a 16 segundos"
    if let Ok(re) = Regex::new(r"(?i)(\d{1,3})\s*(?:a|-|–|—)\s*(\d{1,3})\s*(?:s|seg|segundos)") {
        if let Some(cap) = re.captures(header) {
            if let (Ok(a), Ok(b)) = (cap[1].parse::<i64>(), cap[2].parse::<i64>()) {
                if b > a && (b - a) <= 15 && (b - a) >= 3 {
                    return b - a;
                }
            }
        }
    }
    default_dur
}

fn split_segments_smart(script: &str, target_total_sec: Option<i64>, default_dur: i64) -> (String, String, Vec<(String, String, i64)>) {
    let text = script.replace("\r\n", "\n").trim().to_string();
    if text.is_empty() {
        return (String::new(), String::new(), Vec::new());
    }

    // Aceita roteiro estruturado sem enviar o conteúdo a um serviço de IA.
    if let Ok(mut document) = serde_json::from_str::<Value>(&text) {
        if let Some(scenes) = document.get_mut("cenas").and_then(Value::as_array_mut) {
            let mut segments = Vec::new();
            for (index, scene) in scenes.iter().enumerate() {
                let Some(prompt) = scene.get("prompt").and_then(Value::as_str).map(str::trim).filter(|p| !p.is_empty()) else {
                    return (String::new(), String::new(), Vec::new());
                };
                let duration = scene.get("duracao_segundos").and_then(Value::as_i64).unwrap_or(default_dur).clamp(3, 15);
                segments.push((format!("Cena {}", index + 1), prompt.to_string(), duration));
            }
            if !segments.is_empty() {
                if let Some(obj) = document.as_object_mut() { obj.remove("cenas"); }
                return (document.to_string(), String::new(), segments);
            }
        }
    }

    // Remove eventual bloco "Texto final na tela:" / "Instruções adicionais:" do corpo da última cena e guarda como contexto global
    let footer_re = Regex::new(r"(?im)^(?:texto\s+final(?:\s+na\s+tela)?|instru[çc][õo]es\s+adicionais)\s*:").unwrap();
    let (main_body, footer_ctx) = if let Some(m) = footer_re.find(&text) {
        (text[..m.start()].trim().to_string(), text[m.start()..].trim().to_string())
    } else {
        (text.clone(), String::new())
    };

    let header_re = Regex::new(
        r"(?im)^(?:#{1,3}[ \t]+.+|(?:CENA|SCENE)[ \t]*\d+[:.\-—– \t]*[^\n]*|(?:INT\.|EXT\.|INT/EXT\.)[ \t]+[^\n]+)$",
    )
    .unwrap();
    let matches: Vec<_> = header_re.find_iter(&main_body).collect();

    if !matches.is_empty() {
        let preamble = main_body[..matches[0].start()].trim().to_string();
        let mut segs = Vec::new();
        for (i, m) in matches.iter().enumerate() {
            let title_raw = m.as_str().trim_start_matches('#').trim();
            let start = m.end();
            let end = if i + 1 < matches.len() { matches[i + 1].start() } else { main_body.len() };
            let body = main_body[start..end].trim();
            let final_body = if body.is_empty() { title_raw } else { body };
            let dur = extract_scene_duration_from_header(title_raw, default_dur);
            let title = if title_raw.is_empty() {
                format!("Cena {}", segs.len() + 1)
            } else {
                title_raw.chars().take(120).collect()
            };
            segs.push((title, final_body.to_string(), dur));
        }
        return (preamble, footer_ctx, segs);
    }

    // Sem cabeçalhos explícitos: se o usuário definiu duração total (ex: 40s com cenas de 8s -> 5 cenas),
    // divide o texto ou cria a progressão de N cenas automaticamente!
    let desired_count = target_total_sec
        .map(|tot| ((tot as f64) / (default_dur.max(3) as f64)).ceil() as usize)
        .unwrap_or(1)
        .clamp(1, 20);

    let sep_re = Regex::new(r"\n[ \t]*(?:---+|\*\*\*+)[ \t]*\n|\n{2,}").unwrap();
    let blocks: Vec<String> = sep_re
        .split(&main_body)
        .map(|b| b.trim().to_string())
        .filter(|b| !b.is_empty())
        .collect();

    if blocks.len() >= desired_count && blocks.len() > 1 {
        let segs = blocks
            .into_iter()
            .enumerate()
            .map(|(i, b)| {
                let first = b.lines().next().unwrap_or("").trim();
                let short: String = first.chars().take(54).collect();
                (format!("Cena {} — {}", i + 1, short), b, default_dur)
            })
            .collect();
        return (String::new(), footer_ctx, segs);
    }

    if desired_count > 1 {
        let mut segs = Vec::new();
        for i in 0..desired_count {
            let phase = if i == 0 {
                "Abertura e ambientação inicial"
            } else if i + 1 == desired_count {
                "Clímax e encerramento visual"
            } else {
                "Desenvolvimento contínuo da ação"
            };
            segs.push((
                format!("Cena {} ({}s–{}s) — {}", i + 1, i as i64 * default_dur, (i as i64 + 1) * default_dur, phase),
                format!("[Parte {}/{} — {}] {}", i + 1, desired_count, phase, main_body),
                default_dur,
            ));
        }
        return (String::new(), footer_ctx, segs);
    }

    let first = main_body.lines().next().unwrap_or("Cena 1").trim();
    let short: String = first.chars().take(54).collect();
    (String::new(), footer_ctx, vec![(format!("Cena 1 — {short}"), main_body, default_dur)])
}

pub fn plan_deterministic_full(proj: &Value, target_total_override: Option<i64>) -> AutoPlanResult {
    let script = proj["script_text"].as_str().unwrap_or("");
    let (det_aspect, det_res, det_scene_dur, final_text) = extract_global_hints(script);
    let default_dur = det_scene_dur
        .unwrap_or_else(|| proj["default_scene_duration"].as_i64().unwrap_or(10))
        .clamp(3, 15);
    let target_total = target_total_override.or_else(|| proj["target_duration_seconds"].as_i64());

    let (preamble, footer_ctx, segs) = split_segments_smart(script, target_total, default_dur);
    if segs.is_empty() {
        return AutoPlanResult {
            scenes: Vec::new(),
            detected_aspect_ratio: det_aspect,
            detected_resolution: det_res,
            final_screen_text: final_text,
            note: "Roteiro vazio.".into(),
        };
    }

    let style = style_desc(
        proj["visual_style"].as_str().unwrap_or("cinematografico"),
        proj["custom_style"].as_str().unwrap_or(""),
    );
    let bible = proj["world_bible"].as_str().unwrap_or("").trim();
    let lang = proj["language"].as_str().unwrap_or("pt-BR");

    let mut global_ctx_parts = Vec::new();
    if !preamble.is_empty() {
        global_ctx_parts.push(preamble.replace('\n', " ").chars().take(600).collect::<String>());
    }
    if !bible.is_empty() {
        global_ctx_parts.push(bible.to_string());
    }
    if !footer_ctx.is_empty() {
        global_ctx_parts.push(footer_ctx.replace('\n', " ").chars().take(300).collect::<String>());
    }
    let global_ctx = global_ctx_parts.join(" | ");

    let mut out = Vec::new();
    let mut prev_summary = String::new();

    for (idx, (title, excerpt, dur)) in segs.into_iter().enumerate() {
        let num = idx + 1;
        let is_first = num == 1;
        let cmode = if is_first { "new_scene" } else { "continue" };
        let cont_state = if is_first {
            "Cena inicial do roteiro.".to_string()
        } else if !prev_summary.is_empty() {
            format!("Manter continuidade visual, figurino e iluminação da Cena {}: {}", num - 1, prev_summary)
        } else {
            format!("Preservar aparência, figurino e iluminação da Cena {}.", num - 1)
        };

        let mut parts = Vec::new();
        if is_first {
            parts.push("Plano contínuo cinematográfico sem cortes internos bruscos.".to_string());
        } else {
            parts.push("Continue diretamente a partir da cena anterior preservando aparência dos personagens, cenário, iluminação e identidade visual.".to_string());
        }
        parts.push(format!("Cena {num}: {excerpt}"));
        if !global_ctx.is_empty() {
            parts.push(format!("Direção global do projeto: {global_ctx}"));
        }
        if !is_first {
            parts.push(format!("Continuidade: {cont_state}"));
        }
        parts.push(format!("Estilo: {style}. Idioma: {lang}."));

        out.push(PlannedScene {
            title,
            script_excerpt: excerpt.clone(),
            visual_description: excerpt.clone(),
            environment_characters: if global_ctx.is_empty() { "Conforme roteiro.".into() } else { global_ctx.clone() },
            camera_framing: if is_first { "Movimento suave de câmera estabelecendo a cena.".into() } else { "Continuidade de enquadramento e ritmo.".into() },
            lighting_style: style.clone(),
            dialogue_audio: "Áudio/narração e atmosfera conforme roteiro.".into(),
            continuity_state: cont_state,
            prompt: parts.join(" "),
            planned_duration_sec: dur.clamp(3, 15),
            continuation_mode: cmode.into(),
        });
        prev_summary = excerpt.replace('\n', " ").chars().take(160).collect();
    }

    let total_planned: i64 = out.iter().map(|s| s.planned_duration_sec).sum();
    AutoPlanResult {
        note: format!(
            "Roteiro dividido automaticamente em {} cena(s) (~{}s totais) mantendo a identidade visual global.",
            out.len(),
            total_planned
        ),
        scenes: out,
        detected_aspect_ratio: det_aspect,
        detected_resolution: det_res,
        final_screen_text: final_text,
    }
}

pub async fn plan_with_gemini_or_fallback(
    cfg: &AppConfig,
    proj: &Value,
    use_ai: bool,
    target_total_override: Option<i64>,
) -> AutoPlanResult {
    let det = plan_deterministic_full(proj, target_total_override);
    // Se o roteiro já veio explicitamente dividido em CENA 1..N, o parser determinístico preserva 100% fielmente
    // cada cena, duração (ex: 0 a 8s) e texto final sem risco de alterar ou falhar por cota.
    if det.scenes.len() > 1 || !use_ai || cfg.gemini_api_key.is_empty() {
        return det;
    }

    let script = proj["script_text"].as_str().unwrap_or("").trim();
    if script.is_empty() {
        return det;
    }
    let dur = proj["default_scene_duration"].as_i64().unwrap_or(10).clamp(3, 15);
    let target_total = target_total_override.or_else(|| proj["target_duration_seconds"].as_i64()).unwrap_or(dur * 3);
    let desired_n = ((target_total as f64) / (dur as f64)).ceil().clamp(1.0, 16.0) as i64;
    let style = style_desc(
        proj["visual_style"].as_str().unwrap_or("cinematografico"),
        proj["custom_style"].as_str().unwrap_or(""),
    );
    let prompt = format!(
        "Divida o roteiro abaixo em exatamente {desired_n} cenas contínuas de aproximadamente {dur}s cada (total ~{target_total}s) em JSON estrito {{\"scenes\":[...]}}. \
         Preserve o sentido original sem inventar marcas ou fatos fora do pedido. \
         Cada cena: title, script_excerpt, visual_description, environment_characters, camera_framing, \
         lighting_style, dialogue_audio, continuity_state, prompt, planned_duration_sec ({dur}), \
         continuation_mode ('new_scene' na 1ª e 'continue' nas demais).\nEstilo: {style}\n\nROTEIRO:\n{script}"
    );

    let url = format!(
        "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent?key={}",
        cfg.planner_model_id, cfg.gemini_api_key
    );
    let client = Client::builder().timeout(Duration::from_secs(60)).build().unwrap();
    if let Ok(r) = client.post(&url).json(&json!({ "contents": [{ "parts": [{ "text": prompt }] }] })).send().await {
        if r.status().is_success() {
            if let Ok(body) = r.json::<Value>().await {
                if let Some(txt) = body["candidates"][0]["content"]["parts"][0]["text"].as_str() {
                    if let (Some(s), Some(e)) = (txt.find('{'), txt.rfind('}')) {
                        if let Ok(parsed) = serde_json::from_str::<Value>(&txt[s..=e]) {
                            if let Some(arr) = parsed["scenes"].as_array() {
                                let mut scenes = Vec::new();
                                for (i, item) in arr.iter().enumerate() {
                                    scenes.push(PlannedScene {
                                        title: item["title"].as_str().unwrap_or(&format!("Cena {}", i + 1)).to_string(),
                                        script_excerpt: item["script_excerpt"].as_str().unwrap_or("").to_string(),
                                        visual_description: item["visual_description"].as_str().unwrap_or("").to_string(),
                                        environment_characters: item["environment_characters"].as_str().unwrap_or("").to_string(),
                                        camera_framing: item["camera_framing"].as_str().unwrap_or("").to_string(),
                                        lighting_style: item["lighting_style"].as_str().unwrap_or(&style).to_string(),
                                        dialogue_audio: item["dialogue_audio"].as_str().unwrap_or("").to_string(),
                                        continuity_state: item["continuity_state"].as_str().unwrap_or("").to_string(),
                                        prompt: item["prompt"].as_str().unwrap_or("Cena do roteiro").to_string(),
                                        planned_duration_sec: item["planned_duration_sec"].as_i64().unwrap_or(dur).clamp(3, 15),
                                        continuation_mode: if i == 0 { "new_scene".into() } else { "continue".into() },
                                    });
                                }
                                if !scenes.is_empty() {
                                    return AutoPlanResult {
                                        scenes,
                                        detected_aspect_ratio: det.detected_aspect_ratio,
                                        detected_resolution: det.detected_resolution,
                                        final_screen_text: det.final_screen_text,
                                        note: sanitize_secret_text(&format!("Plano de {}s gerado via {}.", target_total, cfg.planner_model_id), &cfg.gemini_api_key),
                                    };
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    det
}

#[cfg(test)]
mod json_tests {
    use super::split_segments_smart;

    #[test]
    fn json_preserves_shared_context_and_scene_durations() {
        let json = r#"{"personagem":{"nome":"Clara"},"cenas":[{"prompt":"Cena inicial","duracao_segundos":15},{"prompt":"Continuação","duracao_segundos":15}]}"#;
        let (context, _, scenes) = split_segments_smart(json, Some(30), 8);
        assert!(context.contains("Clara"));
        assert_eq!(scenes.len(), 2);
        assert_eq!(scenes[0].1, "Cena inicial");
        assert_eq!(scenes[1].1, "Continuação");
        assert_eq!(scenes[0].2, 15);
        assert_eq!(scenes[1].2, 15);
    }
}
