import { StudioPlayer } from "./StudioPlayer";
// frontend/src/components/ExportTab.tsx
import React, { useState } from "react";
import { CheckCircle2, FolderOpen, Film, AlertCircle } from "lucide-react";
import type { ProjectDetail, SystemStatus } from "../types";

interface Props {
  project: ProjectDetail;
  systemStatus: SystemStatus | null;
  onExport: (payload: { filename: string; destination_subdir: string; quality: string; overwrite: boolean }) => Promise<void>;
}

export const ExportTab: React.FC<Props> = ({ project, systemStatus, onExport }) => {
  const [filename, setFilename] = useState("video_final.mp4");
  const [subdir, setSubdir] = useState("exports");
  const [quality, setQuality] = useState<"rascunho" | "padrao" | "alta">("alta");
  const [overwrite, setOverwrite] = useState(false);
  const [busy, setBusy] = useState(false);

  const readyScenes = project.scenes.filter((s) => s.active_version).length;
  const mediaOk = Boolean(systemStatus?.media_tools.ffmpeg_available && systemStatus?.media_tools.ffprobe_available);

  return (
    <div className="card-list">
      <div className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Exportação MP4 Final</h2>
            <p className="panel-subtitle">
              Renderiza vídeo H.264, áudio AAC (quando houver) e formato de pixel yuv420p compatível com reprodutores
              comuns, com validação automática por FFprobe.
            </p>
          </div>
        </div>

        {!mediaOk && (
          <div className="alert alert-danger" style={{ marginBottom: 14 }}>
            <AlertCircle size={18} />
            <span>
              FFmpeg ou FFprobe não detectados no servidor. Instale ambos ou configure FFMPEG_PATH / FFPROBE_PATH no .env.
            </span>
          </div>
        )}

        <div className="grid-3" style={{ marginBottom: 14 }}>
          <div className="field">
            <label>Nome do arquivo MP4</label>
            <input className="input" value={filename} onChange={(e) => setFilename(e.target.value)} />
          </div>
          <div className="field">
            <label>Subpasta de destino (dentro do projeto)</label>
            <input className="input" value={subdir} onChange={(e) => setSubdir(e.target.value)} />
          </div>
          <div className="field">
            <label>Qualidade de exportação</label>
            <select className="select" value={quality} onChange={(e) => setQuality(e.target.value as typeof quality)}>
              <option value="rascunho">Rascunho (rápida, CRF 28)</option>
              <option value="padrao">Padrão (equilibrada, CRF 23)</option>
              <option value="alta">Alta (CRF 18, AAC 256k)</option>
            </select>
          </div>
        </div>

        <div className="row-between">
          <label className="row-gap" style={{ fontSize: "0.86rem", color: "var(--text-secondary)" }}>
            <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
            Autorizar sobrescrever arquivo se o nome já existir
          </label>

          <button
            className="btn btn-primary"
            disabled={busy || !mediaOk || readyScenes === 0}
            onClick={async () => {
              setBusy(true);
              try {
                await onExport({ filename, destination_subdir: subdir, quality, overwrite });
              } finally {
                setBusy(false);
              }
            }}
          >
            <Film size={16} />
            Exportar MP4 ({readyScenes} cena(s) pronta(s))
          </button>
        </div>
      </div>

      <div className="panel">
        <div className="panel-header">
          <h3 className="panel-title">Exportações do Projeto ({project.exports.length})</h3>
        </div>

        {project.exports.length === 0 ? (
          <div className="muted">Nenhuma exportação realizada ainda.</div>
        ) : (
          <div className="card-list">
            {project.exports.map((ex) => (
              <div key={ex.id} className="card-item">
                <div className="row-between" style={{ marginBottom: 8 }}>
                  <div className="row-gap">
                    <strong>{ex.filename}</strong>
                    <span
                      className={
                        ex.status === "concluido"
                          ? "badge badge-success"
                          : ex.status === "falhou"
                          ? "badge badge-danger"
                          : "badge badge-purple"
                      }
                    >
                      {ex.status}
                    </span>
                    <span className="badge">Qualidade: {ex.quality}</span>
                  </div>

                  {ex.status === "concluido" && (
                    <button type="button" className="btn btn-primary btn-sm" disabled={!window.ipc}
                      onClick={() => window.ipc?.postMessage("reveal_export:" + project.id + ":" + ex.id)}>
                      <FolderOpen size={14} />
                      Mostrar na pasta
                    </button>
                  )}
                </div>

                {(ex.status === "pendente" || ex.status === "processando") && (
                  <div style={{ marginBottom: 8 }}>
                    <div className="progress-track">
                      <div className="progress-fill" style={{ width: `${Math.min(100, Math.max(0, ex.progress_pct))}%` }} />
                    </div>
                    <div className="muted" style={{ marginTop: 4 }}>
                      Progresso real do FFmpeg: {ex.progress_pct.toFixed(1)}%
                    </div>
                  </div>
                )}

                {ex.error_message && (
                  <div className="alert alert-danger" style={{ marginTop: 8 }}>
                    <span>{ex.error_message}</span>
                  </div>
                )}

                {ex.status === "concluido" && (
                  <div className="card-list" style={{ marginTop: 10 }}>
                    <div className="alert alert-success">
                      <CheckCircle2 size={16} />
                      <span>
                        Validado com FFprobe: duração <strong>{ex.duration_sec}s</strong> • resolução{" "}
                        <strong>
                          {ex.width}x{ex.height}
                        </strong>{" "}
                        • {ex.fps} fps • áudio: <strong>{ex.has_audio ? "presente (AAC)" : "ausente"}</strong> • tamanho:{" "}
                        <strong>{((ex.size_bytes || 0) / (1024 * 1024)).toFixed(2)} MB</strong>
                      </span>
                    </div>
                    <StudioPlayer key={ex.download_url.replace(/\/download$/, "/preview")} src={ex.download_url.replace(/\/download$/, "/preview")} label="Player de vídeo" />
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
