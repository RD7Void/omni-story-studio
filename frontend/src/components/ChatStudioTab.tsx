import { StudioPlayer } from "./StudioPlayer";
// frontend/src/components/ChatStudioTab.tsx
import { FlowCredits } from "./FlowCredits";
import PromptBar from "./PromptBar";
import React, { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowUp,
  CheckCircle2,
  FolderOpen,
  Film,
  ImagePlus,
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
  onImportSceneVideo: (sceneId: string, file: File) => Promise<void>;
}

function formatTimecode(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

const JSON_EXAMPLE = JSON.stringify({
  titulo: "A estação na neblina",
  estilo: "cinematográfico realista; luz dourada ao amanhecer",
  continuidade: "Mesmo rosto, roupa, mochila e cenário em todas as cenas.",
  personagem: { nome: "Clara", aparencia: "mulher brasileira de 28 anos, cabelo castanho cacheado, casaco azul-marinho e mochila bege" },
  cenas: [
    { numero: 1, duracao_segundos: 15, prompt: "Clara caminha por uma estação antiga na neblina, para diante de um relógio e abre um mapa." },
    { numero: 2, duracao_segundos: 15, prompt: "Continue da cena anterior: Clara vê uma marca no mapa e olha para a luz de um trem ao longe." }
  ]
}, null, 2);

const STARTERS = [
  { title: "Exemplo de JSON com 2 cenas", desc: "Personagem, continuidade e cenas de 15 segundos", prompt: JSON_EXAMPLE },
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
  onImportSceneVideo,
}) => {
  const [input, setInput] = useState("");
  const [externalDraft, setExternalDraft] = useState<{ text: string; seq: number } | null>(null);
  const injectDraft = (text: string) => {
    setInput(text);
    setExternalDraft((prev) => ({ text, seq: (prev?.seq ?? 0) + 1 }));
  };
  const [durationSec, setDurationSec] = useState<number>(project?.default_scene_duration ?? 8);
  const [targetTotalSec, setTargetTotalSec] = useState<number | null>(project?.target_duration_seconds ?? 40);
  const [aspectRatio, setAspectRatio] = useState<string>(project?.aspect_ratio ?? "16:9");
  const [resolution, setResolution] = useState<string>(project?.resolution ?? "720p");
  const [continuationMode, setContinuationMode] = useState<SceneItem["continuation_mode"]>(
    project && project.scenes.length > 0 ? "continue" : "new_scene"
  );
  const [sending, setSending] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const jsonInputRef = useRef<HTMLInputElement>(null);
  const [jsonError, setJsonError] = useState("");
  const streamEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (project) {
      setInput("");
      setTargetTotalSec(project.target_duration_seconds ?? 40);
      setAspectRatio(project.aspect_ratio);
      setResolution(project.resolution);
      setDurationSec(project.default_scene_duration);
      setContinuationMode(project.scenes.length > 0 ? "continue" : "new_scene");
    }
  }, [project?.id]);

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
    } catch {
      // O painel apresenta o erro e conserva o roteiro para nova tentativa.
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
          {project && <FlowCredits key={project.id} projectId={project.id} />}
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
                    onClick={() => injectDraft(st.prompt)}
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
                        {project.provider === "flow_chrome" && scene.status === "falhou" && !av && (
                          <label className="btn btn-sm">
                            Importar MP4 da cena
                            <input type="file" accept="video/mp4,.mp4" hidden onChange={event => {
                              const file = event.target.files?.[0];
                              if (file) void onImportSceneVideo(scene.id, file);
                              event.target.value = "";
                            }} />
                          </label>
                        )}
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
                        <span className="lattice-loader" aria-hidden="true">{Array.from({length: 16}, (_, i) => <i key={i} style={{animationDelay: `${(i % 4 + Math.floor(i / 4)) * 0.10}s`}} />)}</span>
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
                        <StudioPlayer key={av.preview_url} src={av.preview_url} label="Player de vídeo" />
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
                  <button type="button" className="btn btn-primary btn-sm"
                    disabled={!window.ipc || !project}
                    onClick={() => window.ipc?.postMessage("reveal_export:" + project?.id + ":" + latestExport.id)}>
                    <FolderOpen size={14} strokeWidth={1.5} />
                    Mostrar na pasta
                  </button>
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
                  <StudioPlayer key={latestExport.download_url.replace(/\/download$/, "/preview")} src={latestExport.download_url.replace(/\/download$/, "/preview")} label="Player de vídeo" />
                </>
              )}
            </div>
          )}
          <div ref={streamEndRef} />
        </div>
      </div>

      {/* Composer oficial React Bits PromptBar na base */}
      <div className="composer-wrap">
        <div style={{ maxWidth: 820, width: "100%", margin: "0 auto", display: "flex", flexDirection: "column", gap: 8 }}>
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

          {jsonError && <div className="alert alert-danger" role="alert">{jsonError}</div>}

          <input
            ref={jsonInputRef}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (file) {
                try {
                  const parsed: unknown = JSON.parse(await file.text());
                  injectDraft(JSON.stringify(parsed, null, 2));
                  setJsonError("");
                } catch {
                  setJsonError("JSON inválido. Verifique o arquivo e tente novamente.");
                }
              }
              e.target.value = "";
            }}
          />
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

          <PromptBar
            width="100%"
            background="#19191b"
            color="#ededed"
            menuBackground="#232325"
            sparkColor="#8b5cf6"
            radius={16}
            maxRows={6}
            busy={sending}
            externalDraft={externalDraft}
            placeholder={
              project && project.scenes.length > 0
                ? "Descreva a continuação da história ou a próxima cena..."
                : "Descreva a primeira cena ou cole seu roteiro completo..."
            }
            sources={[
              {
                key: "ref-image",
                name: supportsRefImages ? `Imagem de referência (${refImages.length}/${maxRefImages})` : "Imagem indisponível",
                description: "Anexar PNG, JPG ou WEBP como referência visual",
                icon: <ImagePlus size={15} strokeWidth={1.6} />,
                attach: true,
              },
            ]}
            commands={[
              { key: "roteiro", name: "/roteiro", description: "Dividir roteiro completo em cenas contínuas" },
              { key: "cena", name: "/cena", description: "Adicionar uma nova cena ao projeto" },
              { key: "json", name: "/json", description: "Inserir modelo de roteiro em JSON" },
            ]}
            models={[
              { key: "16:9|720p", name: "16:9 · 720p", tag: "Horizontal" },
              { key: "9:16|720p", name: "9:16 · 720p", tag: "Reels" },
              { key: "16:9|1080p", name: "16:9 · 1080p", tag: "Full HD" },
              { key: "9:16|1080p", name: "9:16 · 1080p", tag: "Reels HD" },
              { key: "16:9|4k", name: "16:9 · 4K", tag: "Ultra HD" },
              { key: "9:16|4k", name: "9:16 · 4K", tag: "Reels 4K" },
            ]}
            defaultModel={`${aspectRatio}|${resolution}`}
            efforts={["5s", "8s", "10s", "12s", "15s"]}
            defaultEffort={`${durationSec}s`}
            onEffortChange={(eff: string) => {
              const n = parseInt(eff, 10);
              if (!Number.isNaN(n)) setDurationSec(n);
            }}
            onAttach={() => {
              if (supportsRefImages && refImages.length < maxRefImages) {
                fileInputRef.current?.click();
              }
            }}
            onSend={async (text: string, meta) => {
              const trimmed = (text || "").trim();
              if (!trimmed) return;
              if (trimmed === "/json") {
                injectDraft(JSON_EXAMPLE);
                return;
              }
              const modelKey = meta?.model?.key || `${aspectRatio}|${resolution}`;
              const [ar, res] = modelKey.split("|");
              const nextAr = ar || aspectRatio;
              const nextRes = res || resolution;
              const nextDur = parseInt(meta?.effort || "", 10) || durationSec;
              setAspectRatio(nextAr);
              setResolution(nextRes);
              setDurationSec(nextDur);
              const cleaned = trimmed.replace(/^\/(?:roteiro|cena)\s*/i, "");
              const isSingle = trimmed.toLowerCase().startsWith("/cena");
              setSending(true);
              try {
                await onSendScenePrompt({
                  prompt: cleaned || trimmed,
                  durationSec: nextDur,
                  targetTotalSec,
                  continuationMode: project && project.scenes.length > 0 ? continuationMode : "new_scene",
                  aspectRatio: nextAr,
                  resolution: supportedResolutions.includes(nextRes) ? nextRes : supportedResolutions[0],
                  autoFullVideo: !isSingle,
                });
              } finally {
                setSending(false);
              }
            }}
          />

          <div className="row-between" style={{ paddingInline: 4 }}>
            <div className="composer-controls">
              <button type="button" className="btn btn-sm" onClick={() => jsonInputRef.current?.click()}>
                Importar JSON
              </button>
              <button type="button" className="btn btn-sm" onClick={() => injectDraft(JSON_EXAMPLE)}>
                Exemplo JSON
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={!supportsRefImages || refImages.length >= maxRefImages}
                onClick={() => fileInputRef.current?.click()}
              >
                <ImagePlus size={14} strokeWidth={1.5} />
                {supportsRefImages ? `Imagem (${refImages.length}/${maxRefImages})` : "Imagem indisponível"}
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

            {project && project.scenes.some((s) => s.active_version) && (
              <button type="button" className="btn btn-sm" onClick={onOpenExport}>
                <Film size={14} strokeWidth={1.5} />
                Exportar MP4
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
