// frontend/src/components/ProductionTab.tsx
import React, { useEffect, useState } from "react";
import { AlertCircle, Pause, Play, Square, Loader2 } from "lucide-react";
import { api } from "../api";
import type { PreflightInfo, ProjectDetail } from "../types";

interface Props {
  project: ProjectDetail;
  onStartAll: (regenerateCompleted?: boolean) => Promise<void>;
  onPause: () => Promise<void>;
  onResume: () => Promise<void>;
  onCancelJob: (jobId: string) => Promise<void>;
  onGoToSettings: () => void;
}

export const ProductionTab: React.FC<Props> = ({
  project,
  onStartAll,
  onPause,
  onResume,
  onCancelJob,
  onGoToSettings,
}) => {
  const [preflight, setPreflight] = useState<PreflightInfo | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.getPreflight(project.id).then(setPreflight).catch(() => setPreflight(null));
  }, [project.id, project.scenes.length, project.provider, project.resolution]);

  const activeJobs = project.jobs.filter((j) => j.job_type === "generate_scene");
  const processingJob = activeJobs.find((j) => j.status === "processando");
  const completedCount = project.scenes.filter((s) => s.status === "concluido").length;

  return (
    <div className="card-list">
      <div className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Fila de Produção</h2>
            <p className="panel-subtitle">
              Acompanhe cada cena e etapa em tempo real. Cenas dependentes são processadas sequencialmente.
            </p>
          </div>
          <div className="row-gap">
            {project.queue_paused ? (
              <button className="btn btn-primary" onClick={onResume}>
                <Play size={15} />
                Retomar fila
              </button>
            ) : (
              <button className="btn" onClick={onPause}>
                <Pause size={15} />
                Pausar agendamento
              </button>
            )}
            <button
              className="btn btn-primary"
              disabled={busy || !preflight?.provider_status.configured || project.scenes.length === 0}
              onClick={async () => {
                setBusy(true);
                try {
                  await onStartAll(false);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <Play size={15} />
              Iniciar produção ({preflight?.pending_scenes ?? 0} pendente(s))
            </button>
          </div>
        </div>

        {preflight && !preflight.provider_status.configured && (
          <div className="alert alert-danger" style={{ marginBottom: 14 }}>
            <AlertCircle size={18} />
            <div>
              <strong>Configuração necessária:</strong> {preflight.provider_status.summary}{" "}
              <button className="btn btn-sm" style={{ marginLeft: 8 }} onClick={onGoToSettings}>
                Abrir Configurações
              </button>
            </div>
          </div>
        )}

        {preflight?.provider_status.is_demo && (
          <div className="alert alert-warning" style={{ marginBottom: 14 }}>
            <AlertCircle size={18} />
            <span>
              <strong>MODO DEMONSTRAÇÃO LOCAL:</strong> os vídeos gerados nesta sessão são sintéticos (FFmpeg) apenas
              para validação local da interface e exportação. Não representa geração real do Google Gemini Omni Flash.
            </span>
          </div>
        )}

        {preflight && (
          <div className="grid-3" style={{ marginBottom: 14 }}>
            <div className="card-item">
              <div className="muted">Progresso das cenas</div>
              <div style={{ fontSize: "1.3rem", fontWeight: 700, marginTop: 4 }}>
                {completedCount} / {project.scenes.length} concluídas
              </div>
            </div>
            <div className="card-item">
              <div className="muted">Duração planejada pendente</div>
              <div style={{ fontSize: "1.3rem", fontWeight: 700, marginTop: 4 }}>
                ~{preflight.planned_duration_sec}s ({project.resolution})
              </div>
            </div>
            <div className="card-item">
              <div className="muted">Estimativa de custo</div>
              <div style={{ fontSize: "0.85rem", marginTop: 4 }}>
                {preflight.cost_estimate.message}{" "}
                <a href={preflight.cost_estimate.pricing_url} target="_blank" rel="noreferrer">
                  Ver tabela de preços
                </a>
              </div>
            </div>
          </div>
        )}

        {processingJob && (
          <div className="alert alert-purple">
            <Loader2 size={18} className="spin" />
            <div>
              <strong>Em processamento:</strong> etapa <code>{processingJob.stage}</code> (a API de vídeo não informa
              porcentagem intermediária; aguardando conclusão oficial do provedor).
            </div>
          </div>
        )}
      </div>

      <div className="panel">
        <div className="panel-header">
          <h3 className="panel-title">Tarefas na Fila ({activeJobs.length})</h3>
        </div>
        {activeJobs.length === 0 ? (
          <div className="muted">Nenhuma tarefa de geração registrada ainda.</div>
        ) : (
          <div className="card-list">
            {activeJobs.map((job) => {
              const scene = project.scenes.find((s) => s.id === job.scene_id);
              const canCancel = job.status === "pendente" || job.status === "processando";
              return (
                <div key={job.id} className="card-item">
                  <div className="row-between">
                    <div>
                      <div className="row-gap">
                        <strong>{scene ? `Cena ${scene.order_index}: ${scene.title}` : job.id}</strong>
                        <span
                          className={
                            job.status === "concluido"
                              ? "badge badge-success"
                              : job.status === "falhou"
                              ? "badge badge-danger"
                              : job.status === "processando"
                              ? "badge badge-warning"
                              : "badge"
                          }
                        >
                          {job.status}
                        </span>
                        <span className="badge">Etapa: {job.stage}</span>
                        {job.provider_dispatched === 1 && (
                          <span className="badge badge-purple">Enviado ao provedor</span>
                        )}
                      </div>
                      {job.error_message && (
                        <div style={{ color: "#fca5a5", fontSize: "0.84rem", marginTop: 6 }}>
                          {job.error_message}
                        </div>
                      )}
                    </div>

                    {canCancel && (
                      <button className="btn btn-danger btn-sm" onClick={() => onCancelJob(job.id)}>
                        <Square size={13} />
                        Cancelar
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="panel">
        <div className="panel-header">
          <h3 className="panel-title">Eventos Recentes</h3>
        </div>
        <div className="card-list" style={{ maxHeight: 280, overflowY: "auto" }}>
          {project.events.length === 0 ? (
            <div className="muted">Nenhum evento registrado.</div>
          ) : (
            project.events.map((ev) => (
              <div key={ev.id} className="row-between" style={{ fontSize: "0.85rem", padding: "6px 0", borderBottom: "1px solid var(--border-subtle)" }}>
                <span style={{ color: ev.level === "error" ? "#fca5a5" : ev.level === "warning" ? "#fcd34d" : ev.level === "success" ? "#86efac" : "var(--text-secondary)" }}>
                  {ev.message}
                </span>
                <span className="muted">{new Date(ev.created_at).toLocaleTimeString("pt-BR")}</span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
