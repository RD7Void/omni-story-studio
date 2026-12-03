// frontend/src/api.ts
import type { PreflightInfo, ProjectDetail, ProjectSummary, SystemStatus } from "./types";

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, options);
  if (!res.ok) {
    let detail = `Erro HTTP ${res.status}`;
    try {
      const data = await res.json();
      if (data?.detail) detail = typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail);
    } catch {
      // ignore json parse error
    }
    throw new Error(detail);
  }
  return res.json() as Promise<T>;
}

const jsonHeaders = { "Content-Type": "application/json" };

export const api = {
  getSystemStatus: () => request<SystemStatus>("/api/system/status"),
  updateSettings: (payload: Record<string, unknown>) =>
    request<SystemStatus>("/api/system/settings", {
      method: "PUT",
      headers: jsonHeaders,
      body: JSON.stringify(payload),
    }),

  listProjects: () => request<ProjectSummary[]>("/api/projects"),
  createProject: (payload: Record<string, unknown>) =>
    request<ProjectDetail>("/api/projects", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify(payload),
    }),
  getProject: (id: string) => request<ProjectDetail>(`/api/projects/${id}`),
  updateProject: (id: string, payload: Record<string, unknown>) =>
    request<ProjectDetail>(`/api/projects/${id}`, {
      method: "PATCH",
      headers: jsonHeaders,
      body: JSON.stringify(payload),
    }),
  duplicateProject: (id: string) =>
    request<ProjectDetail>(`/api/projects/${id}/duplicate`, { method: "POST" }),
  setProjectArchived: (id: string, archived: boolean) =>
    request<{ archived: boolean }>(`/api/projects/${id}/archive`, {
      method: "PATCH", headers: jsonHeaders, body: JSON.stringify({ archived }),
    }),
  deleteProject: (id: string) =>
    request<{ deleted: boolean }>(`/api/projects/${id}`, { method: "DELETE" }),

  importScript: async (projectId: string, file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return request<ProjectDetail>(`/api/projects/${projectId}/script/import`, {
      method: "POST",
      body: fd,
    });
  },
  planScenes: (projectId: string, useAiIfAvailable = true, replaceExisting = true) =>
    request<ProjectDetail>(`/api/projects/${projectId}/plan`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ use_ai_if_available: useAiIfAvailable, replace_existing: replaceExisting }),
    }),
  autoProduce: (projectId: string, payload: Record<string, unknown>) =>
    request<{ enqueued_jobs: string[]; provider_configured: boolean; note: string; project: ProjectDetail }>(
      `/api/projects/${projectId}/auto-produce`,
      { method: "POST", headers: jsonHeaders, body: JSON.stringify(payload) }
    ),

  uploadAsset: async (projectId: string, kind: "reference_image" | "narration" | "soundtrack", file: File) => {
    const fd = new FormData();
    fd.append("kind", kind);
    fd.append("file", file);
    return request<ProjectDetail>(`/api/projects/${projectId}/assets`, {
      method: "POST",
      body: fd,
    });
  },
  deleteAsset: (projectId: string, assetId: string) =>
    request<ProjectDetail>(`/api/projects/${projectId}/assets/${assetId}`, { method: "DELETE" }),

  createScene: (projectId: string, payload: Record<string, unknown>) =>
    request<ProjectDetail>(`/api/projects/${projectId}/scenes`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify(payload),
    }),
  updateScene: (projectId: string, sceneId: string, payload: Record<string, unknown>) =>
    request<ProjectDetail>(`/api/projects/${projectId}/scenes/${sceneId}`, {
      method: "PATCH",
      headers: jsonHeaders,
      body: JSON.stringify(payload),
    }),
  deleteScene: (projectId: string, sceneId: string) =>
    request<ProjectDetail>(`/api/projects/${projectId}/scenes/${sceneId}`, { method: "DELETE" }),
  reorderScenes: (projectId: string, sceneIds: string[]) =>
    request<ProjectDetail>(`/api/projects/${projectId}/scenes/reorder`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ scene_ids: sceneIds }),
    }),
  regenerateScene: (projectId: string, sceneId: string) =>
    request<{ enqueued_jobs: string[]; project: ProjectDetail }>(
      `/api/projects/${projectId}/scenes/${sceneId}/regenerate`,
      { method: "POST" }
    ),
  regenerateStale: (projectId: string) =>
    request<{ enqueued_jobs: string[]; project: ProjectDetail }>(
      `/api/projects/${projectId}/scenes/regenerate-stale`,
      { method: "POST" }
    ),

  getPreflight: (projectId: string) =>
    request<PreflightInfo>(`/api/projects/${projectId}/production/preflight`),
  startProduction: (projectId: string, payload: Record<string, unknown> = {}) =>
    request<{ enqueued_jobs: string[]; project: ProjectDetail }>(
      `/api/projects/${projectId}/production/start`,
      { method: "POST", headers: jsonHeaders, body: JSON.stringify(payload) }
    ),
  pauseProduction: (projectId: string) =>
    request<ProjectDetail>(`/api/projects/${projectId}/production/pause`, { method: "POST" }),
  resumeProduction: (projectId: string) =>
    request<ProjectDetail>(`/api/projects/${projectId}/production/resume`, { method: "POST" }),
  cancelJob: (projectId: string, jobId: string) =>
    request<{ cancelled_immediately: boolean; warning: string | null; message: string; project: ProjectDetail }>(
      `/api/projects/${projectId}/jobs/${jobId}/cancel`,
      { method: "POST" }
    ),

  createOverlay: (projectId: string, payload: Record<string, unknown>) =>
    request<ProjectDetail>(`/api/projects/${projectId}/overlays`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify(payload),
    }),
  deleteOverlay: (projectId: string, overlayId: string) =>
    request<ProjectDetail>(`/api/projects/${projectId}/overlays/${overlayId}`, { method: "DELETE" }),

  createExport: (projectId: string, payload: Record<string, unknown>) =>
    request<{ export_id: string; job_id: string; project: ProjectDetail }>(
      `/api/projects/${projectId}/exports`,
      { method: "POST", headers: jsonHeaders, body: JSON.stringify(payload) }
    ),
};
