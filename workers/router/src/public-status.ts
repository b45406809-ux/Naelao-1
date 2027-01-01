// 11.G5: public status built from the synthetic probes and the operator's incidents. Only what anyone may see:
// no probe addresses, error text or operator identity.

import { errorLabel } from "@naelao/http";
import { createLogger } from "@naelao/logger";

const COMPONENTS = [
  { id: "router", name: "API", check: "router_health" },
  { id: "shell", name: "App", check: "shell_page" },
  { id: "sign_in", name: "Sign-in", check: "sign_in" },
  { id: "chat", name: "Chat", check: "chat_service" },
  { id: "scheduled_jobs", name: "Scheduled jobs", check: "scheduled_jobs" },
  { id: "platform_dependencies", name: "Platform services", check: "platform_dependencies" },
] as const;

type ComponentStatus = "operational" | "degraded" | "down" | "unknown";
/** A probe older than this says nothing about now (the slowest schedule is 5 minutes). */
const STALE_MS = 20 * 60_000;
const DAY_MS = 86_400_000;

interface DailyRow { check_name: string; day: string; total: number; ok: number; last_success: number; last_at: string }
interface IncidentRow { id: string; title: string; severity: string; state: string; components_json: string; started_at: string; resolved_at: string | null }
interface UpdateRow { incident_id: string; state: string; message: string; created_at: string }

const percent = (ok: number, total: number) => total ? Math.floor((ok / total) * 10_000) / 100 : null;

function componentList(json: string): string[] {
  try { const value = JSON.parse(json) as unknown; return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []; }
  catch { return []; }
}

async function read(db: D1Database, now: number) {
  const since = new Date(now - 29 * DAY_MS).toISOString().slice(0, 10);
  const recent = new Date(now - 14 * DAY_MS).toISOString();
  const shown = "state != 'resolved' OR resolved_at >= ?";
  const [daily, incidents, updates] = await Promise.all([
    db.prepare("SELECT check_name, day, total, ok, last_success, last_at FROM synthetic_daily WHERE day >= ? ORDER BY day").bind(since).all<DailyRow>(),
    db.prepare(`SELECT id, title, severity, state, components_json, started_at, resolved_at FROM status_incidents WHERE ${shown} ORDER BY started_at DESC LIMIT 20`).bind(recent).all<IncidentRow>(),
    db.prepare(`SELECT incident_id, state, message, created_at FROM status_incident_updates WHERE incident_id IN (SELECT id FROM status_incidents WHERE ${shown}) ORDER BY created_at DESC LIMIT 200`).bind(recent).all<UpdateRow>(),
  ]);
  const listed = incidents.results.map(({ components_json, id, title, severity, state, started_at, resolved_at }) => ({
    id, title, severity, state, started_at, resolved_at, components: componentList(components_json),
    updates: updates.results.filter((u) => u.incident_id === id).map(({ state, message, created_at }) => ({ state, message, created_at })),
  }));
  const components = COMPONENTS.map(({ id, name, check }) => {
    const days = daily.results.filter((row) => row.check_name === check);
    const latest = days[days.length - 1];
    const fresh = latest && now - Date.parse(latest.last_at) <= STALE_MS;
    const affected = listed.some((i) => i.state !== "resolved" && i.components.includes(id));
    const status: ComponentStatus = fresh && !latest.last_success ? "down" : affected ? "degraded" : fresh ? "operational" : "unknown";
    return {
      id, name, status,
      uptime_pct: percent(days.reduce((sum, d) => sum + d.ok, 0), days.reduce((sum, d) => sum + d.total, 0)),
      days: days.map((d) => ({ day: d.day, uptime_pct: percent(d.ok, d.total) })),
    };
  });
  const has = (status: ComponentStatus) => components.some((c) => c.status === status);
  const overall: ComponentStatus = has("down") ? "down" : has("degraded") ? "degraded" : has("operational") ? "operational" : "unknown";
  return { generated_at: new Date(now).toISOString(), overall, components, incidents: listed };
}

// Anyone can call this, so one isolate reads the database at most twice a minute.
const cache = new WeakMap<D1Database, { until: number; value: Awaited<ReturnType<typeof read>> }>();

export async function publicStatus(db: D1Database) {
  const now = Date.now();
  const hit = cache.get(db);
  if (hit && hit.until > now) return hit.value;
  try {
    const value = await read(db, now);
    cache.set(db, { until: now + 30_000, value });
    return value;
  } catch (error) {
    createLogger("router").error("status read failed", { error: errorLabel(error) });
    return null;
  }
}
