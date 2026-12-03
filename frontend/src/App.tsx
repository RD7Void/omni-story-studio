// frontend/src/App.tsx
import React, { useCallback, useEffect, useState } from "react";
import {
  Download,
  FileText,
  FolderKanban,
  Layers,
  MessageSquare,
  PlayCircle,
  Plus,
  Settings,
  Sliders,
} from "lucide-react";
import { api } from "./api";
import { AssemblyTab } from "./components/AssemblyTab";
import { ChatStudioTab } from "./components/ChatStudioTab";
import { CustomTitlebar } from "./components/CustomTitlebar";
import { ExportTab } from "./components/ExportTab";
import { HalftoneReveal } from "./components/HalftoneReveal";
import { ProductionTab } from "./components/ProductionTab";
import { ProjectsTab } from "./components/ProjectsTab";
import { ScenesTab } from "./components/ScenesTab";
import { ScriptTab } from "./components/ScriptTab";
import { SettingsTab } from "./components/SettingsTab";
import { SplashScreen } from "./components/SplashScreen";
import type { ProjectDetail, ProjectSummary, SceneItem, SystemStatus, TabId } from "./types";

const NAV_ITEMS: Array<{ id: TabId; label: string; icon: React.ReactNode; needsProject?: boolean }> = [
  { id: "estudio", label: "Estúdio (Chat)", icon: <MessageSquare size={16} strokeWidth={1.5} /> },
  { id: "projetos", label: "Projetos", icon: <FolderKanban size={16} strokeWidth={1.5} /> },
  { id: "roteiro", label: "Roteiro", icon: <FileText size={16} strokeWidth={1.5} />, needsProject: true },
  { id: "cenas", label: "Cenas", icon: <Layers size={16} strokeWidth={1.5} />, needsProject: true },
  { id: "producao", label: "Produção", icon: <PlayCircle size={16} strokeWidth={1.5} />, needsProject: true },
  { id: "montagem", label: "Montagem", icon: <Sliders size={16} strokeWidth={1.5} />, needsProject: true },
  { id: "exportacao", label: "Exportação", icon: <Download size={16} strokeWidth={1.5} />, needsProject: true },
  { id: "configuracoes", label: "Configurações", icon: <Settings size={16} strokeWidth={1.5} /> },
];

export default function App() {
  const [showSplash, setShowSplash] = useState(true);
  const [tab, setTab] = useState<TabId>("estudio");
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [activeProject, setActiveProject] = useState<ProjectDetail | null>(null);
  const [toast, setToast] = useState<{ kind: "info" | "error" | "success" | "warning"; text: string } | null>(null);

  const showToast = useCallback((kind: "info" | "error" | "success" | "warning", text: string) => {
    setToast({ kind, text });
  }, []);

  const refreshSystem = useCallback(async () => {
    try {
      const st = await api.getSystemStatus();
      setSystemStatus(st);
    } catch (err) {
      showToast("error", (err as Error).message);
    }
  }, [showToast]);

  const refreshProjects = useCallback(async () => {
    try {
      const list = await api.listProjects();
      setProjects(list);
      return list;
    } catch (err) {
      showToast("error", (err as Error).message);
      return [];
    }
  }, [showToast]);

  const loadProject = useCallback(
    async (id: string) => {
      try {
        const detail = await api.getProject(id);
        setActiveProject(detail);
      } catch (err) {
        showToast("error", (err as Error).message);
      }
    },
    [showToast]
  );

  useEffect(() => {
    refreshSystem();
    refreshProjects().then((list) => {
      if (list.length > 0) {
        loadProject(list[0].id);
      }
    });
  }, [refreshSystem, refreshProjects, loadProject]);

  useEffect(() => {
    if (!activeProject) return;
    const hasActiveJobs = activeProject.jobs.some(
      (j) => j.status === "pendente" || j.status === "processando"
    );
    if (!hasActiveJobs) return;
    const timer = window.setInterval(() => {
      loadProject(activeProject.id);
      refreshProjects();
    }, 1800);
    return () => window.clearInterval(timer);
  }, [activeProject, loadProject, refreshProjects]);

  const ensureActiveProject = async (
    fallbackTitle: string,
    aspectRatio = "16:9",
    resolution = "720p",
    durationSec = 10
  ): Promise<ProjectDetail> => {
    if (activeProject) return activeProject;
    const created = await api.createProject({
      title: fallbackTitle.slice(0, 64) || `Novo vídeo ${projects.length + 1}`,
      aspect_ratio: aspectRatio,
      resolution,
      default_scene_duration: durationSec,
    });
    setActiveProject(created);
    await refreshProjects();
    return created;
  };

  const handleQuickCreateVideo = async () => {
    try {
      const created = await api.createProject({
        title: `Novo vídeo ${projects.length + 1}`,
      });
      setActiveProject(created);
      await refreshProjects();
      setTab("estudio");
      showToast("success", "Novo vídeo pronto para receber cenas ou roteiro");
    } catch (err) {
      showToast("error", (err as Error).message);
    }
  };

  const handleChatSend = async (opts: {
    prompt: string;
    durationSec: number;
    targetTotalSec: number | null;
    continuationMode: SceneItem["continuation_mode"];
    aspectRatio: string;
    resolution: string;
    autoFullVideo: boolean;
  }) => {
    try {
      const proj = await ensureActiveProject(
        opts.prompt.split("\n")[0].replace(/^#+\s*/, ""),
        opts.aspectRatio,
        opts.resolution,
        opts.durationSec
      );

      if (opts.autoFullVideo) {
        const res = await api.autoProduce(proj.id, {
          prompt: opts.prompt,
          target_duration_seconds: opts.targetTotalSec,
          scene_duration_sec: opts.durationSec,
          aspect_ratio: opts.aspectRatio,
          resolution: opts.resolution,
          auto_export: true,
        });
        setActiveProject(res.project);
        await refreshProjects();
        if (res.provider_configured) {
          showToast(
            "success",
            `${res.enqueued_jobs.length} cena(s) na fila — o MP4 final será montado automaticamente ao concluir`
          );
        } else {
          showToast("warning", `${res.note} Configure o provedor em Configurações para gerar`);
        }
        return;
      }

      const activeProviderId = proj.provider || systemStatus?.active_provider || "gemini_api";
      const isConfigured = Boolean(
        systemStatus?.providers.find((p) => p.provider_id === activeProviderId)?.configured
      );

      const sceneNum = proj.scenes.length + 1;
      const shortTitle = opts.prompt.split("\n")[0].slice(0, 56);
      const updated = await api.createScene(proj.id, {
        title: `Cena ${sceneNum} — ${shortTitle}`,
        script_excerpt: opts.prompt,
        visual_description: opts.prompt,
        prompt: opts.prompt,
        planned_duration_sec: opts.durationSec,
        continuation_mode: opts.continuationMode,
      });
      setActiveProject(updated);
      await refreshProjects();

      if (isConfigured) {
        const newest = updated.scenes[updated.scenes.length - 1];
        if (newest) {
          const started = await api.regenerateScene(proj.id, newest.id);
          setActiveProject(started.project);
        }
      } else {
        showToast("warning", "Cena salva no estúdio. Configure o provedor em Configurações para gerar");
      }
    } catch (err) {
      showToast("error", (err as Error).message);
    }
  };

  const handleChatUploadRefImage = async (file: File) => {
    try {
      const proj = await ensureActiveProject(`Novo vídeo ${projects.length + 1}`);
      const updated = await api.uploadAsset(proj.id, "reference_image", file);
      setActiveProject(updated);
      showToast("success", `Imagem "${file.name}" anexada como referência`);
    } catch (err) {
      showToast("error", (err as Error).message);
    }
  };

  const activeProviderState = systemStatus?.active_provider_status.state;
  const totalSec = (activeProject?.scenes || []).reduce(
    (acc, s) => acc + (s.active_version?.duration_sec || s.planned_duration_sec || 0),
    0
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100vh", overflow: "hidden" }}>
      {showSplash && <SplashScreen onDone={() => setShowSplash(false)} />}

      <CustomTitlebar
        title={activeProject ? `Omni Story Studio — ${activeProject.title}` : "Omni Story Studio"}
        meta={
          activeProject
            ? `${activeProject.aspect_ratio} · ${activeProject.resolution} · ${activeProject.scenes.length} cena(s) · ${Math.round(totalSec)}s`
            : undefined
        }
        onRightSlot={
          <>
            {activeProject && (
              <a
                className="btn btn-sm"
                href={`/api/projects/${activeProject.id}/metadata-export`}
                download={`${activeProject.id}_metadados.json`}
              >
                Metadados
              </a>
            )}
            <button className="btn btn-sm" onClick={() => setTab("configuracoes")}>
              <Settings size={13} strokeWidth={1.5} />
              API
            </button>
          </>
        }
      />

      <div className="app-shell" style={{ flex: 1, minHeight: 0, height: "auto" }}>
      <aside className="sidebar" style={{ height: "100%" }}>
        <div className="brand-row">
          <span className="brand-wordmark">Omni Story Studio</span>
          <button
            className="btn btn-sm"
            onClick={handleQuickCreateVideo}
            title="Novo vídeo"
            aria-label="Novo vídeo"
          >
            <Plus size={14} strokeWidth={1.75} />
          </button>
        </div>

        <button className="btn btn-primary" style={{ width: "100%" }} onClick={handleQuickCreateVideo}>
          <Plus size={15} strokeWidth={1.75} />
          Criar vídeo
        </button>

        <div className="sidebar-section-label">Vídeos</div>
        <div className="thread-list">
          {projects.length === 0 ? (
            <div className="muted" style={{ padding: "4px 8px" }}>
              Nenhum projeto salvo
            </div>
          ) : (
            projects.map((p) => {
              const isSelected = p.id === activeProject?.id;
              return (
                <button
                  key={p.id}
                  className={`thread-item ${isSelected ? "active" : ""}`}
                  onClick={async () => {
                    await loadProject(p.id);
                    if (tab === "projetos") setTab("estudio");
                  }}
                >
                  <span className="thread-title">{p.title}</span>
                  <span className="muted mono">{p.scene_count ?? 0}</span>
                </button>
              );
            })
          )}
        </div>

        <nav className="nav-list" aria-label="Navegação do estúdio">
          {NAV_ITEMS.map((item) => {
            const disabled = Boolean(item.needsProject && !activeProject);
            return (
              <button
                key={item.id}
                className={`nav-btn ${tab === item.id ? "active" : ""}`}
                disabled={disabled}
                onClick={() => setTab(item.id)}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          {systemStatus ? (
            <>
              <div className="status-line">
                <span
                  className={`status-dot ${
                    activeProviderState === "pronto"
                      ? "ok"
                      : activeProviderState === "demonstracao_local"
                      ? "warn"
                      : "err"
                  }`}
                />
                <span>
                  {activeProviderState === "pronto"
                    ? "Gemini API conectado"
                    : activeProviderState === "demonstracao_local"
                    ? "Demonstração local"
                    : "Configuração necessária"}
                </span>
              </div>
              <div className="muted mono" style={{ paddingLeft: 15 }}>
                {systemStatus.settings.omni_model_id}
              </div>
            </>
          ) : (
            <div className="status-line">
              <span className="status-dot" />
              <span>Conectando ao servidor</span>
            </div>
          )}
        </div>
      </aside>

      <div className="main-area" style={{ height: "100%" }}>
        <div className="workspace-stage">
          <HalftoneReveal imageSrc="/bg-character.jpg" dotSpacing={9} opacity={0.22} />
          <div className="workspace-layer">
        {toast && (
          <div style={{ padding: "12px 24px 0" }}>
            <div
              className={`alert ${
                toast.kind === "error"
                  ? "alert-danger"
                  : toast.kind === "warning"
                  ? "alert-warning"
                  : toast.kind === "success"
                  ? "alert-success"
                  : "alert-purple"
              } row-between`}
            >
              <span>{toast.text}</span>
              <button className="btn btn-sm" onClick={() => setToast(null)}>
                Fechar
              </button>
            </div>
          </div>
        )}

        {tab === "estudio" ? (
          <ChatStudioTab
            project={activeProject}
            systemStatus={systemStatus}
            onSendScenePrompt={handleChatSend}
            onUploadRefImage={handleChatUploadRefImage}
            onDeleteAsset={async (assetId) => {
              if (!activeProject) return;
              const updated = await api.deleteAsset(activeProject.id, assetId);
              setActiveProject(updated);
            }}
            onRegenerateScene={async (sceneId) => {
              if (!activeProject) return;
              try {
                const res = await api.regenerateScene(activeProject.id, sceneId);
                setActiveProject(res.project);
              } catch (err) {
                showToast("error", (err as Error).message);
              }
            }}
            onSelectVersion={async (sceneId, versionId) => {
              if (!activeProject) return;
              const updated = await api.updateScene(activeProject.id, sceneId, { active_version_id: versionId });
              setActiveProject(updated);
            }}
            onOpenSettings={() => setTab("configuracoes")}
            onOpenExport={() => setTab("exportacao")}
          />
        ) : (
          <div className="scroll-content">
            <main className="content">
              {tab === "projetos" && (
                <ProjectsTab
                  projects={projects}
                  activeProjectId={activeProject?.id || null}
                  onCreate={async (title) => {
                    const created = await api.createProject({ title });
                    setActiveProject(created);
                    await refreshProjects();
                    setTab("estudio");
                    showToast("success", `Projeto "${created.title}" criado`);
                  }}
                  onSelect={async (id) => {
                    await loadProject(id);
                    setTab("estudio");
                  }}
                  onDuplicate={async (id) => {
                    const dup = await api.duplicateProject(id);
                    setActiveProject(dup);
                    await refreshProjects();
                    showToast("success", `Projeto duplicado: "${dup.title}"`);
                  }}
                  onDelete={async (id) => {
                    await api.deleteProject(id);
                    if (activeProject?.id === id) setActiveProject(null);
                    await refreshProjects();
                    showToast("info", "Projeto excluído");
                  }}
                  onRename={async (id, title) => {
                    const updated = await api.updateProject(id, { title });
                    if (activeProject?.id === id) setActiveProject(updated);
                    await refreshProjects();
                  }}
                  onQuickCreateVideo={handleQuickCreateVideo}
                />
              )}

              {tab === "roteiro" && activeProject && (
                <ScriptTab
                  project={activeProject}
                  systemStatus={systemStatus}
                  onUpdate={async (payload) => {
                    try {
                      const updated = await api.updateProject(activeProject.id, payload);
                      setActiveProject(updated);
                      await refreshProjects();
                      showToast("success", "Roteiro salvo");
                    } catch (err) {
                      showToast("error", (err as Error).message);
                    }
                  }}
                  onImportScript={async (file) => {
                    try {
                      const updated = await api.importScript(activeProject.id, file);
                      setActiveProject(updated);
                      showToast("success", `Arquivo "${file.name}" importado`);
                    } catch (err) {
                      showToast("error", (err as Error).message);
                    }
                  }}
                  onUploadRefImage={async (file) => {
                    try {
                      const updated = await api.uploadAsset(activeProject.id, "reference_image", file);
                      setActiveProject(updated);
                      showToast("success", `Imagem "${file.name}" adicionada`);
                    } catch (err) {
                      showToast("error", (err as Error).message);
                    }
                  }}
                  onDeleteAsset={async (assetId) => {
                    const updated = await api.deleteAsset(activeProject.id, assetId);
                    setActiveProject(updated);
                  }}
                  onPlanScenes={async (useAi) => {
                    try {
                      const updated = await api.planScenes(activeProject.id, useAi, true);
                      setActiveProject(updated);
                      await refreshProjects();
                      setTab("cenas");
                      showToast("success", updated.planner_note || "Plano de cenas gerado");
                    } catch (err) {
                      showToast("error", (err as Error).message);
                    }
                  }}
                />
              )}

              {tab === "cenas" && activeProject && (
                <ScenesTab
                  project={activeProject}
                  onUpdateScene={async (sceneId, payload) => {
                    try {
                      const updated = await api.updateScene(activeProject.id, sceneId, payload);
                      setActiveProject(updated);
                      showToast("success", "Cena atualizada");
                    } catch (err) {
                      showToast("error", (err as Error).message);
                    }
                  }}
                  onAddScene={async (payload) => {
                    const updated = await api.createScene(activeProject.id, payload);
                    setActiveProject(updated);
                  }}
                  onDeleteScene={async (sceneId) => {
                    const updated = await api.deleteScene(activeProject.id, sceneId);
                    setActiveProject(updated);
                  }}
                  onReorderScenes={async (ids) => {
                    const updated = await api.reorderScenes(activeProject.id, ids);
                    setActiveProject(updated);
                  }}
                  onRegenerateScene={async (sceneId) => {
                    try {
                      const res = await api.regenerateScene(activeProject.id, sceneId);
                      setActiveProject(res.project);
                      setTab("estudio");
                    } catch (err) {
                      showToast("error", (err as Error).message);
                    }
                  }}
                  onRegenerateStale={async () => {
                    try {
                      const res = await api.regenerateStale(activeProject.id);
                      setActiveProject(res.project);
                      setTab("producao");
                    } catch (err) {
                      showToast("error", (err as Error).message);
                    }
                  }}
                  onStartFromScene={async (sceneId) => {
                    try {
                      const res = await api.startProduction(activeProject.id, { start_scene_id: sceneId });
                      setActiveProject(res.project);
                      setTab("producao");
                    } catch (err) {
                      showToast("error", (err as Error).message);
                    }
                  }}
                />
              )}

              {tab === "producao" && activeProject && (
                <ProductionTab
                  project={activeProject}
                  onStartAll={async (regen) => {
                    try {
                      const res = await api.startProduction(activeProject.id, {
                        regenerate_completed: Boolean(regen),
                      });
                      setActiveProject(res.project);
                      showToast("success", `${res.enqueued_jobs.length} cena(s) enfileirada(s)`);
                    } catch (err) {
                      showToast("error", (err as Error).message);
                    }
                  }}
                  onPause={async () => {
                    const updated = await api.pauseProduction(activeProject.id);
                    setActiveProject(updated);
                    showToast("warning", "Agendamento pausado");
                  }}
                  onResume={async () => {
                    const updated = await api.resumeProduction(activeProject.id);
                    setActiveProject(updated);
                    showToast("success", "Agendamento retomado");
                  }}
                  onCancelJob={async (jobId) => {
                    try {
                      const res = await api.cancelJob(activeProject.id, jobId);
                      setActiveProject(res.project);
                      showToast(res.warning ? "warning" : "info", res.message);
                    } catch (err) {
                      showToast("error", (err as Error).message);
                    }
                  }}
                  onGoToSettings={() => setTab("configuracoes")}
                />
              )}

              {tab === "montagem" && activeProject && (
                <AssemblyTab
                  project={activeProject}
                  systemStatus={systemStatus}
                  onUpdateProject={async (payload) => {
                    const updated = await api.updateProject(activeProject.id, payload);
                    setActiveProject(updated);
                    showToast("success", "Montagem salva");
                  }}
                  onUpdateScene={async (sceneId, payload) => {
                    const updated = await api.updateScene(activeProject.id, sceneId, payload);
                    setActiveProject(updated);
                  }}
                  onUploadAudio={async (kind, file) => {
                    try {
                      const updated = await api.uploadAsset(activeProject.id, kind, file);
                      setActiveProject(updated);
                      showToast("success", `Áudio "${file.name}" enviado`);
                    } catch (err) {
                      showToast("error", (err as Error).message);
                    }
                  }}
                  onDeleteAsset={async (assetId) => {
                    const updated = await api.deleteAsset(activeProject.id, assetId);
                    setActiveProject(updated);
                  }}
                  onAddOverlay={async (payload) => {
                    const updated = await api.createOverlay(activeProject.id, payload);
                    setActiveProject(updated);
                    showToast("success", "Texto adicionado à montagem");
                  }}
                  onDeleteOverlay={async (overlayId) => {
                    const updated = await api.deleteOverlay(activeProject.id, overlayId);
                    setActiveProject(updated);
                  }}
                />
              )}

              {tab === "exportacao" && activeProject && (
                <ExportTab
                  project={activeProject}
                  systemStatus={systemStatus}
                  onExport={async (payload) => {
                    try {
                      const res = await api.createExport(activeProject.id, payload);
                      setActiveProject(res.project);
                      showToast("info", "Exportação MP4 iniciada");
                    } catch (err) {
                      showToast("error", (err as Error).message);
                    }
                  }}
                />
              )}

              {tab === "configuracoes" && systemStatus && (
                <SettingsTab
                  systemStatus={systemStatus}
                  onSaveSettings={async (payload) => {
                    try {
                      const st = await api.updateSettings(payload);
                      setSystemStatus(st);
                      showToast("success", "Configurações salvas no servidor");
                    } catch (err) {
                      showToast("error", (err as Error).message);
                    }
                  }}
                />
              )}
            </main>
          </div>
        )}
          </div>
        </div>
      </div>
      </div>
    </div>
  );
}
