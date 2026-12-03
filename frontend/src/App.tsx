// frontend/src/App.tsx
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Archive, PanelLeftClose, PanelLeftOpen, LogIn, Sparkles, Trash2,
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
  const [sidebarClosed, setSidebarClosed] = useState(() => localStorage.getItem("studio-sidebar-closed") === "true");
  const [uiScale, setUiScale] = useState(() => {
    const saved = Number(localStorage.getItem("studio-ui-scale"));
    return Number.isFinite(saved) && saved >= 0.75 && saved <= 1.35 ? saved : 1.0;
  });
  const [flowConnectedLocal, setFlowConnectedLocal] = useState(false);
  const [archivedView, setArchivedView] = useState(false);
  const [chatMenu, setChatMenu] = useState<{ project: ProjectSummary; x: number; y: number } | null>(null);
  const [deleteChat, setDeleteChat] = useState<ProjectSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const deleteDialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    localStorage.setItem("studio-sidebar-closed", String(sidebarClosed));
  }, [sidebarClosed]);

  useEffect(() => {
    localStorage.setItem("studio-ui-scale", String(uiScale));
    (document.documentElement.style as CSSStyleDeclaration & { zoom?: string }).zoom = String(uiScale);
  }, [uiScale]);

  useEffect(() => {
    const dialog = deleteDialog.current;
    if (deleteChat && dialog && !dialog.open) dialog.showModal();
    if (!deleteChat && dialog?.open) dialog.close();
  }, [deleteChat]);

  useEffect(() => {
    const close = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest(".chat-context-menu")) setChatMenu(null);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setChatMenu(null); };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", escape);
    };
  }, []);

  const [showSplash, setShowSplash] = useState(true);
  const [tab, setTab] = useState<TabId>("estudio");
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [activeProject, setActiveProject] = useState<ProjectDetail | null>(null);
  const selectedProject = useRef<string | null>(null);
  const [toast, setToast] = useState<{ kind: "info" | "error" | "success" | "warning"; text: string } | null>(null);

  const showToast = useCallback((kind: "info" | "error" | "success" | "warning", text: string) => {
    setToast({ kind, text });
  }, []);

  useEffect(() => {
    const onError = (event: Event) => showToast("error", (event as CustomEvent<string>).detail || "Não foi possível abrir o Chrome.");
    const onFlowConnected = () => setFlowConnectedLocal(true);
    window.addEventListener("desktop-error", onError);
    window.addEventListener("flow-connected", onFlowConnected);
    return () => {
      window.removeEventListener("desktop-error", onError);
      window.removeEventListener("flow-connected", onFlowConnected);
    };
  }, [showToast]);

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
    async (id: string, select = true) => {
      if (select) selectedProject.current = id;
      try {
        const detail = await api.getProject(id);
        if (selectedProject.current === id) setActiveProject(detail);
      } catch (err) {
        showToast("error", (err as Error).message);
      }
    },
    [showToast]
  );

  useEffect(() => {
    refreshSystem();
    refreshProjects().then((list) => {
      const first = list.find(project => !project.archived);
      if (first) loadProject(first.id);
    });
  }, [refreshSystem, refreshProjects, loadProject]);

  useEffect(() => {
    if (!activeProject) return;
    const hasActiveJobs = activeProject.jobs.some(
      (j) => j.status === "pendente" || j.status === "processando"
    );
    if (!hasActiveJobs) return;
    const timer = window.setInterval(() => {
      loadProject(activeProject.id, false);
      refreshProjects();
    }, 1800);
    return () => window.clearInterval(timer);
  }, [activeProject, loadProject, refreshProjects]);

  const changeChat = async (project: ProjectSummary, action: "archive" | "delete") => {
    try {
      if (action === "archive") await api.setProjectArchived(project.id, !project.archived);
      else await api.deleteProject(project.id);
      if (selectedProject.current === project.id) {
        selectedProject.current = null;
        setActiveProject(null);
        setTab("estudio");
      }
      await refreshProjects();
      showToast("success", action === "delete" ? "Chat excluído." : project.archived ? "Chat restaurado." : "Chat arquivado.");
    } catch (err) {
      showToast("error", (err as Error).message);
    }
  };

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
    selectedProject.current = created.id;
    setActiveProject(created);
    await refreshProjects();
    return created;
  };

  const handleQuickCreateVideo = async () => {
    try {
      const created = await api.createProject({
        title: `Novo vídeo ${projects.length + 1}`,
      });
      selectedProject.current = created.id;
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

      const response = await api.autoProduce(proj.id, {
        provider: "flow_chrome",
        prompt: opts.prompt,
        scene_duration_sec: opts.durationSec,
        target_duration_seconds: opts.autoFullVideo ? opts.targetTotalSec : null,
        aspect_ratio: opts.aspectRatio,
        resolution: opts.resolution,
        auto_export: true,
      });
      if (selectedProject.current === proj.id) setActiveProject(response.project);
      await refreshProjects();
      showToast("info", `${response.enqueued_jobs.length} cena(s) na fila do Flow. Acompanhe a aprovação de créditos no painel.`);
    } catch (err) {
      showToast("error", (err as Error).message);
      throw err;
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

      <div className={"app-shell" + (sidebarClosed ? " sidebar-collapsed" : "")} style={{ flex: 1, minHeight: 0, height: "auto" }}>
      <aside id="studio-sidebar" className="sidebar" style={{ height: "100%" }}>
        <div className="brand-row">
          <span className="brand-wordmark">Omni Story Studio</span>
          <button className="btn btn-sm sidebar-toggle" type="button" aria-controls="studio-sidebar"
            aria-expanded={!sidebarClosed} title={sidebarClosed ? "Expandir barra lateral" : "Recolher barra lateral"}
            aria-label={sidebarClosed ? "Expandir barra lateral" : "Recolher barra lateral"}
            onClick={() => setSidebarClosed(value => !value)}>
            {sidebarClosed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
          </button>
        </div>

        <button className="btn btn-primary" style={{ width: "100%" }} onClick={handleQuickCreateVideo} aria-label="Criar vídeo" title="Criar vídeo">
          <Plus size={15} strokeWidth={1.75} />
          <span className="sidebar-text">Criar vídeo</span>
        </button>

        <button className="btn" aria-label="Abrir Google Flow" title="Abrir Google Flow" onClick={() => {
          if (window.ipc) window.ipc.postMessage("open_flow");
          else showToast("warning", "Abra o aplicativo desktop para usar o Flow integrado.");
        }}><Sparkles size={15} /><span className="sidebar-text">Abrir Google Flow</span></button>
        <button
          className="btn btn-sm"
          title={flowConnectedLocal || systemStatus?.flow_connected ? "Conectado ao Flow pelo Chrome" : "Entrar no Flow pelo Chrome"}
          aria-label={flowConnectedLocal || systemStatus?.flow_connected ? "Conectado" : "Entrar no Flow pelo Chrome"}
          onClick={() => window.ipc?.postMessage("login_flow")}
        >
          {flowConnectedLocal || systemStatus?.flow_connected ? (
            <>
              <span className="status-dot ok" />
              <span className="sidebar-text">Conectado</span>
            </>
          ) : (
            <>
              <LogIn size={15} />
              <span className="sidebar-text">Entrar no Flow pelo Chrome</span>
            </>
          )}
        </button>
        <div className="sidebar-project-filter">
          <span className="sidebar-section-label">{archivedView ? "Chats arquivados" : "Vídeos"}</span>
          <button type="button" className="btn btn-sm" aria-pressed={archivedView}
            aria-label={archivedView ? "Mostrar chats ativos" : "Mostrar chats arquivados"}
            title={archivedView ? "Mostrar chats ativos" : "Mostrar chats arquivados"}
            onClick={() => { setArchivedView(value => !value); setChatMenu(null); }}>
            {archivedView ? <MessageSquare size={15} /> : <Archive size={15} />}
          </button>
        </div>
        <div className="thread-list">
          {!projects.some(project => Boolean(project.archived) === archivedView) ? (
            <div className="muted" style={{ padding: "4px 8px" }}>
              Nenhum projeto salvo
            </div>
          ) : (
            projects.filter(project => Boolean(project.archived) === archivedView).map((p) => {
              const isSelected = p.id === activeProject?.id;
              return (
                <button
                  key={p.id}
                  data-chat-item="true"
                  className={`thread-item ${isSelected ? "active" : ""}`}
                  onClick={async () => {
                    await loadProject(p.id);
                    setTab("estudio");
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    setChatMenu({
                      project: p,
                      x: Math.min(event.clientX, window.innerWidth - 185),
                      y: Math.min(event.clientY, window.innerHeight - 104),
                    });
                  }}
                >
                  <MessageSquare size={15} className="thread-symbol" />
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
                title={item.label}
                aria-label={item.label}
                onClick={() => setTab(item.id)}
              >
                {item.icon}
                <span className="sidebar-text">{item.label}</span>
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

      {chatMenu && (
        <div className="context-menu chat-context-menu" role="menu" aria-label={chatMenu.project.title}
          style={{ left: chatMenu.x, top: chatMenu.y }}>
          <button type="button" role="menuitem" autoFocus onClick={() => {
            setChatMenu(null);
            void changeChat(chatMenu.project, "archive");
          }}><Archive size={15} /> {chatMenu.project.archived ? "Restaurar chat" : "Arquivar chat"}</button>
          <button type="button" role="menuitem" className="chat-delete-action" onClick={() => {
            setDeleteChat(chatMenu.project);
            setChatMenu(null);
          }}><Trash2 size={15} /> Excluir chat</button>
        </div>
      )}
      <dialog className="chat-delete-dialog" ref={deleteDialog} aria-labelledby="chat-delete-title"
        onCancel={event => { event.preventDefault(); if (!deleting) setDeleteChat(null); }}>
        <h2 id="chat-delete-title">Excluir chat?</h2>
        <p>O chat <strong>{deleteChat?.title}</strong> e seus arquivos serão excluídos permanentemente.</p>
        <div className="row-gap">
          <button type="button" className="btn" autoFocus disabled={deleting} onClick={() => setDeleteChat(null)}>Cancelar</button>
          <button type="button" className="btn btn-primary chat-delete-confirm" disabled={deleting}
            onClick={async () => {
              if (!deleteChat) return;
              setDeleting(true);
              try { await changeChat(deleteChat, "delete"); setDeleteChat(null); }
              finally { setDeleting(false); }
            }}>Excluir chat</button>
        </div>
      </dialog>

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
            onImportSceneVideo={async (sceneId, file) => {
              if (!activeProject) return;
              const id = activeProject.id;
              try {
                const form = new FormData();
                form.append("file", file);
                const response = await fetch("/api/projects/" + id + "/scenes/" + sceneId + "/import-video",
                  { method: "POST", body: form });
                const body = await response.json();
                if (!response.ok) throw new Error(body.detail || "Falha ao importar vídeo.");
                if (selectedProject.current === id) setActiveProject(body);
                showToast("success", "Vídeo importado para a cena.");
              } catch (err) {
                showToast("error", (err as Error).message);
              }
            }}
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
                    selectedProject.current = created.id;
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
                  uiScale={uiScale}
                  onChangeUiScale={setUiScale}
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

      {chatMenu && (
        <div
          className="context-menu chat-context-menu"
          role="menu"
          style={{ left: chatMenu.x, top: chatMenu.y }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <button
            type="button"
            role="menuitem"
            onClick={async () => {
              const target = chatMenu.project;
              setChatMenu(null);
              try {
                const updated = await api.updateProject(target.id, { archived: !target.archived });
                if (activeProject?.id === target.id) setActiveProject(updated);
                await refreshProjects();
                showToast("info", target.archived ? "Chat restaurado" : "Chat arquivado");
              } catch (err) {
                showToast("error", (err as Error).message);
              }
            }}
          >
            <Archive size={14} strokeWidth={1.5} />
            <span>{chatMenu.project.archived ? "Desarquivar" : "Arquivar"}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="chat-delete-action"
            onClick={() => {
              const target = chatMenu.project;
              setChatMenu(null);
              setDeleteChat(target);
            }}
          >
            <Trash2 size={14} strokeWidth={1.5} />
            <span>Deletar</span>
          </button>
        </div>
      )}

      <dialog
        ref={deleteDialog}
        className="chat-delete-dialog"
        onCancel={(e) => {
          if (deleting) {
            e.preventDefault();
          } else {
            setDeleteChat(null);
          }
        }}
      >
        <h2>Deletar chat</h2>
        <p className="muted" style={{ marginTop: 10 }}>
          Tem certeza que deseja deletar <strong>{deleteChat?.title}</strong>? Todas as cenas e arquivos deste chat
          serão removidos.
        </p>
        <div className="row-gap">
          <button
            type="button"
            className="btn"
            disabled={deleting}
            onClick={() => setDeleteChat(null)}
          >
            Cancelar
          </button>
          <button
            type="button"
            className="btn chat-delete-confirm"
            disabled={deleting}
            onClick={async () => {
              if (!deleteChat) return;
              setDeleting(true);
              try {
                const deletedId = deleteChat.id;
                await api.deleteProject(deletedId);
                if (activeProject?.id === deletedId) {
                  selectedProject.current = null;
                  setActiveProject(null);
                }
                await refreshProjects();
                setDeleteChat(null);
                showToast("info", "Chat deletado");
              } catch (err) {
                showToast("error", (err as Error).message);
              } finally {
                setDeleting(false);
              }
            }}
          >
            {deleting ? "Deletando..." : "Confirmar"}
          </button>
        </div>
      </dialog>
    </div>
  );
}
