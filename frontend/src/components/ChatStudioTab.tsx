// frontend/src/components/ChatStudioTab.tsx
import React, { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowUp,
  CheckCircle2,
  Download,
  Film,
  ImagePlus,
  Loader2,
  RefreshCw,
  SlidersHorizontal,
  X,
} from "lucide-react";
import type { ProjectDetail, SceneItem, SystemStatus } from "../types";

interface Props {
  project: ProjectDetail | null;
  systemStatus: SystemStatus | null;
  onSendScenePrompt: (opts: {
    prompt: string;
    durationSec: number;
    targetTotalSec: number | null;
    continuationMode: SceneItem["continuation_mode"];
    aspectRatio: string;
    resolution: string;
    autoFullVideo: boolean;
  }) => Promise<void>;
  onUploadRefImage: (file: File) => Promise<void>;
  onDeleteAsset: (assetId: string) => Promise<void>;
  onRegenerateScene: (sceneId: string) => Promise<void>;
  onSelectVersion: (sceneId: string, versionId: string) => Promise<void>;
  onOpenSettings: () => void;
  onOpenExport: () => void;
}

function formatTimecode(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

const STARTERS = [
  {
    title: "Curta na estação ferroviária",
    desc: "Neblina ao amanhecer, personagem caminhando na plataforma e chegada do trem",
    prompt:
      "CENA 1 — Amanhecer em uma estação ferroviária antiga coberta por neblina. Clara, de casaco escuro e mochila de lona, caminha pela plataforma vazia enquanto um apito distante ecoa.\n\nCENA 2 — A câmera acompanha Clara até o relógio parado da estação. Um feixe de sol dourado corta a neblina enquanto ela abre um caderno com um mapa desenhado à mão.",
  },
  {
    title: "Documentário sobre a floresta",
    desc: "Plano contínuo sobre o rio ao nascer do sol e barco entrando no igarapé",
    prompt:
      "Amanhecer silencioso sobre um rio escuro cercado por floresta densa. Névoa desliza entre as copas altas das árvores enquanto raios dourados refletem na água calma. Sons naturais de pássaros e água corrente.",
  },
  {
    title: "Cena vertical para reels (9:16)",
    desc: "Café sendo preparado em câmera próxima com vapor e luz natural da manhã",
    prompt:
      "Plano único contínuo em luz natural de manhã: café recém-passado sendo servido lentamente em uma xícara de cerâmica escura sobre mesa de madeira, vapor subindo contra a janela ensolarada.",
  },
];

export const ChatStudioTab: React.FC<Props> = ({
  project,
  systemStatus,
  onSendScenePrompt,
  onUploadRefImage,
  onDeleteAsset,
  onRegenerateScene,
  onSelectVersion,
  onOpenSettings,
  onOpenExport,
}) => {
  const [input, setInput] = useState("");
  const [durationSec, setDurationSec] = useState<number>(project?.default_scene_duration ?? 8);
  const [targetTotalSec, setTargetTotalSec] = useState<number | null>(project?.target_duration_seconds ?? 40);
  const [aspectRatio, setAspectRatio] = useState<string>(project?.aspect_ratio ?? "16:9");
  const [resolution, setResolution] = useState<string>(project?.resolution ?? "720p");
  const [continuationMode, setContinuationMode] = useState<SceneItem["continuation_mode"]>(
    project && project.scenes.length > 0 ? "continue" : "new_scene"
  );
  const [sending, setSending] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const streamEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (project) {
      setAspectRatio(project.aspect_ratio);
      setResolution(project.resolution);
      setDurationSec(project.default_scene_duration);
      setContinuationMode(project.scenes.length > 0 ? "continue" : "new_scene");
    }
  }, [project?.id, project?.scenes.length]);

  useEffect(() => {
    streamEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [project?.scenes.length]);

  const activeProviderId = project?.provider || systemStatus?.active_provider || "gemini_api";
  const providerStatus =
    systemStatus?.providers.find((p) => p.provider_id === activeProviderId) ||
    systemStatus?.active_provider_status;
  const caps = providerStatus?.capabilities;
  const supportsRefImages = Boolean(caps?.supports_reference_images);
  const maxRefImages = caps?.max_reference_images ?? 0;
  const supportedResolutions = caps?.supported_resolutions || ["360p", "720p", "1080p", "4k"];
  const refImages = (project?.assets || []).filter((a) => a.kind === "reference_image");
  const isConfigured = Boolean(providerStatus?.configured);

  const looksLikeScript =
    input.includes("\n\n") || /(?:^|\n)\s*(?:CENA|SCENE|INT\.|EXT\.|##)/i.test(input);

  const handleSubmit = async (autoFullVideo: boolean) => {
    const text = input.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      await onSendScenePrompt({
        prompt: text,
        durationSec,
        targetTotalSec,
        continuationMode: project && project.scenes.length > 0 ? continuationMode : "new_scene",
        aspectRatio,
        resolution: supportedResolutions.includes(resolution) ? resolution : supportedResolutions[0],
        autoFullVideo,
      });
      setInput("");
    } finally {
      setSending(false);
    }
  };

  const latestExport = project?.exports?.[0] || null;

  let runningTime = 0;

  return (
    <div className="chat-layout">
      <div className="chat-stream">
        <div className="chat-column">
          {providerStatus && !providerStatus.configured && (
            <div className="alert alert-danger row-between">
              <div className="row-gap">
                <AlertCircle size={16} strokeWidth={1.5} />
                <span>
                  Configuração necessária: {providerStatus.summary}
                </span>
              </div>
              <button className="btn btn-sm" onClick={onOpenSettings}>
                <SlidersHorizontal size={14} strokeWidth={1.5} />
                Configurar
              </button>
            </div>
          )}

          {providerStatus?.is_demo && (
            <div className="alert alert-warning">
              <AlertCircle size={16} strokeWidth={1.5} />
              <span>
                Modo demonstração local ativo: gera clipes sintéticos via FFmpeg apenas para teste do fluxo. Não usa o
                Google Gemini Omni Flash.
              </span>
            </div>
          )}

          {(!project || project.scenes.length === 0) ? (
            <div className="chat-empty">
              <h1>O que vamos dirigir hoje</h1>
              <p>
                Descreva uma cena ou cole um roteiro completo abaixo. Cada nova mensagem continua o vídeo anterior
                usando o contexto do Gemini Omni Flash, com suporte a imagens de referência quando a API permitir.
              </p>

              <div className="starter-grid">
                {STARTERS.map((st) => (
                  <button
                    key={st.title}
                    className="starter-card"
                    onClick={() => setInput(st.prompt)}
                  >
                    <span className="starter-title">{st.title}</span>
                    <span className="starter-desc">{st.desc}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            project.scenes.map((scene) => {
              const startTc = runningTime;
              const dur = scene.active_version?.duration_sec || scene.planned_duration_sec || 10;
              runningTime += dur;
              const endTc = runningTime;
              const av = scene.active_version;

              return (
                <div key={scene.id} className="chat-turn">
                  {/* Mensagem do diretor (usuário) */}
                  <div className="msg-user">
                    <div className="msg-user-meta">
                      <span>Cena {scene.order_index}</span>
                      <span>·</span>
                      <span>
                        {formatTimecode(startTc)} → {formatTimecode(endTc)}
                      </span>
                      <span>·</span>
                      <span>
                        {scene.continuation_mode === "new_scene"
                          ? "Nova cena"
                          : scene.continuation_mode === "reference_video"
                          ? "Vídeo ref. (R2V)"
                          : scene.continuation_mode === "last_frame"
                          ? "Último quadro"
                          : "Continuação direta"}
                      </span>
                    </div>
                    <div className="msg-user-text">{scene.script_excerpt || scene.prompt}</div>
                    {refImages.length > 0 && scene.order_index === 1 && (
                      <div className="composer-attachments">
                        {refImages.map((img) => (
                          <div key={img.id} className="attach-thumb" title={img.filename}>
                            <img src={img.url} alt={img.filename} />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Resposta do estúdio (vídeo gerado / fila / erro) */}
                  <div className="msg-assistant">
                    <div className="msg-assistant-head">
                      <div className="row-gap">
                        <span
                          className={`status-dot ${
                            scene.status === "concluido"
                              ? "ok"
                              : scene.status === "processando"
                              ? "accent"
                              : scene.status === "falhou"
                              ? "err"
                              : "warn"
                          }`}
                        />
                        <span style={{ fontWeight: 500, fontSize: 13.5 }}>{scene.title}</span>
                        {av && (
                          <span className="badge">
                            {av.width}×{av.height} · {av.duration_sec.toFixed(1)}s · seq #{av.sequence_index}
                          </span>
                        )}
                        {scene.stale && <span className="badge badge-warning">Desatualizada</span>}
                      </div>

                      <div className="row-gap">
                        {scene.versions.length > 1 && (
                          <select
                            className="mini-select"
                            value={scene.active_version_id || ""}
                            onChange={(e) => onSelectVersion(scene.id, e.target.value)}
                          >
                            {scene.versions.map((v) => (
                              <option key={v.id} value={v.id}>
                                v{v.version_number} ({v.duration_sec.toFixed(1)}s)
                              </option>
                            ))}
                          </select>
                        )}
                        <button
                          className="btn btn-sm"
                          disabled={!isConfigured || scene.status === "processando"}
                          onClick={() => onRegenerateScene(scene.id)}
                        >
                          <RefreshCw size={13} strokeWidth={1.5} />
                          {scene.versions.length > 0 ? "Regenerar" : "Gerar cena"}
                        </button>
                      </div>
                    </div>

                    {scene.status === "processando" && (
                      <div className="alert alert-purple">
                        <Loader2 size={16} strokeWidth={1.5} className="spin" />
                        <span>
                          Processando cena no provedor. A API não fornece porcentagem intermediária; aguardando retorno
                          do vídeo.
                        </span>
                      </div>
                    )}

                    {scene.status === "pendente" && !av && (
                      <div className="muted">
                        Aguardando na fila de produção{scene.depends_on_scene_id ? " (depende da cena anterior)" : ""}.
                      </div>
                    )}

                    {scene.error_message && (
                      <div className="alert alert-danger">
                        <AlertCircle size={16} strokeWidth={1.5} />
                        <span>{scene.error_message}</span>
                      </div>
                    )}

                    {av && (
                      <>
                        <video className="chat-video" controls src={av.preview_url} />
                        {av.continuity_notice && <div className="muted">{av.continuity_notice}</div>}
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
          {latestExport && (
            <div className="msg-assistant" style={{ borderColor: "rgba(124, 58, 237, 0.4)" }}>
              <div className="msg-assistant-head">
                <div className="row-gap">
                  <span
                    className={`status-dot ${
                      latestExport.status === "concluido"
                        ? "ok"
                        : latestExport.status === "falhou"
                        ? "err"
                        : "accent"
                    }`}
                  />
                  <span style={{ fontWeight: 500, fontSize: 14 }}>
                    Vídeo final montado ({latestExport.filename})
                  </span>
                  {latestExport.status === "concluido" && (
                    <span className="badge badge-success">
                      {latestExport.width}×{latestExport.height} · {latestExport.duration_sec}s · MP4
                    </span>
                  )}
                </div>
                {latestExport.status === "concluido" && (
                  <a
                    className="btn btn-primary btn-sm"
                    href={latestExport.download_url}
                    download={latestExport.filename}
                  >
                    <Download size={14} strokeWidth={1.5} />
                    Baixar MP4
                  </a>
                )}
              </div>

              {(latestExport.status === "pendente" || latestExport.status === "processando") && (
                <div>
                  <div className="progress-track">
                    <div
                      className="progress-fill"
                      style={{ width: `${Math.min(100, Math.max(2, latestExport.progress_pct))}%` }}
                    />
                  </div>
                  <div className="muted mono" style={{ marginTop: 6 }}>
                    Juntando cenas em um único MP4 ({latestExport.progress_pct.toFixed(1)}%)
                  </div>
                </div>
              )}

              {latestExport.error_message && (
                <div className="alert alert-danger">
                  <AlertCircle size={16} strokeWidth={1.5} />
                  <span>{latestExport.error_message}</span>
                </div>
              )}

              {latestExport.status === "concluido" && (
                <>
                  <div className="alert alert-success">
                    <CheckCircle2 size={16} strokeWidth={1.5} />
                    <span>
                      Todas as cenas foram montadas e validadas com FFprobe ({latestExport.duration_sec}s,{" "}
                      {latestExport.width}×{latestExport.height}, áudio:{" "}
                      {latestExport.has_audio ? "sim" : "não"}).
                    </span>
                  </div>
                  <video className="chat-video" controls src={latestExport.download_url} />
                </>
              )}
            </div>
          )}
          <div ref={streamEndRef} />
        </div>
      </div>

      {/* Composer estilo chat de IA na base */}
      <div className="composer-wrap">
        <div className="composer-box">
          {refImages.length > 0 && (
            <div className="composer-attachments">
              {refImages.map((img) => (
                <div key={img.id} className="attach-thumb" title={img.filename}>
                  <img src={img.url} alt={img.filename} />
                  <button
                    className="attach-remove"
                    type="button"
                    aria-label={`Remover ${img.filename}`}
                    onClick={() => onDeleteAsset(img.id)}
                  >
                    <X size={11} strokeWidth={2} />
                  </button>
                </div>
              ))}
              <span className="muted mono">
                {refImages.length}/{maxRefImages} ref.
              </span>
            </div>
          )}

          <textarea
            className="composer-textarea"
            placeholder={
              project && project.scenes.length > 0
                ? "Descreva a continuação da história ou a próxima cena..."
                : "Descreva a primeira cena ou cole seu roteiro completo..."
            }
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSubmit(!project || project.scenes.length === 0 || looksLikeScript);
              }
            }}
          />

          <div className="composer-bar">
            <div className="composer-controls">
              <input
                ref={fileInputRef}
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
                type="button"
                className="btn btn-sm"
                disabled={!supportsRefImages || refImages.length >= maxRefImages}
                title={
                  supportsRefImages
                    ? `Anexar imagem de referência (até ${maxRefImages} nesta API)`
                    : "O provedor selecionado não aceita imagens de referência"
                }
                onClick={() => fileInputRef.current?.click()}
              >
                <ImagePlus size={14} strokeWidth={1.5} />
                {supportsRefImages
                  ? `Imagem (${refImages.length}/${maxRefImages})`
                  : "Imagem indisponível"}
              </button>

              <select
                className="mini-select"
                aria-label="Duração total desejada"
                title="Duração total do vídeo final"
                value={targetTotalSec ?? ""}
                onChange={(e) => setTargetTotalSec(e.target.value ? Number(e.target.value) : null)}
              >
                <option value="">Total: Auto</option>
                <option value={20}>Total: 20s</option>
                <option value={30}>Total: 30s</option>
                <option value={40}>Total: 40s</option>
                <option value={60}>Total: 60s</option>
                <option value={90}>Total: 90s</option>
                <option value={120}>Total: 120s</option>
              </select>

              <select
                className="mini-select"
                aria-label="Duração por cena"
                title="Duração de cada cena"
                value={durationSec}
                onChange={(e) => setDurationSec(Number(e.target.value))}
              >
                <option value={5}>Cena: 5s</option>
                <option value={8}>Cena: 8s</option>
                <option value={10}>Cena: 10s</option>
                <option value={12}>Cena: 12s</option>
                <option value={15}>Cena: 15s</option>
              </select>

              <select
                className="mini-select"
                aria-label="Proporção"
                value={aspectRatio}
                onChange={(e) => setAspectRatio(e.target.value)}
              >
                <option value="16:9">16:9</option>
                <option value="9:16">9:16</option>
              </select>

              <select
                className="mini-select"
                aria-label="Resolução"
                value={resolution}
                onChange={(e) => setResolution(e.target.value)}
              >
                {supportedResolutions.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>

              {project && project.scenes.length > 0 && (
                <select
                  className="mini-select"
                  aria-label="Modo de continuidade"
                  value={continuationMode}
                  onChange={(e) => setContinuationMode(e.target.value as SceneItem["continuation_mode"])}
                >
                  <option value="continue">Continuação direta</option>
                  <option value="new_scene">Nova cena</option>
                  <option value="reference_video">Vídeo ref. (R2V)</option>
                  <option value="last_frame">Último quadro</option>
                </select>
              )}
            </div>

            <div className="row-gap">
              {project && project.scenes.some((s) => s.active_version) && (
                <button type="button" className="btn btn-sm" onClick={onOpenExport}>
                  <Film size={14} strokeWidth={1.5} />
                  Exportar MP4
                </button>
              )}
              {project && project.scenes.length > 0 && !looksLikeScript && (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={!input.trim() || sending}
                  onClick={() => handleSubmit(false)}
                >
                  + 1 cena
                </button>
              )}
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!input.trim() || sending}
                onClick={() => handleSubmit(true)}
              >
                <ArrowUp size={14} strokeWidth={1.75} />
                {isConfigured ? "Gerar vídeo completo" : "Planejar vídeo"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
