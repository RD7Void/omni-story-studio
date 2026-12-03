import { StudioPlayer } from "./StudioPlayer";
// frontend/src/components/AssemblyTab.tsx
import React, { useRef, useState } from "react";
import { Music, Plus, Save, Trash2, Type, Volume2, VolumeX } from "lucide-react";
import type { ProjectDetail, SystemStatus } from "../types";

interface Props {
  project: ProjectDetail;
  systemStatus: SystemStatus | null;
  onUpdateProject: (payload: Record<string, unknown>) => Promise<void>;
  onUpdateScene: (sceneId: string, payload: Record<string, unknown>) => Promise<void>;
  onUploadAudio: (kind: "narration" | "soundtrack", file: File) => Promise<void>;
  onDeleteAsset: (assetId: string) => Promise<void>;
  onAddOverlay: (payload: Record<string, unknown>) => Promise<void>;
  onDeleteOverlay: (overlayId: string) => Promise<void>;
}

export const AssemblyTab: React.FC<Props> = ({
  project,
  systemStatus,
  onUpdateProject,
  onUpdateScene,
  onUploadAudio,
  onDeleteAsset,
  onAddOverlay,
  onDeleteOverlay,
}) => {
  const [audioMode, setAudioMode] = useState(project.audio_mode);
  const [transitionType, setTransitionType] = useState(project.transition_type);
  const [transitionDur, setTransitionDur] = useState(project.transition_duration_sec);
  const [narrVol, setNarrVol] = useState(project.narration_volume);
  const [musicVol, setMusicVol] = useState(project.soundtrack_volume);
  const [musicIn, setMusicIn] = useState(project.soundtrack_in_sec);
  const [musicOut, setMusicOut] = useState<string>(
    project.soundtrack_out_sec !== null ? String(project.soundtrack_out_sec) : ""
  );
  const [musicFadeIn, setMusicFadeIn] = useState(project.soundtrack_fade_in_sec);
  const [musicFadeOut, setMusicFadeOut] = useState(project.soundtrack_fade_out_sec);

  // Novo texto/legenda
  const [ovKind, setOvKind] = useState<"title" | "subtitle" | "text">("subtitle");
  const [ovText, setOvText] = useState("");
  const [ovStart, setOvStart] = useState(0);
  const [ovDur, setOvDur] = useState(4);
  const [ovPos, setOvPos] = useState<"top" | "center" | "bottom" | "top_left" | "bottom_left">("bottom");
  const [ovSize, setOvSize] = useState(36);
  const [ovColor, setOvColor] = useState("#FFFFFF");
  const [ovAnim, setOvAnim] = useState<"none" | "fade" | "slide_up" | "slide_left">("fade");

  const [previewUrl, setPreviewUrl] = useState<string | null>(
    project.scenes.find((s) => s.active_version)?.active_version?.preview_url || null
  );

  const narrInputRef = useRef<HTMLInputElement>(null);
  const musicInputRef = useRef<HTMLInputElement>(null);

  const narrAsset = project.assets.find((a) => a.id === project.narration_asset_id);
  const musicAsset = project.assets.find((a) => a.id === project.soundtrack_asset_id);

  const saveAssemblySettings = async () => {
    await onUpdateProject({
      audio_mode: audioMode,
      transition_type: transitionType,
      transition_duration_sec: Number(transitionDur) || 0.5,
      narration_volume: Number(narrVol),
      soundtrack_volume: Number(musicVol),
      soundtrack_in_sec: Number(musicIn) || 0,
      soundtrack_out_sec: musicOut.trim() ? Number(musicOut) : null,
      soundtrack_fade_in_sec: Number(musicFadeIn) || 0,
      soundtrack_fade_out_sec: Number(musicFadeOut) || 0,
    });
  };

  return (
    <div className="card-list">
      <div className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Linha do Tempo e Cortes</h2>
            <p className="panel-subtitle">
              Escolha a versão de cada cena, ajuste pontos manuais de entrada/saída (útil quando quadros da junção
              precisam de ajuste) e controle o volume individual.
            </p>
          </div>
          <button className="btn btn-primary" onClick={saveAssemblySettings}>
            <Save size={15} />
            Salvar montagem
          </button>
        </div>

        {project.scenes.length === 0 ? (
          <div className="muted">Nenhuma cena no projeto.</div>
        ) : (
          <div className="timeline-strip">
            {project.scenes.map((scene) => {
              const av = scene.active_version;
              return (
                <div key={scene.id} className="timeline-block">
                  <div className="row-between" style={{ marginBottom: 6 }}>
                    <span className="badge badge-purple">Cena {scene.order_index}</span>
                    {av ? (
                      <span className="badge badge-success">{av.duration_sec}s • seq #{av.sequence_index}</span>
                    ) : (
                      <span className="badge">Sem vídeo</span>
                    )}
                  </div>
                  <div style={{ fontWeight: 600, fontSize: "0.9rem", marginBottom: 8 }}>{scene.title}</div>

                  {scene.versions.length > 0 && (
                    <div className="field" style={{ marginBottom: 8 }}>
                      <label>Versão ativa</label>
                      <select
                        className="select"
                        value={scene.active_version_id || ""}
                        onChange={(e) => onUpdateScene(scene.id, { active_version_id: e.target.value })}
                      >
                        {scene.versions.map((v) => (
                          <option key={v.id} value={v.id}>
                            v{v.version_number} ({v.duration_sec}s)
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {av && av.includes_prior_segment === 1 && (
                    <div className="muted" style={{ marginBottom: 6 }}>
                      Extensão deduplicada automaticamente (início em {av.extracted_delta_start_sec}s).
                    </div>
                  )}

                  <div className="grid-2" style={{ gap: 6, marginBottom: 8 }}>
                    <div className="field">
                      <label>Entrada (s)</label>
                      <input
                        className="input"
                        type="number"
                        step="0.1"
                        min={0}
                        defaultValue={scene.trim_start_sec}
                        onBlur={(e) => onUpdateScene(scene.id, { trim_start_sec: Number(e.target.value) || 0 })}
                      />
                    </div>
                    <div className="field">
                      <label>Saída (s)</label>
                      <input
                        className="input"
                        type="number"
                        step="0.1"
                        min={0}
                        placeholder="Fim"
                        defaultValue={scene.trim_end_sec ?? ""}
                        onBlur={(e) =>
                          onUpdateScene(scene.id, {
                            trim_end_sec: e.target.value.trim() ? Number(e.target.value) : null,
                          })
                        }
                      />
                    </div>
                  </div>

                  <div className="row-between">
                    <button
                      className="btn btn-sm"
                      onClick={() => onUpdateScene(scene.id, { audio_muted: !scene.audio_muted })}
                    >
                      {scene.audio_muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
                      {scene.audio_muted ? "Mudo" : `${Math.round(scene.audio_volume * 100)}%`}
                    </button>
                    {av && (
                      <button className="btn btn-sm" onClick={() => setPreviewUrl(av.preview_url)}>
                        Prévia
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {previewUrl && (
          <div style={{ marginTop: 14 }}>
            <StudioPlayer key={previewUrl} src={previewUrl} label="Player de vídeo" />
          </div>
        )}
      </div>

      <div className="grid-2">
        <div className="panel">
          <div className="panel-header">
            <h3 className="panel-title">
              <Music size={16} style={{ verticalAlign: "middle", marginRight: 6 }} />
              Áudio, Narração e Trilha
            </h3>
          </div>

          <div className="card-list">
            <div className="field">
              <label>Modo de áudio da montagem</label>
              <select
                className="select"
                value={audioMode}
                onChange={(e) => setAudioMode(e.target.value as ProjectDetail["audio_mode"])}
              >
                <option value="generated">Áudio gerado nas cenas (quando disponível)</option>
                <option value="muted">Vídeo sem áudio</option>
                <option value="user_narration">Narração enviada pelo usuário</option>
                <option value="user_soundtrack">Trilha enviada pelo usuário</option>
                <option value="mixed">Mixar cenas + narração + trilha</option>
              </select>
            </div>

            <div className="grid-2">
              <div className="field">
                <label>Transição entre cenas</label>
                <select
                  className="select"
                  value={transitionType}
                  onChange={(e) => setTransitionType(e.target.value as "cut" | "fade")}
                >
                  <option value="cut">Corte direto (recomendado para extensões)</option>
                  <option value="fade">Fade suave (xfade)</option>
                </select>
              </div>
              {transitionType === "fade" && (
                <div className="field">
                  <label>Duração do fade (s)</label>
                  <input
                    className="input"
                    type="number"
                    step="0.1"
                    min={0.1}
                    max={3}
                    value={transitionDur}
                    onChange={(e) => setTransitionDur(Number(e.target.value))}
                  />
                </div>
              )}
            </div>

            <div className="card-item">
              <div className="row-between" style={{ marginBottom: 8 }}>
                <strong>Narração enviada pelo usuário</strong>
                <input
                  ref={narrInputRef}
                  type="file"
                  accept=".mp3,.wav,.m4a,.aac,.ogg,.flac"
                  style={{ display: "none" }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) onUploadAudio("narration", f);
                    e.target.value = "";
                  }}
                />
                <button className="btn btn-sm" onClick={() => narrInputRef.current?.click()}>
                  Enviar áudio
                </button>
              </div>
              {narrAsset ? (
                <div className="row-between">
                  <span className="muted">{narrAsset.filename}</span>
                  <button className="btn btn-danger btn-sm" onClick={() => onDeleteAsset(narrAsset.id)}>
                    <Trash2 size={13} />
                  </button>
                </div>
              ) : (
                <div className="muted">Nenhuma narração enviada.</div>
              )}
              <div className="field" style={{ marginTop: 8 }}>
                <label>Volume da narração ({Math.round(narrVol * 100)}%)</label>
                <input
                  type="range"
                  min={0}
                  max={2}
                  step={0.05}
                  value={narrVol}
                  onChange={(e) => setNarrVol(Number(e.target.value))}
                />
              </div>
            </div>

            <div className="card-item">
              <div className="row-between" style={{ marginBottom: 8 }}>
                <strong>Trilha sonora enviada pelo usuário</strong>
                <input
                  ref={musicInputRef}
                  type="file"
                  accept=".mp3,.wav,.m4a,.aac,.ogg,.flac"
                  style={{ display: "none" }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) onUploadAudio("soundtrack", f);
                    e.target.value = "";
                  }}
                />
                <button className="btn btn-sm" onClick={() => musicInputRef.current?.click()}>
                  Enviar trilha
                </button>
              </div>
              {musicAsset ? (
                <div className="row-between">
                  <span className="muted">{musicAsset.filename}</span>
                  <button className="btn btn-danger btn-sm" onClick={() => onDeleteAsset(musicAsset.id)}>
                    <Trash2 size={13} />
                  </button>
                </div>
              ) : (
                <div className="muted">Nenhuma trilha enviada.</div>
              )}
              <div className="grid-2" style={{ marginTop: 8 }}>
                <div className="field">
                  <label>Entrada trilha (s)</label>
                  <input className="input" type="number" min={0} step="0.5" value={musicIn} onChange={(e) => setMusicIn(Number(e.target.value))} />
                </div>
                <div className="field">
                  <label>Saída trilha (s)</label>
                  <input className="input" type="number" min={0} step="0.5" placeholder="Automático" value={musicOut} onChange={(e) => setMusicOut(e.target.value)} />
                </div>
                <div className="field">
                  <label>Fade-in (s)</label>
                  <input className="input" type="number" min={0} step="0.5" value={musicFadeIn} onChange={(e) => setMusicFadeIn(Number(e.target.value))} />
                </div>
                <div className="field">
                  <label>Fade-out (s)</label>
                  <input className="input" type="number" min={0} step="0.5" value={musicFadeOut} onChange={(e) => setMusicFadeOut(Number(e.target.value))} />
                </div>
              </div>
              <div className="field" style={{ marginTop: 8 }}>
                <label>Volume da trilha ({Math.round(musicVol * 100)}%)</label>
                <input
                  type="range"
                  min={0}
                  max={2}
                  step={0.05}
                  value={musicVol}
                  onChange={(e) => setMusicVol(Number(e.target.value))}
                />
              </div>
            </div>

            <div className="alert">
              <span>
                <strong>Narração gerada (TTS):</strong> {systemStatus?.optional_services.tts.message}
              </span>
            </div>
          </div>
        </div>

        <div className="panel">
          <div className="panel-header">
            <h3 className="panel-title">
              <Type size={16} style={{ verticalAlign: "middle", marginRight: 6 }} />
              Textos e Legendas na Montagem ({project.overlays.length})
            </h3>
          </div>

          <div className="alert" style={{ marginBottom: 12 }}>
            <span>
              Textos e legendas são compostos via FFmpeg na montagem final para garantir ortografia exata.{" "}
              {systemStatus?.optional_services.transcription.message}
            </span>
          </div>

          <div className="card-list" style={{ marginBottom: 14 }}>
            <div className="grid-3">
              <div className="field">
                <label>Tipo</label>
                <select className="select" value={ovKind} onChange={(e) => setOvKind(e.target.value as "title" | "subtitle" | "text")}>
                  <option value="title">Título</option>
                  <option value="subtitle">Legenda</option>
                  <option value="text">Texto curto</option>
                </select>
              </div>
              <div className="field">
                <label>Início (s)</label>
                <input className="input" type="number" min={0} step="0.5" value={ovStart} onChange={(e) => setOvStart(Number(e.target.value))} />
              </div>
              <div className="field">
                <label>Duração (s)</label>
                <input className="input" type="number" min={0.5} step="0.5" value={ovDur} onChange={(e) => setOvDur(Number(e.target.value))} />
              </div>
            </div>

            <div className="field">
              <label>Conteúdo do texto</label>
              <input
                className="input"
                placeholder="Digite o título ou legenda exata..."
                value={ovText}
                onChange={(e) => setOvText(e.target.value)}
              />
            </div>

            <div className="grid-3">
              <div className="field">
                <label>Posição</label>
                <select className="select" value={ovPos} onChange={(e) => setOvPos(e.target.value as typeof ovPos)}>
                  <option value="bottom">Inferior central</option>
                  <option value="top">Superior central</option>
                  <option value="center">Centro</option>
                  <option value="top_left">Superior esquerdo</option>
                  <option value="bottom_left">Inferior esquerdo</option>
                </select>
              </div>
              <div className="field">
                <label>Animação</label>
                <select className="select" value={ovAnim} onChange={(e) => setOvAnim(e.target.value as typeof ovAnim)}>
                  <option value="fade">Fade</option>
                  <option value="slide_up">Deslizamento (baixo → cima)</option>
                  <option value="slide_left">Deslizamento (direita → esquerda)</option>
                  <option value="none">Sem animação</option>
                </select>
              </div>
              <div className="field">
                <label>Tamanho / Cor</label>
                <div className="row-gap">
                  <input className="input" style={{ width: 72 }} type="number" min={14} max={100} value={ovSize} onChange={(e) => setOvSize(Number(e.target.value))} />
                  <input type="color" value={ovColor} onChange={(e) => setOvColor(e.target.value)} style={{ height: 38, width: 46, background: "transparent", border: "none" }} />
                </div>
              </div>
            </div>

            <button
              className="btn btn-primary"
              disabled={!ovText.trim()}
              onClick={async () => {
                await onAddOverlay({
                  kind: ovKind,
                  text: ovText.trim(),
                  start_sec: ovStart,
                  duration_sec: ovDur,
                  position: ovPos,
                  font_size: ovSize,
                  color: ovColor,
                  animation: ovAnim,
                });
                setOvText("");
              }}
            >
              <Plus size={15} />
              Adicionar texto / legenda
            </button>
          </div>

          <div className="card-list">
            {project.overlays.map((ov) => (
              <div key={ov.id} className="card-item row-between">
                <div>
                  <div className="row-gap">
                    <span className="badge badge-purple">{ov.kind}</span>
                    <strong>{ov.text}</strong>
                  </div>
                  <div className="muted">
                    {ov.start_sec}s → {(ov.start_sec + ov.duration_sec).toFixed(1)}s • {ov.position} • {ov.animation} • {ov.font_size}px
                  </div>
                </div>
                <button className="btn btn-danger btn-sm" onClick={() => onDeleteOverlay(ov.id)}>
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
