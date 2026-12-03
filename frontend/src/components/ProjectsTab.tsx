// frontend/src/components/ProjectsTab.tsx
import React, { useEffect, useRef, useState } from "react";
import { Copy, Film, FolderOpen, Plus, Trash2 } from "lucide-react";
import type { ProjectSummary } from "../types";

interface Props {
  projects: ProjectSummary[];
  activeProjectId: string | null;
  onCreate: (title: string) => Promise<void>;
  onSelect: (id: string) => Promise<void>;
  onDuplicate: (id: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onRename: (id: string, title: string) => Promise<void>;
  onQuickCreateVideo: () => void;
}

const STATUS_LABEL: Record<string, { text: string; cls: string }> = {
  rascunho: { text: "Rascunho", cls: "badge" },
  planejado: { text: "Planejado", cls: "badge badge-purple" },
  produzindo: { text: "Produzindo", cls: "badge badge-warning" },
  em_andamento: { text: "Em andamento", cls: "badge badge-purple" },
  concluido: { text: "Concluído", cls: "badge badge-success" },
  atencao: { text: "Requer atenção", cls: "badge badge-danger" },
};

export const ProjectsTab: React.FC<Props> = ({
  projects,
  activeProjectId,
  onCreate,
  onSelect,
  onDuplicate,
  onDelete,
  onRename,
  onQuickCreateVideo,
}) => {
  const [newTitle, setNewTitle] = useState("");
  const [busy, setBusy] = useState(false);

  const [renameTarget, setRenameTarget] = useState<ProjectSummary | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const renameDialogRef = useRef<HTMLDialogElement>(null);

  const [deleteTarget, setDeleteTarget] = useState<ProjectSummary | null>(null);
  const deleteDialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dlg = renameDialogRef.current;
    if (renameTarget && dlg && !dlg.open) dlg.showModal();
    if (!renameTarget && dlg?.open) dlg.close();
  }, [renameTarget]);

  useEffect(() => {
    const dlg = deleteDialogRef.current;
    if (deleteTarget && dlg && !dlg.open) dlg.showModal();
    if (!deleteTarget && dlg?.open) dlg.close();
  }, [deleteTarget]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = newTitle.trim() || `Novo Vídeo ${projects.length + 1}`;
    setBusy(true);
    try {
      await onCreate(title);
      setNewTitle("");
    } finally {
      setBusy(false);
    }
  };

  const confirmRename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameTarget || !renameValue.trim()) return;
    setBusy(true);
    try {
      await onRename(renameTarget.id, renameValue.trim());
      setRenameTarget(null);
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      await onDelete(deleteTarget.id);
      setDeleteTarget(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card-list">
      <div className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Estúdio de Roteiros para Vídeos Longos</h2>
            <p className="panel-subtitle">
              Transforme roteiros em cenas contínuas com Gemini Omni Flash, edite na linha do tempo e exporte em MP4.
            </p>
          </div>
          <button className="btn btn-primary" onClick={onQuickCreateVideo}>
            <Film size={16} />
            Criar vídeo
          </button>
        </div>

        <form onSubmit={handleCreate} className="row-gap">
          <input
            className="input"
            style={{ flex: 1, minWidth: 220 }}
            placeholder="Título do novo projeto (ex: Documentário sobre a Amazônia)"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
          />
          <button className="btn btn-primary" type="submit" disabled={busy}>
            <Plus size={16} />
            Novo projeto
          </button>
        </form>
      </div>

      <div className="panel">
        <div className="panel-header">
          <h3 className="panel-title">Meus Projetos ({projects.length})</h3>
        </div>

        {projects.length === 0 ? (
          <div className="alert">
            <span>Nenhum projeto salvo ainda. Crie um novo projeto acima ou clique em “Criar vídeo”.</span>
          </div>
        ) : (
          <div className="card-list">
            {projects.map((p) => {
              const st = STATUS_LABEL[p.status] || { text: p.status, cls: "badge" };
              const isSelected = p.id === activeProjectId;
              return (
                <div
                  key={p.id}
                  className="card-item"
                  style={isSelected ? { borderColor: "var(--accent)" } : undefined}
                >
                  <div className="row-between">
                    <div>
                      <div className="row-gap">
                        <strong>{p.title}</strong>
                        <span className={st.cls}>{st.text}</span>
                        {p.provider === "demo_local" && (
                          <span className="badge badge-warning">DEMONSTRAÇÃO LOCAL</span>
                        )}
                      </div>
                      <div className="muted" style={{ marginTop: 4 }}>
                        {p.aspect_ratio} • {p.resolution} • Cenas: {p.completed_scene_count ?? 0}/{p.scene_count ?? 0} •
                        Atualizado em {new Date(p.updated_at).toLocaleString("pt-BR")}
                      </div>
                    </div>

                    <div className="row-gap">
                      <button className="btn btn-primary btn-sm" onClick={() => onSelect(p.id)}>
                        <FolderOpen size={14} />
                        Abrir
                      </button>
                      <button
                        className="btn btn-sm"
                        type="button"
                        onClick={() => {
                          setRenameTarget(p);
                          setRenameValue(p.title);
                        }}
                      >
                        Renomear
                      </button>
                      <button className="btn btn-sm" type="button" onClick={() => onDuplicate(p.id)} title="Duplicar projeto">
                        <Copy size={14} />
                        Duplicar
                      </button>
                      <button
                        className="btn btn-danger btn-sm"
                        type="button"
                        onClick={() => setDeleteTarget(p)}
                        title="Excluir projeto"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <dialog
        ref={renameDialogRef}
        className="chat-delete-dialog"
        onCancel={(e) => {
          if (busy) e.preventDefault();
          else setRenameTarget(null);
        }}
      >
        <form onSubmit={confirmRename}>
          <h2>Renomear projeto</h2>
          <p className="muted" style={{ marginTop: 8, marginBottom: 12 }}>
            Informe o novo título para este projeto.
          </p>
          <input
            className="input"
            autoFocus
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            placeholder="Título do projeto"
          />
          <div className="row-gap">
            <button type="button" className="btn" disabled={busy} onClick={() => setRenameTarget(null)}>
              Cancelar
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy || !renameValue.trim()}>
              {busy ? "Salvando..." : "Salvar"}
            </button>
          </div>
        </form>
      </dialog>

      <dialog
        ref={deleteDialogRef}
        className="chat-delete-dialog"
        onCancel={(e) => {
          if (busy) e.preventDefault();
          else setDeleteTarget(null);
        }}
      >
        <h2>Deletar projeto</h2>
        <p className="muted" style={{ marginTop: 10 }}>
          Tem certeza que deseja deletar <strong>{deleteTarget?.title}</strong> e todos os seus arquivos? Esta ação não
          pode ser desfeita.
        </p>
        <div className="row-gap">
          <button type="button" className="btn" disabled={busy} onClick={() => setDeleteTarget(null)}>
            Cancelar
          </button>
          <button type="button" className="btn chat-delete-confirm" disabled={busy} onClick={confirmDelete}>
            {busy ? "Deletando..." : "Confirmar"}
          </button>
        </div>
      </dialog>
    </div>
  );
};
