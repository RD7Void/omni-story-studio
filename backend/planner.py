# backend/planner.py
from __future__ import annotations

import json
import re
from typing import Any, Dict, List, Optional, Tuple

from backend.config import sanitize_secret_text, settings

STYLE_LABELS: Dict[str, str] = {
    "cinematografico": "estilo cinematográfico, lente anamórfica, profundidade de campo natural, composição de cinema",
    "realista": "estilo fotorrealista, câmera natural, texturas autênticas, iluminação realista",
    "animacao": "estilo animação estilizada de alta qualidade, traço consistente, cores expressivas",
    "documentario": "estilo documentário observacional, câmera na mão sutil, luz ambiente realista",
}


def resolve_style_description(visual_style: str, custom_style: str = "") -> str:
    if visual_style == "personalizado" and custom_style.strip():
        return custom_style.strip()
    return STYLE_LABELS.get(visual_style, STYLE_LABELS["cinematografico"])


def _split_script_segments(script_text: str) -> List[Tuple[str, str]]:
    """
    Divide o roteiro preservando integralmente ordem e sentido.
    Reconhece cabeçalhos explícitos (CENA X, INT., EXT., ##, ---) ou blocos de parágrafo.
    """
    text = (script_text or "").replace("\r\n", "\n").strip()
    if not text:
        return []

    header_re = re.compile(
        r"^(?:#{1,3}[ \t]+.+|(?:CENA|SCENE)[ \t]*\d*[:.\- \t]*[^\n]*|(?:INT\.|EXT\.|INT/EXT\.)[ \t]+[^\n]+)$",
        re.IGNORECASE | re.MULTILINE,
    )
    matches = list(header_re.finditer(text))
    segments: List[Tuple[str, str]] = []

    if matches:
        # Se houver texto antes do primeiro cabeçalho, preserva-o como primeira cena
        if matches[0].start() > 0:
            preamble = text[: matches[0].start()].strip()
            if preamble:
                segments.append(("Cena 1 — Abertura", preamble))

        for i, m in enumerate(matches):
            title_raw = re.sub(r"^#{1,3}\s*", "", m.group(0)).strip()
            body_start = m.end()
            body_end = matches[i + 1].start() if i + 1 < len(matches) else len(text)
            body = text[body_start:body_end].strip()
            if not body:
                body = title_raw
            segments.append((title_raw[:120] or f"Cena {len(segments) + 1}", body))
        return segments

    # Divisão por separadores explícitos (---) ou parágrafos em branco
    raw_blocks = [b.strip() for b in re.split(r"\n\s*(?:---+|\*\*\*+)\s*\n|\n{2,}", text) if b.strip()]
    if len(raw_blocks) == 1 and len(raw_blocks[0]) > 420:
        # Roteiro em bloco único longo: divide por sentenças em grupos equilibrados sem alterar o texto
        sentences = re.split(r"(?<=[.!?])\s+", raw_blocks[0])
        chunk: List[str] = []
        acc_len = 0
        for s in sentences:
            chunk.append(s)
            acc_len += len(s)
            if acc_len >= 220:
                raw_blocks_chunk = " ".join(chunk).strip()
                segments.append((f"Cena {len(segments) + 1}", raw_blocks_chunk))
                chunk = []
                acc_len = 0
        if chunk:
            segments.append((f"Cena {len(segments) + 1}", " ".join(chunk).strip()))
        return segments

    for idx, block in enumerate(raw_blocks, start=1):
        first_line = block.splitlines()[0].strip()
        short_title = first_line[:64] + ("..." if len(first_line) > 64 else "")
        segments.append((f"Cena {idx} — {short_title}", block))
    return segments


def _extract_dialogue_hint(excerpt: str) -> str:
    quoted = re.findall(r'["“”]([^"“”]{2,180})["“”]', excerpt)
    if quoted:
        return "Diálogo presente no roteiro: " + " | ".join(f'"{q}"' for q in quoted[:3])
    dialog_lines = [
        line.strip()
        for line in excerpt.splitlines()
        if re.match(r"^[A-ZÁÉÍÓÚÂÊÔÃÕÇ][A-ZÁÉÍÓÚÂÊÔÃÕÇ\s]{1,24}:\s+.+", line.strip())
    ]
    if dialog_lines:
        return " | ".join(dialog_lines[:3])
    return "Som ambiente coerente com a cena descrita no roteiro."


def _build_scene_prompt(
    scene_num: int,
    excerpt: str,
    style_desc: str,
    world_bible: str,
    continuity_state: str,
    continuation_mode: str,
    language: str,
) -> str:
    parts: List[str] = []
    if scene_num == 1 or continuation_mode == "new_scene":
        parts.append("Plano único contínuo sem cortes bruscos internos.")
    else:
        parts.append(
            "Continue a ação diretamente a partir da cena anterior, preservando aparência dos personagens, "
            "figurino, cenário, iluminação, direção de movimento, enquadramento e estilo."
        )
    parts.append(f"Ação baseada fielmente no roteiro: {excerpt.strip()}")
    if world_bible.strip():
        parts.append(f"Referências de personagens, figurinos e identidade visual: {world_bible.strip()}")
    if continuity_state.strip() and scene_num > 1:
        parts.append(f"Estado preservado da cena anterior: {continuity_state.strip()}")
    parts.append(f"Estilo visual: {style_desc}.")
    if language:
        parts.append(f"Idioma de referência do roteiro: {language}.")
    return " ".join(parts)


def plan_scenes_deterministic(project: Dict[str, Any]) -> Tuple[List[Dict[str, Any]], str]:
    script_text = project.get("script_text", "")
    segments = _split_script_segments(script_text)
    if not segments:
        return [], "Roteiro vazio: adicione texto ao roteiro ou crie cenas manualmente."

    default_dur = int(project.get("default_scene_duration") or 10)
    default_dur = max(3, min(15, default_dur))
    style_desc = resolve_style_description(
        project.get("visual_style", "cinematografico"),
        project.get("custom_style", ""),
    )
    world_bible = project.get("world_bible", "") or ""
    language = project.get("language", "pt-BR") or "pt-BR"

    planned: List[Dict[str, Any]] = []
    prev_summary = ""

    for idx, (title, excerpt) in enumerate(segments, start=1):
        is_first = idx == 1
        # Detecta mudança explícita de local/tempo (INT./EXT./CENA) para sugerir corte ou continuação direta
        has_explicit_cut = (not is_first) and bool(
            re.match(r"^(?:INT\.|EXT\.|INT/EXT\.)\s+", title, re.IGNORECASE)
        )
        continuation_mode = "new_scene" if (is_first or has_explicit_cut) else "continue"
        continuity_state = (
            "Cena inicial do roteiro."
            if is_first
            else (
                f"Manter consistência visual e narrativa com o final da Cena {idx - 1}: {prev_summary}"
                if prev_summary
                else f"Preservar aparência, figurino e iluminação da Cena {idx - 1}."
            )
        )
        dialogue_audio = _extract_dialogue_hint(excerpt)
        prompt = _build_scene_prompt(
            scene_num=idx,
            excerpt=excerpt,
            style_desc=style_desc,
            world_bible=world_bible,
            continuity_state=continuity_state,
            continuation_mode=continuation_mode,
            language=language,
        )
        planned.append(
            {
                "order_index": idx,
                "title": title,
                "script_excerpt": excerpt,
                "visual_description": excerpt,
                "environment_characters": world_bible.strip() or "Conforme descrito no trecho do roteiro.",
                "camera_framing": "Plano médio contínuo com movimento suave de câmera." if is_first else "Continuidade de enquadramento acompanhando a ação.",
                "lighting_style": style_desc,
                "dialogue_audio": dialogue_audio,
                "continuity_state": continuity_state,
                "prompt": prompt,
                "planned_duration_sec": default_dur,
                "continuation_mode": continuation_mode,
            }
        )
        prev_summary = excerpt.replace("\n", " ")[:180]

    return planned, "Plano estruturado localmente preservando integralmente a ordem e o texto do roteiro."


def plan_scenes_with_gemini(project: Dict[str, Any]) -> Tuple[List[Dict[str, Any]], str]:
    """
    Usa a Gemini API oficial (modelo de texto configurado em OMNI_PLANNER_MODEL_ID)
    para dividir o roteiro em cenas estruturadas sem inventar fatos, personagens ou diálogos.
    """
    if not settings.gemini_api_key:
        return plan_scenes_deterministic(project)

    try:
        from google import genai
    except ImportError:
        return plan_scenes_deterministic(project)

    script_text = (project.get("script_text") or "").strip()
    if not script_text:
        return [], "Roteiro vazio."

    default_dur = int(project.get("default_scene_duration") or 10)
    target_dur = project.get("target_duration_seconds")
    style_desc = resolve_style_description(
        project.get("visual_style", "cinematografico"),
        project.get("custom_style", ""),
    )
    world_bible = project.get("world_bible", "") or ""

    system_instruction = (
        "Você é um assistente de decupagem de roteiro para produção audiovisual. "
        "Divida o roteiro fornecido em cenas ordenadas em JSON estrito. "
        "REGRAS OBRIGATÓRIAS: "
        "1) Preserve rigorosamente a ordem e o sentido original do roteiro. "
        "2) NUNCA invente fatos, personagens, diálogos, marcas ou eventos que não estejam no roteiro ou na bíblia visual fornecida. "
        "3) Responda APENAS com um objeto JSON no formato {\"scenes\": [...]}. "
        "Cada item deve conter: title, script_excerpt, visual_description, environment_characters, "
        "camera_framing, lighting_style, dialogue_audio, continuity_state, prompt, planned_duration_sec (int 3..15), "
        "continuation_mode ('new_scene' ou 'continue')."
    )

    user_content = (
        f"Título do projeto: {project.get('title', '')}\n"
        f"Idioma: {project.get('language', 'pt-BR')}\n"
        f"Estilo visual: {style_desc}\n"
        f"Duração padrão por cena: {default_dur} segundos\n"
        f"Duração final de referência (aproximada, não obrigatória): {target_dur or 'não informada'} segundos\n"
        f"Bíblia visual / personagens / figurinos / cenários:\n{world_bible or '(não informado)'}\n\n"
        f"ROTEIRO:\n{script_text}"
    )

    try:
        client = genai.Client(api_key=settings.gemini_api_key)
        resp = client.models.generate_content(
            model=settings.planner_model_id,
            contents=f"{system_instruction}\n\n{user_content}",
        )
        raw_text = (getattr(resp, "text", None) or "").strip()
        # Extrair bloco JSON se vier cercado por markdown
        match = re.search(r"\{.*\}", raw_text, re.DOTALL)
        if not match:
            raise ValueError("Resposta do modelo não retornou JSON válido.")
        parsed = json.loads(match.group(0))
        scenes_raw = parsed.get("scenes", [])
        if not isinstance(scenes_raw, list) or not scenes_raw:
            raise ValueError("Lista de cenas vazia na resposta do modelo.")

        scenes: List[Dict[str, Any]] = []
        for idx, item in enumerate(scenes_raw, start=1):
            dur = int(item.get("planned_duration_sec") or default_dur)
            dur = max(3, min(15, dur))
            cmode = str(item.get("continuation_mode") or ("new_scene" if idx == 1 else "continue"))
            if cmode not in ("new_scene", "continue", "reference_video", "last_frame"):
                cmode = "new_scene" if idx == 1 else "continue"
            scenes.append(
                {
                    "order_index": idx,
                    "title": str(item.get("title") or f"Cena {idx}")[:200],
                    "script_excerpt": str(item.get("script_excerpt") or ""),
                    "visual_description": str(item.get("visual_description") or ""),
                    "environment_characters": str(item.get("environment_characters") or world_bible),
                    "camera_framing": str(item.get("camera_framing") or ""),
                    "lighting_style": str(item.get("lighting_style") or style_desc),
                    "dialogue_audio": str(item.get("dialogue_audio") or ""),
                    "continuity_state": str(item.get("continuity_state") or ""),
                    "prompt": str(item.get("prompt") or item.get("visual_description") or f"Cena {idx}"),
                    "planned_duration_sec": dur,
                    "continuation_mode": "new_scene" if idx == 1 else cmode,
                }
            )
        return scenes, f"Plano gerado via API real ({settings.planner_model_id}) e pronto para revisão manual."
    except Exception as exc:
        fallback_scenes, _ = plan_scenes_deterministic(project)
        return (
            fallback_scenes,
            f"Planejador por IA indisponível ({sanitize_secret_text(str(exc))}). "
            "Aplicado divisor local determinístico; revise e edite as cenas conforme necessário.",
        )
