import { StudioPlayer } from "./StudioPlayer";
// frontend/src/components/ScenesTab.tsx
import React, { useState } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, Play, Plus, RefreshCw, Save, Trash2 } from "lucide-react";
import type { ProjectDetail, SceneItem } from "../types";

interface Props {
  project: ProjectDetail;
  onUpdateScene: (sceneId: string, payload: Record<string, unknown>) => Promise<void>;
  onAddScene: (payload: Record<string, unknown>) => Promise<void>;
  onDeleteScene: (sceneId: string) => Promise<void>;
  onReorderScenes: (ids: string[]) => Promise<void>;
  onRegenerateScene: (sceneId: string) => Promise<void>;
  onRegenerateStale: () => Promise<void>;
  onStartFromScene: (sceneId: string) => Promise<void>;
}

const SCENE_BADGE: Record<string, { label: string; cls: string }> = {
  pendente: { label: "Pendente", cls: "badge" },
  processando: { label: "Processando", cls: "badge badge-warning" },
  concluido: { label: "Concluído", cls: "badge badge-success" },
  falhou: { label: "Falhou", cls: "badge badge-danger" },
  cancelado: { label: "Cancelado", cls: "badge badge-warning" },
};

const SceneCard: React.FC<{
  scene: SceneItem;
  isFirst: boolean;
  isLast: boolean;
  onSave: (payload: Record<string, unknown>) => Promise<void>;
  onMove: (dir: -1 | 1) => Promise<void>;
  onDelete: () => Promise<void>;
  onRegenerate: () => Promise<void>;
  onStartFromHere: () => Promise<void>;
}> = ({ scene, isFirst, isLast, onSave, onMove, onDelete, onRegenerate, onStartFromHere }) => {
  const [expanded, setExpanded] = useState(false);
  const [title, setTitle] = useState(scene.title);
  const [prompt, setPrompt] = useState(scene.prompt);
  const [visual, setVisual] = useState(scene.visual_description);
  const [envChar, setEnvChar] = useState(scene.environment_characters);
  const [camera, setCamera] = useState(scene.camera_framing);
  const [lighting, setLighting] = useState(scene.lighting_style);
  const [dialogue, setDialogue] = useState(scene.dialogue_audio);
  const [continuity, setContinuity] = useState(scene.continuity_state);
  const [duration, setDuration] = useState(scene.planned_duration_sec);
  const [mode, setMode] = useState(scene.continuation_mode);
  const [saving, setSaving] = useState(false);

  const badge = SCENE_BADGE[scene.status] || { label: scene.status, cls: "badge" };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave({
        title,
        prompt,
        visual_description: visual,
        environment_characters: envChar,
        camera_framing: camera,
        lighting_style: lighting,
        dialogue_audio: dialogue,
        continuity_state: continuity,
        planned_duration_sec: Number(duration) || 10,
        continuation_mode: mode,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="card-item">
      <div className="row-between" style={{ marginBottom: 10 }}>
        <div className="row-gap">
          <span className="badge badge-purple">Cena {scene.order_index}</span>
          <strong>{scene.title}</strong>
          <span className={badge.cls}>{badge.label}</span>
          <span className="badge">{scene.planned_duration_sec}s previstos</span>
          {scene.depends_on_scene_id && <span className="badge">Depende da anterior</span>}
          {scene.stale && (
            <span className="badge badge-warning" title={scene.stale_reason}>
              <AlertTriangle size={12} /> Desatualizada
            </span>
          )}
        </div>

        <div className="row-gap">
          <button className="btn btn-sm" disabled={isFirst} onClick={() => onMove(-1)} title="Mover para cima">
            <ArrowUp size={13} />
          </button>
          <button className="btn btn-sm" disabled={isLast} onClick={() => onMove(1)} title="Mover para baixo">
            <ArrowDown size={13} />
          </button>
          <button className="btn btn-sm" onClick={() => setExpanded((v) => !v)}>
            {expanded ? "Recolher detalhes" : "Editar plano"}
          </button>
          <button className="btn btn-sm" onClick={onStartFromHere} title="Iniciar fila a partir desta cena">
            <Play size={13} />
            A partir daqui
          </button>
          <button className="btn btn-primary btn-sm" onClick={onRegenerate}>
            <RefreshCw size={13} />
            {scene.versions.length > 0 ? "Regenerar" : "Gerar"}
          </button>
          <button className="btn btn-danger btn-sm" onClick={onDelete}>
            <Trash2 size={13} />
          </button>
        </div>
      </div>

      {scene.stale && (
        <div className="alert alert-warning" style={{ marginBottom: 10 }}>
          <AlertTriangle size={16} />
          <span>{scene.stale_reason || "Uma cena anterior foi alterada. Regenere se desejar atualizar a continuidade."}</span>
        </div>
      )}

      {scene.error_message && (
        <div className="alert alert-danger" style={{ marginBottom: 10 }}>
          <span>{scene.error_message}</span>
        </div>
      )}

      {scene.script_excerpt && (
        <p className="muted" style={{ margin: "0 0 10px" }}>
          <strong>Roteiro:</strong> {scene.script_excerpt}
        </p>
      )}

      <div className="field" style={{ marginBottom: 10 }}>
        <label>Prompt de geração / continuação</label>
        <textarea
          className="textarea"
          style={{ minHeight: 74 }}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
      </div>

      {expanded && (
        <div className="card-list" style={{ marginBottom: 12 }}>
          <div className="grid-3">
            <div className="field">
              <label>Título da cena</label>
              <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
            </div>
            <div className="field">
              <label>Duração prevista (3s–15s)</label>
              <input
                className="input"
                type="number"
                min={3}
                max={15}
                value={duration}
                onChange={(e) => setDuration(Number(e.target.value))}
              />
            </div>
            <div className="field">
              <label>Tipo de transição / continuidade</label>
              <select
                className="select"
                value={mode}
                onChange={(e) => setMode(e.target.value as SceneItem["continuation_mode"])}
              >
                <option value="new_scene">Corte / nova cena independente</option>
                <option value="continue">Continuação direta (extensão)</option>
                <option value="reference_video">Nova sequência com vídeo de referência (R2V)</option>
                <option value="last_frame">Nova sequência com último quadro + referências</option>
              </select>
            </div>
          </div>

          <div className="grid-2">
            <div className="field">
              <label>Descrição visual e ação</label>
              <textarea className="textarea" value={visual} onChange={(e) => setVisual(e.target.value)} />
            </div>
            <div className="field">
              <label>Ambiente, personagens e figurinos</label>
              <textarea className="textarea" value={envChar} onChange={(e) => setEnvChar(e.target.value)} />
            </div>
          </div>

          <div className="grid-3">
            <div className="field">
              <label>Enquadramento e câmera</label>
              <input className="input" value={camera} onChange={(e) => setCamera(e.target.value)} />
            </div>
            <div className="field">
              <label>Iluminação e estilo</label>
              <input className="input" value={lighting} onChange={(e) => setLighting(e.target.value)} />
            </div>
            <div className="field">
              <label>Diálogo, narração e sons desejados</label>
              <input className="input" value={dialogue} onChange={(e) => setDialogue(e.target.value)} />
            </div>
          </div>

          <div className="field">
            <label>Estado preservado da cena anterior</label>
            <input className="input" value={continuity} onChange={(e) => setContinuity(e.target.value)} />
          </div>
        </div>
      )}

      <div className="row-between">
        <div className="row-gap">
          {scene.versions.length > 0 && (
            <select
              className="select"
              style={{ width: "auto" }}
              value={scene.active_version_id || ""}
              onChange={(e) => onSave({ active_version_id: e.target.value })}
            >
              {scene.versions.map((v) => (
                <option key={v.id} value={v.id}>
                  v{v.version_number} • {v.duration_sec}s • seq #{v.sequence_index} ({v.operation_mode})
                </option>
              ))}
            </select>
          )}
        </div>
        <button className="btn btn-sm" onClick={handleSave} disabled={saving}>
          <Save size={14} />
          Salvar alterações
        </button>
      </div>

      {scene.active_version && (
        <div style={{ marginTop: 12 }}>
          <StudioPlayer key={scene.active_version.preview_url} src={scene.active_version.preview_url} label="Player de vídeo" />
          {scene.active_version.continuity_notice && (
            <div className="muted" style={{ marginTop: 6 }}>
              {scene.active_version.continuity_notice}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export const ScenesTab: React.FC<Props> = ({
  project,
  onUpdateScene,
  onAddScene,
  onDeleteScene,
  onReorderScenes,
  onRegenerateScene,
  onRegenerateStale,
  onStartFromScene,
}) => {
  const staleCount = project.scenes.filter((s) => s.stale).length;

  const moveScene = async (index: number, dir: -1 | 1) => {
    const next = [...project.scenes];
    const target = index + dir;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    await onReorderScenes(next.map((s) => s.id));
  };

  return (
    <div className="card-list">
      <div className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Plano de Cenas ({project.scenes.length})</h2>
            <p className="panel-subtitle">
              Edite descrições, prompts e continuidade antes ou depois de gerar. Versões anteriores ficam salvas.
            </p>
          </div>
          <div className="row-gap">
            {staleCount > 0 && (
              <button className="btn btn-primary" onClick={onRegenerateStale}>
                <RefreshCw size={15} />
                Regenerar {staleCount} cena(s) desatualizada(s)
              </button>
            )}
            <button
              className="btn"
              onClick={() =>
                onAddScene({
                  title: `Cena ${project.scenes.length + 1}`,
                  prompt: "Descreva a ação visual contínua desta cena.",
                  planned_duration_sec: project.default_scene_duration || 10,
                  continuation_mode: project.scenes.length === 0 ? "new_scene" : "continue",
                })
              }
            >
              <Plus size={15} />
              Adicionar cena manual
            </button>
          </div>
        </div>

        <div className="alert alert-purple">
          <span>
            Aviso de continuidade: a geração de vídeo por IA é probabilística e não garante personagens ou cenários
            idênticos entre cenas. Ao atingir o limite de duração acumulada de uma sequência, o sistema inicia
            automaticamente uma nova sequência com aviso explícito.
          </span>
        </div>
      </div>

      {project.scenes.length === 0 ? (
        <div className="panel">
          <div className="muted">
            Nenhuma cena criada. Volte à aba Roteiro para gerar o plano automaticamente ou clique em “Adicionar cena manual”.
          </div>
        </div>
      ) : (
        project.scenes.map((scene, idx) => (
          <SceneCard
            key={`${scene.id}_${scene.updated_at}`}
            scene={scene}
            isFirst={idx === 0}
            isLast={idx === project.scenes.length - 1}
            onSave={(payload) => onUpdateScene(scene.id, payload)}
            onMove={(dir) => moveScene(idx, dir)}
            onDelete={() => onDeleteScene(scene.id)}
            onRegenerate={() => onRegenerateScene(scene.id)}
            onStartFromHere={() => onStartFromScene(scene.id)}
          />
        ))
      )}
    </div>
  );
};
