import { errorLabel } from "@naelao/http";
// 11.G5: platform-operator incident records. Mounted under the admin Worker's secret check.
import { Hono } from "hono";

const SEVERITIES = ["minor", "major", "maintenance"];
const STATES = ["investigating", "identified", "monitoring", "resolved"];
// The ids the public status page lists (workers/router/src/public-status.ts).
const COMPONENTS = ["router", "shell", "sign_in", "chat", "scheduled_jobs", "platform_dependencies"];

const text = (value: unknown, max: number): string | null =>
  typeof value === "string" && value.trim() && value.trim().length <= max ? value.trim() : null;

const addUpdate = (db: D1Database, updateId: string, incidentId: string, state: string, message: string, now: string) =>
  db.prepare("INSERT INTO status_incident_updates (id, incident_id, state, message, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(updateId, incidentId, state, message, now);

export interface IncidentUpdate { id: string; title: string; state: string; message: string }
type Bindings = { PLATFORM_DB: D1Database; onUpdate?: ((update: IncidentUpdate) => void) | undefined };

// The write has happened by now, so telling subscribers must never fail it.
function tell(env: Bindings, update: IncidentUpdate) {
  try { env.onUpdate?.(update); } catch (error) { console.error("incident_notify_failed", errorLabel(error)); }
}

export const incidents = new Hono<{ Bindings: Bindings }>();

incidents.get("/admin/incidents", async (c) => {
  const { results } = await c.env.PLATFORM_DB.prepare("SELECT * FROM status_incidents ORDER BY started_at DESC LIMIT ?").bind(100).all();
  return c.json({ data: results });
});

incidents.post("/admin/incidents", async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
  const title = text(body.title, 200);
  const message = text(body.message, 2000);
  const severity = SEVERITIES.find((v) => v === body.severity);
  const state = STATES.find((v) => v === (body.state ?? "investigating"));
  const components = Array.isArray(body.components) && body.components.every((v) => COMPONENTS.includes(v as string)) ? body.components as string[] : [];
  if (!title || !message || !severity || !state || state === "resolved" || !components.length) {
    return c.json({ error_code: "bad_request", message: `title, message, severity (${SEVERITIES.join("|")}) and components (${COMPONENTS.join(", ")}) are required; a new incident is not resolved` }, 400);
  }
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const updateId = crypto.randomUUID();
  await c.env.PLATFORM_DB.batch([
    c.env.PLATFORM_DB.prepare(
      "INSERT INTO status_incidents (id, title, severity, state, components_json, started_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(id, title, severity, state, JSON.stringify(components), now, now, now),
    addUpdate(c.env.PLATFORM_DB, updateId, id, state, message, now),
  ]);
  tell(c.env, { id: updateId, title, state, message });
  return c.json({ id, state }, 201);
});

incidents.post("/admin/incidents/:id/updates", async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
  const state = STATES.find((v) => v === body.state);
  const message = text(body.message, 2000);
  if (!state || !message) return c.json({ error_code: "bad_request", message: `state (${STATES.join("|")}) and message are required` }, 400);
  const id = c.req.param("id");
  const incident = await c.env.PLATFORM_DB.prepare("SELECT id, title FROM status_incidents WHERE id = ?").bind(id).first<{ title: string }>();
  if (!incident) {
    return c.json({ error_code: "not_found", message: "Incident not found" }, 404);
  }
  const now = new Date().toISOString();
  const updateId = crypto.randomUUID();
  await c.env.PLATFORM_DB.batch([
    c.env.PLATFORM_DB.prepare("UPDATE status_incidents SET state = ?, resolved_at = ?, updated_at = ? WHERE id = ?")
      .bind(state, state === "resolved" ? now : null, now, id),
    addUpdate(c.env.PLATFORM_DB, updateId, id, state, message, now),
  ]);
  tell(c.env, { id: updateId, title: incident.title, state, message });
  return c.json({ id, state }, 201);
});
