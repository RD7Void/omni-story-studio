// frontend/src/components/ScriptTab.tsx
import React, { useEffect, useRef, useState } from "react";
import { FileUp, ImagePlus, Save, Sparkles, Trash2 } from "lucide-react";
import type { ProjectDetail, SystemStatus } from "../types";

interface Props {
  project: ProjectDetail;
  systemStatus: SystemStatus | null;
  onUpdate: (payload: Record<string, unknown>) => Promise<void>;
  onImportScript: (file: File) => Promise<void>;
  onUploadRefImage: (file: File) => Promise<void>;
  onDeleteAsset: (assetId: string) => Promise<void>;
  onPlanScenes: (useAi: boolean) => Promise<void>;
}

export const ScriptTab: React.FC<Props> = ({
  project,
  systemStatus,
  onUpdate,
  onImportScript,
  onUploadRefImage,
  onDeleteAsset,
  onPlanScenes,
}) => {
  const [title, setTitle] = useState(project.title);
  const [language, setLanguage] = useState(project.language);
  const [scriptText, setScriptText] = useState(project.script_text);
  const [visualStyle, setVisualStyle] = useState(project.visual_style);
  const [customStyle, setCustomStyle] = useState(project.custom_style);
  const [aspectRatio, setAspectRatio] = useState(project.aspect_ratio);
  const [resolution, setResolution] = useState(project.resolution);
  const [defaultDur, setDefaultDur] = useState(project.default_scene_duration);
  const [targetDur, setTargetDur] = useState<string>(
    project.target_duration_seconds ? String(project.target_duration_seconds) : ""
  );
  const [worldBible, setWorldBible] = useState(project.world_bible);
  const [provider, setProvider] = useState(project.provider);
  const [busy, setBusy] = useState(false);

  const scriptFileRef = useRef<HTMLInputElement>(null);
  const imgFileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setTitle(project.title);
    setLanguage(project.language);
    setScriptText(project.script_text);
    setVisualStyle(project.visual_style);
    setCustomStyle(project.custom_style);
    setAspectRatio(project.aspect_ratio);
    setResolution(project.resolution);
    setDefaultDur(project.default_scene_duration);
    setTargetDur(project.target_duration_seconds ? String(project.target_duration_seconds) : "");
    setWorldBible(project.world_bible);
    setProvider(project.provider);
  }, [project.id, project.updated_at]);

  const activeProviderObj =
    systemStatus?.providers.find((p) => p.provider_id === provider) || systemStatus?.active_provider_status;
  const supportedResolutions = activeProviderObj?.capabilities.supported_resolutions || ["360p", "720p", "1080p", "4k"];
  const maxRefImages = activeProviderObj?.capabilities.max_reference_images ?? 6;
  const refImages = project.assets.filter((a) => a.kind === "reference_image");

  const saveFields = async () => {
    setBusy(true);
    try {
      await onUpdate({
        title: title.trim() || project.title,
        language,
        script_text: scriptText,
        visual_style: visualStyle,
        custom_style: customStyle,
        aspect_ratio: aspectRatio,
        resolution: supportedResolutions.includes(resolution) ? resolution : supportedResolutions[0],
        default_scene_duration: Number(defaultDur) || 10,
        target_duration_seconds: targetDur.trim() ? Number(targetDur) : null,
        world_bible: worldBible,
        provider,
      });
    } finally {
      setBusy(false);
    }
  };

  const handlePlan = async (useAi: boolean) => {
    setBusy(true);
    try {
      await saveFields();
      await onPlanScenes(useAi);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card-list">
      <div className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Roteiro e Configurações do Projeto</h2>
            <p className="panel-subtitle">
              Cole seu roteiro ou importe um arquivo .TXT / .MD. O planejamento preserva a ordem e o sentido originais.
            </p>
          </div>
          <div className="row-gap">
            <input
              ref={scriptFileRef}
              type="file"
              accept=".txt,.md,.markdown"
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onImportScript(f);
                e.target.value = "";
              }}
            />
            <button className="btn" onClick={() => scriptFileRef.current?.click()} disabled={busy}>
              <FileUp size={15} />
              Importar TXT / MD
            </button>
            <button className="btn" onClick={saveFields} disabled={busy}>
              <Save size={15} />
              Salvar roteiro
            </button>
          </div>
        </div>

        <div className="grid-3" style={{ marginBottom: 16 }}>
          <div className="field">
            <label>Título do projeto</label>
            <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div className="field">
            <label>Idioma principal</label>
            <input className="input" value={language} onChange={(e) => setLanguage(e.target.value)} />
          </div>
          <div className="field">
            <label>Provedor de geração</label>
            <select className="select" value={provider} onChange={(e) => setProvider(e.target.value)}>
              <option value="gemini_api">Gemini API (google-genai • Interactions API)</option>
              <option value="google_cloud">Google Cloud / Enterprise</option>
              {systemStatus?.settings.allow_demo_mode && (
                <option value="demo_local">MODO DEMONSTRAÇÃO LOCAL (FFmpeg — não é Google)</option>
              )}
            </select>
          </div>
        </div>

        <div className="field" style={{ marginBottom: 16 }}>
          <label>Texto do roteiro</label>
          <textarea
            className="textarea"
            style={{ minHeight: 210 }}
            placeholder="Cole seu roteiro aqui. Você pode separar por CENA 1, INT./EXT., títulos Markdown (##) ou parágrafos..."
            value={scriptText}
            onChange={(e) => setScriptText(e.target.value)}
          />
        </div>

        <div className="grid-3" style={{ marginBottom: 16 }}>
          <div className="field">
            <label>Estilo visual</label>
            <select
              className="select"
              value={visualStyle}
              onChange={(e) => setVisualStyle(e.target.value as ProjectDetail["visual_style"])}
            >
              <option value="cinematografico">Cinematográfico</option>
              <option value="realista">Realista</option>
              <option value="animacao">Animação</option>
              <option value="documentario">Documentário</option>
              <option value="personalizado">Descrição personalizada</option>
            </select>
          </div>

          <div className="field">
            <label>Orientação</label>
            <select className="select" value={aspectRatio} onChange={(e) => setAspectRatio(e.target.value)}>
              <option value="16:9">Horizontal (16:9)</option>
              <option value="9:16">Vertical (9:16)</option>
            </select>
          </div>

          <div className="field">
            <label>Resolução (suportadas pelo provedor)</label>
            <select className="select" value={resolution} onChange={(e) => setResolution(e.target.value)}>
              {supportedResolutions.map((r) => (
                <option key={r} value={r}>
                  {r.toUpperCase()}
                </option>
              ))}
            </select>
          </div>
        </div>

        {visualStyle === "personalizado" && (
          <div className="field" style={{ marginBottom: 16 }}>
            <label>Descrição personalizada do estilo visual</label>
            <input
              className="input"
              placeholder="Ex: Pintura a óleo expressionista com iluminação neon roxa..."
              value={customStyle}
              onChange={(e) => setCustomStyle(e.target.value)}
            />
          </div>
        )}

        <div className="grid-2" style={{ marginBottom: 16 }}>
          <div className="field">
            <label>Duração padrão por cena (segundos — padrão 10s)</label>
            <input
              className="input"
              type="number"
              min={3}
              max={15}
              value={defaultDur}
              onChange={(e) => setDefaultDur(Number(e.target.value))}
            />
          </div>
          <div className="field">
            <label>Duração final desejada (segundos — apenas referência de planejamento)</label>
            <input
              className="input"
              type="number"
              min={10}
              max={3600}
              placeholder="Ex: 60 (referência aproximada, sem garantia de duração exata)"
              value={targetDur}
              onChange={(e) => setTargetDur(e.target.value)}
            />
          </div>
        </div>

        <div className="field" style={{ marginBottom: 16 }}>
          <label>Personagens, figurinos, cenários, objetos e identidade visual (opcional)</label>
          <textarea
            className="textarea"
            placeholder="Descreva aparência recorrente de personagens, roupas, paleta de cores e objetos importantes para reforçar continuidade..."
            value={worldBible}
            onChange={(e) => setWorldBible(e.target.value)}
          />
        </div>

        <div className="row-between">
          <span className="muted">
            {systemStatus?.settings.gemini_api_key_configured
              ? `Planejador IA disponível (${systemStatus.settings.planner_model_id}). Você também pode dividir localmente ou editar cenas manualmente.`
              : "GEMINI_API_KEY não configurada: o botão abaixo usa o divisor local determinístico e permite edição manual completa."}
          </span>
          <div className="row-gap">
            <button className="btn" onClick={() => handlePlan(false)} disabled={busy || !scriptText.trim()}>
              Dividir localmente
            </button>
            <button className="btn btn-primary" onClick={() => handlePlan(true)} disabled={busy || !scriptText.trim()}>
              <Sparkles size={16} />
              Gerar plano de cenas
            </button>
          </div>
        </div>
      </div>

      <div className="panel">
        <div className="panel-header">
          <div>
            <h3 className="panel-title">
              Imagens de Referência ({refImages.length}/{maxRefImages})
            </h3>
            <p className="panel-subtitle">
              Opcional. Usadas para guiar aparência de personagens, objetos e estilo quando suportado pelo provedor.
            </p>
          </div>
          <div>
            <input
              ref={imgFileRef}
              type="file"
              accept=".png,.jpg,.jpeg,.webp"
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onUploadRefImage(f);
                e.target.value = "";
              }}
            />
            <button
              className="btn"
              onClick={() => imgFileRef.current?.click()}
              disabled={refImages.length >= maxRefImages}
            >
              <ImagePlus size={15} />
              Enviar imagem de referência
            </button>
          </div>
        </div>

        {refImages.length === 0 ? (
          <div className="muted">Nenhuma imagem de referência enviada.</div>
        ) : (
          <div className="grid-3">
            {refImages.map((img) => (
              <div key={img.id} className="card-item">
                <img
                  src={img.url}
                  alt={img.filename}
                  style={{ width: "100%", height: 130, objectFit: "cover", borderRadius: 8, marginBottom: 8 }}
                />
                <div className="row-between">
                  <span className="muted" style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                    {img.filename}
                  </span>
                  <button className="btn btn-danger btn-sm" onClick={() => onDeleteAsset(img.id)}>
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
