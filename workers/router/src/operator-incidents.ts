// 11.G5: the admin Worker has no public address, so platform operators write incidents here, behind the same
// operator gate as dependency health.
import { incidents, type IncidentUpdate } from "../../admin/src/incidents";

export async function operatorIncidents(request: Request, db: D1Database, gate: () => Promise<Response>,
  onUpdate?: (update: IncidentUpdate) => void): Promise<Response> {
  const allowed = await gate();
  if (!allowed.ok) return allowed;
  const url = new URL(request.url);
  url.pathname = url.pathname.replace(/^(?:\/v1)?\/builder\/operator\/incidents/, "/admin/incidents");
  // In-process call, not a binding: `request` keeps it out of the trace-propagation lint.
  return incidents.request(new Request(url, request), undefined, { PLATFORM_DB: db, onUpdate });
}
