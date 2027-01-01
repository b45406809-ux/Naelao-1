import { apiFetch, type SessionCredentials } from "./core";

// ── Nightly learning (D05.M8.10): one person's own switch, what their bot learned, and undo ─────────
export interface NightLearning { available: boolean; enabled: boolean; last_note: string | null; tips: Array<{ id: string; tip: string; status: "on" | "off" | "not_kept"; note: string; created_at: number }> }
export function getNightLearning(spaceId: string, session: SessionCredentials, projectId?: string): Promise<NightLearning> {
  const qs = projectId ? `?project_id=${encodeURIComponent(projectId)}` : "";
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/assistant/night-learning${qs}`, { session });
}
export function changeNightLearning(spaceId: string, session: SessionCredentials, body: { project_id?: string | undefined } & ({ enabled: boolean; timezone: string } | { tip_id: string; on: boolean })): Promise<NightLearning> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/assistant/night-learning`, { session, method: "POST", body: JSON.stringify(body) });
}
