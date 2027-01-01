// 11.G5: the team's incident records, over the existing operator routes.
import { ApiRequestError, apiFetch } from "./api";

export const SEVERITIES = [{ id: "minor", name: "Minor" }, { id: "major", name: "Major" }, { id: "maintenance", name: "Maintenance" }] as const;
export const OPEN_STATES = [{ id: "investigating", name: "Investigating" }, { id: "identified", name: "Identified" }, { id: "monitoring", name: "Monitoring" }] as const;
/** The ids the server accepts, with the names the public status page shows. */
export const AFFECTED_PARTS = [
  { id: "router", name: "API" },
  { id: "shell", name: "App" },
  { id: "sign_in", name: "Sign-in" },
  { id: "chat", name: "Chat" },
  { id: "scheduled_jobs", name: "Scheduled jobs" },
  { id: "platform_dependencies", name: "Platform services" },
] as const;

export type Severity = (typeof SEVERITIES)[number]["id"];
export type IncidentState = (typeof OPEN_STATES)[number]["id"] | "resolved";

export interface Incident {
  id: string;
  title: string;
  severity: string;
  state: string;
  components_json: string;
  started_at: string;
  resolved_at: string | null;
}

export interface IncidentDraft { title: string; message: string; severity: Severity; components: string[]; test: boolean }

const PREFIX = "TEST: ";
/** The server's limits are 200 and 2000 characters, and the test mark counts towards them. */
export const TITLE_MAX = 200 - PREFIX.length;
export const MESSAGE_MAX = 2000 - PREFIX.length;

const marked = (value: string, test: boolean) => {
  const text = value.trim();
  return test ? PREFIX + text.replace(/^test:\s*/i, "") : text;
};

export const isTest = (incident: Pick<Incident, "title">) => incident.title.startsWith(PREFIX);

export function incidentInput({ title, message, severity, components, test }: IncidentDraft) {
  return { title: marked(title, test), message: marked(message, test), severity, components };
}

export function splitIncidents(incidents: Incident[]) {
  return { open: incidents.filter((i) => i.state !== "resolved"), recent: incidents.filter((i) => i.state === "resolved").slice(0, 10) };
}

export function partNames(json: string): string {
  let ids: unknown = [];
  try { ids = JSON.parse(json); } catch { /* shown as no parts */ }
  return Array.isArray(ids) ? ids.map((id) => AFFECTED_PARTS.find((p) => p.id === id)?.name ?? String(id)).join(", ") : "";
}

export const isForbidden = (error: unknown) => error instanceof ApiRequestError && error.status === 403;

export async function listIncidents(): Promise<Incident[]> {
  return (await apiFetch<{ data: Incident[] }>("/v1/builder/operator/incidents")).data;
}

export async function createIncident(input: ReturnType<typeof incidentInput>): Promise<void> {
  await apiFetch("/v1/builder/operator/incidents", { method: "POST", body: JSON.stringify(input) });
}

/** An update on a test incident is public too, so it carries the same mark. */
export async function postIncidentUpdate(incident: Incident, state: IncidentState, message: string): Promise<void> {
  await apiFetch(`/v1/builder/operator/incidents/${encodeURIComponent(incident.id)}/updates`, {
    method: "POST", body: JSON.stringify({ state, message: marked(message, isTest(incident)) }),
  });
}
