// frontend/src/components/SettingsTab.tsx
import React, { useState } from "react";
import { CheckCircle2, KeyRound, Save, ShieldAlert } from "lucide-react";
import type { SystemStatus } from "../types";

interface Props {
  systemStatus: SystemStatus;
  uiScale: number;
  onChangeUiScale: (scale: number) => void;
  onSaveSettings: (payload: Record<string, unknown>) => Promise<void>;
}

const SCALE_PRESETS = [0.8, 0.9, 1.0, 1.1, 1.25];

export const SettingsTab: React.FC<Props> = ({ systemStatus, uiScale, onChangeUiScale, onSaveSettings }) => {
  const [provider, setProvider] = useState(systemStatus.settings.provider);
  const [modelId, setModelId] = useState(systemStatus.settings.omni_model_id);
  const [plannerModel, setPlannerModel] = useState(systemStatus.settings.planner_model_id);
  const [region, setRegion] = useState(systemStatus.settings.region);
  const [concurrency, setConcurrency] = useState(systemStatus.settings.max_concurrency);
  const [timeoutSec, setTimeoutSec] = useState(systemStatus.settings.request_timeout_seconds);
  const [newApiKey, setNewApiKey] = useState("");
  const [gcpProject, setGcpProject] = useState(systemStatus.settings.google_cloud_project || "");
  const [gcpLocation, setGcpLocation] = useState(systemStatus.settings.google_cloud_location);
  const [saving, setSaving] = useState(false);

  const selectedProvider =
    systemStatus.providers.find((p) => p.provider_id === provider) || systemStatus.active_provider_status;

  const handleSave = async () => {
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        provider,
        omni_model_id: modelId,
        planner_model_id: plannerModel,
        region,
        max_concurrency: Number(concurrency),
        request_timeout_seconds: Number(timeoutSec),
        google_cloud_project: gcpProject,
        google_cloud_location: gcpLocation,
      };
      if (newApiKey.trim()) {
        payload.gemini_api_key = newApiKey.trim();
      }
      await onSaveSettings(payload);
      setNewApiKey(""); // Nunca mantém a chave visível após salvar
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="card-list">
      <div className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Aparência e Escala da Interface</h2>
            <p className="panel-subtitle">
              Ajuste o tamanho geral do painel para o seu monitor. A escolha é salva automaticamente.
            </p>
          </div>
          <span className="badge badge-purple">{Math.round(uiScale * 100)}%</span>
        </div>

        <div className="row-between">
          <div className="row-gap">
            {SCALE_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                className={`btn btn-sm ${Math.abs(uiScale - preset) < 0.01 ? "btn-primary" : ""}`}
                onClick={() => onChangeUiScale(preset)}
              >
                {Math.round(preset * 100)}%
              </button>
            ))}
          </div>
          <div className="row-gap" style={{ minWidth: 200 }}>
            <input
              type="range"
              min={0.75}
              max={1.35}
              step={0.05}
              value={uiScale}
              aria-label="Escala da interface"
              style={{ flex: 1, accentColor: "var(--accent)" }}
              onChange={(e) => onChangeUiScale(Number(e.target.value))}
            />
            <button type="button" className="btn btn-sm" onClick={() => onChangeUiScale(1.0)}>
              Padrão
            </button>
          </div>
        </div>
      </div>

      <div className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Configurações do Provedor e Servidor</h2>
            <p className="panel-subtitle">
              Chaves e credenciais permanecem exclusivamente no servidor e nunca são exibidas completas após salvas.
            </p>
          </div>
          <button className="btn btn-primary" onClick={handleSave} disabled={saving}>
            <Save size={15} />
            Salvar configurações
          </button>
        </div>

        <div
          className={`alert ${
            selectedProvider.state === "pronto"
              ? "alert-success"
              : selectedProvider.state === "demonstracao_local"
              ? "alert-warning"
              : "alert-danger"
          }`}
          style={{ marginBottom: 16 }}
        >
          {selectedProvider.state === "pronto" ? <CheckCircle2 size={18} /> : <ShieldAlert size={18} />}
          <div>
            <strong>{selectedProvider.display_name}</strong> — Estado:{" "}
            <code>{selectedProvider.state}</code>
            <div style={{ marginTop: 4 }}>{selectedProvider.summary}</div>
          </div>
        </div>

        <div className="grid-3" style={{ marginBottom: 16 }}>
          <div className="field">
            <label>Provedor padrão</label>
            <select className="select" value={provider} onChange={(e) => setProvider(e.target.value)}>
              <option value="gemini_api">Gemini API (SDK google-genai • Interactions API)</option>
              <option value="google_cloud">Google Cloud / Enterprise</option>
              {systemStatus.settings.allow_demo_mode && (
                <option value="demo_local">MODO DEMONSTRAÇÃO LOCAL (FFmpeg)</option>
              )}
            </select>
          </div>

          <div className="field">
            <label>Identificador do modelo de vídeo</label>
            <input className="input" value={modelId} onChange={(e) => setModelId(e.target.value)} />
          </div>

          <div className="field">
            <label>Modelo de texto para planejamento</label>
            <input className="input" value={plannerModel} onChange={(e) => setPlannerModel(e.target.value)} />
          </div>
        </div>

        <div className="grid-3" style={{ marginBottom: 16 }}>
          <div className="field">
            <label>Região (código país, ex: BR, US)</label>
            <input className="input" value={region} onChange={(e) => setRegion(e.target.value)} />
          </div>
          <div className="field">
            <label>Concorrência máxima da fila</label>
            <input className="input" type="number" min={1} max={8} value={concurrency} onChange={(e) => setConcurrency(Number(e.target.value))} />
          </div>
          <div className="field">
            <label>Tempo limite por requisição (s)</label>
            <input className="input" type="number" min={60} max={3600} value={timeoutSec} onChange={(e) => setTimeoutSec(Number(e.target.value))} />
          </div>
        </div>

        <div className="grid-2" style={{ marginBottom: 16 }}>
          <div className="field">
            <label>
              <KeyRound size={13} style={{ verticalAlign: "middle", marginRight: 4 }} />
              GEMINI_API_KEY (salva:{" "}
              {systemStatus.settings.gemini_api_key_configured
                ? systemStatus.settings.gemini_api_key_masked
                : "não configurada"}
              )
            </label>
            <input
              className="input"
              type="password"
              placeholder="Cole nova chave apenas para atualizar no servidor..."
              value={newApiKey}
              onChange={(e) => setNewApiKey(e.target.value)}
            />
          </div>

          <div className="field">
            <label>Google Cloud (apenas se usar provedor Google Cloud)</label>
            <div className="grid-2">
              <input className="input" placeholder="GOOGLE_CLOUD_PROJECT" value={gcpProject} onChange={(e) => setGcpProject(e.target.value)} />
              <input className="input" placeholder="us-central1" value={gcpLocation} onChange={(e) => setGcpLocation(e.target.value)} />
            </div>
          </div>
        </div>

        <div className="card-item">
          <strong>Instruções de habilitação ({selectedProvider.display_name})</strong>
          <ul style={{ margin: "8px 0 0", paddingLeft: 20, color: "var(--text-secondary)", fontSize: "0.86rem" }}>
            {selectedProvider.setup_instructions.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ul>
        </div>
      </div>

      <div className="grid-2">
        <div className="panel">
          <h3 className="panel-title" style={{ marginBottom: 10 }}>
            Limites e Capacidades do Provedor Selecionado
          </h3>
          <div className="card-list" style={{ fontSize: "0.86rem", color: "var(--text-secondary)" }}>
            <div>
              <strong>API oficial:</strong> {selectedProvider.capabilities.official_api_type}
            </div>
            <div>
              <strong>Resoluções:</strong> {selectedProvider.capabilities.supported_resolutions.join(", ")} •{" "}
              <strong>Proporções:</strong> {selectedProvider.capabilities.supported_aspect_ratios.join(", ")}
            </div>
            <div>
              <strong>Duração por cena:</strong> {selectedProvider.capabilities.min_scene_duration_sec}s–
              {selectedProvider.capabilities.max_scene_duration_sec}s (padrão{" "}
              {selectedProvider.capabilities.default_scene_duration_sec}s)
            </div>
            <div>
              <strong>Extensão:</strong>{" "}
              {selectedProvider.capabilities.supports_extension
                ? `${selectedProvider.capabilities.extension_min_sec}s–${selectedProvider.capabilities.extension_max_sec}s por turno, janela de contexto ${selectedProvider.capabilities.extension_context_window_sec}s, limite acumulado de ${selectedProvider.capabilities.max_sequence_cumulative_sec}s por sequência`
                : "Não suportada"}
            </div>
            <div>
              <strong>Referências:</strong> até {selectedProvider.capabilities.max_reference_images} imagens; vídeos de
              referência (nova geração): até {selectedProvider.capabilities.max_reference_videos_short} (3s–10s) /{" "}
              {selectedProvider.capabilities.max_reference_videos_long} (11s–15s)
            </div>
            <div className="alert alert-warning">
              <span>{selectedProvider.capabilities.regional_restrictions_note}</span>
            </div>
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {selectedProvider.capabilities.limitations.map((lim, idx) => (
                <li key={idx}>{lim}</li>
              ))}
            </ul>
          </div>
        </div>

        <div className="panel">
          <h3 className="panel-title" style={{ marginBottom: 10 }}>
            Mídia (FFmpeg/FFprobe) e Armazenamento
          </h3>
          <div className="card-list" style={{ fontSize: "0.86rem", color: "var(--text-secondary)" }}>
            <div className="row-between">
              <span>FFmpeg</span>
              <span className={systemStatus.media_tools.ffmpeg_available ? "badge badge-success" : "badge badge-danger"}>
                {systemStatus.media_tools.ffmpeg_available ? "Disponível" : "Ausente"}
              </span>
            </div>
            <div className="row-between">
              <span>FFprobe</span>
              <span className={systemStatus.media_tools.ffprobe_available ? "badge badge-success" : "badge badge-danger"}>
                {systemStatus.media_tools.ffprobe_available ? "Disponível" : "Ausente"}
              </span>
            </div>
            {systemStatus.media_tools.ffmpeg_version && (
              <div className="muted">{systemStatus.media_tools.ffmpeg_version}</div>
            )}
            <div>
              <strong>Diretório de dados isolado:</strong> <code>{systemStatus.settings.data_dir}</code>
            </div>
            <div className="alert">
              <span>
                <strong>TTS:</strong> {systemStatus.optional_services.tts.message}
              </span>
            </div>
            <div className="alert">
              <span>
                <strong>Transcrição:</strong> {systemStatus.optional_services.transcription.message}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
