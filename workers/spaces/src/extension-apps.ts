/** The accounts a person picks when they add an extension that declares `bundle.apps`. Agents checks each pick with
 * the MCP hub; the choice is kept for the workflow runner, which the extension never sees. */
import { mintInternalToken, signInternalRequest } from "@naelao/http";
import { traced } from "@naelao/tracing";
import { canUseConnection, isSignInConnection } from "@naelao/types";
import type { Env } from "./index.js";

interface AppEntry { id: string; app: string; actions: readonly string[]; changes?: readonly string[]; purpose: string; required: boolean }
export interface AppBinding { serverId: string; app: string; connectedBy: string | null; boundBy: string }
type Status = 400 | 404 | 409 | 503;

export async function checkExtensionAppChoices(env: Env, input: { tenantId: string; spaceId: string; projectId: string; userId: string;
  apps: readonly AppEntry[]; choices: unknown }): Promise<{ bindings: Record<string, AppBinding> } | { refusal: Record<string, unknown>; status: Status }> {
  const bindings: Record<string, AppBinding> = {};
  if (!input.apps.length) return { bindings };
  if (env.EXTENSION_APPS_ENABLED !== "true" || !env.AGENTS_WORKER || !env.SCRIPTS_R2) return { refusal: { error_code: "extension_apps_unavailable" }, status: 404 };
  const choices = input.choices && typeof input.choices === "object" ? input.choices as Record<string, unknown> : {};
  const unpicked = input.apps.filter(entry => entry.required && typeof choices[entry.id] !== "string");
  if (unpicked.length || !input.userId) return { refusal: { error_code: "extension_app_choice_required",
    apps: unpicked.map(entry => ({ id: entry.id, app: entry.app, purpose: entry.purpose })) }, status: 409 };
  for (const entry of input.apps) {
    const serverId = choices[entry.id];
    if (typeof serverId !== "string") continue;
    const response = await traced(env.AGENTS_WORKER).fetch(await signInternalRequest(new Request("http://agents-worker/internal/extension-app-check", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": input.tenantId,
        "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, input.tenantId) },
      body: JSON.stringify({ spaceId: input.spaceId, projectId: input.projectId, userId: input.userId, serverId, app: entry.app, actions: entry.actions, changes: entry.changes ?? [] }),
    }), env.PLATFORM_SECRET));
    const checked = await response.json<{ ok?: boolean; connectedBy?: string | null; error_code?: string; missing?: string[] }>().catch(() => null);
    if (!response.ok || !checked) return { refusal: { error_code: "extension_app_check_unavailable" }, status: 503 };
    if (checked.ok !== true) return { refusal: { error_code: checked.error_code ?? "extension_app_account_unavailable", app: entry.app,
      ...(checked.missing ? { actions: checked.missing } : {}) }, status: 409 };
    bindings[entry.id] = { serverId, app: entry.app, connectedBy: checked.connectedBy ?? null, boundBy: input.userId };
  }
  return { bindings };
}

export async function saveExtensionAppBindings(env: Env, tenantId: string, spaceId: string, installationId: string, entries: Record<string, AppBinding>): Promise<void> {
  await env.SCRIPTS_R2!.put(`extension-apps/${tenantId}/${spaceId}/${installationId}.json`, JSON.stringify({ entries }));
}

/** What to offer in the picker: accounts of each app that the Space could use without anyone's private chat. */
export async function extensionAppOptions(db: D1Database, tenantId: string, spaceId: string, apps: readonly AppEntry[]) {
  const [accounts, people] = await Promise.all([
    db.prepare("SELECT id, name, app, label, connected_by, shared, connector_provider, auth_type FROM mcp_servers WHERE space_id = ? AND tenant_id = ?")
      .bind(spaceId, tenantId).all<{ id: string; name: string; app: string | null; label: string | null; connected_by: string | null; shared: number; connector_provider: string | null; auth_type: string | null }>(),
    db.prepare("SELECT end_user_id AS userId, role FROM space_members WHERE space_id = ? AND tenant_id = ? AND suspended_at IS NULL")
      .bind(spaceId, tenantId).all<{ userId: string; role: string }>(),
  ]);
  const usable = (accounts.results ?? []).filter(row => canUseConnection({ signIn: isSignInConnection(row), shared: row.shared === 1,
    ownerId: row.connected_by, privateUserId: "", members: people.results ?? [] }));
  return apps.map(entry => ({ id: entry.id, app: entry.app, purpose: entry.purpose, required: entry.required,
    options: usable.filter(row => (row.app ?? row.name) === entry.app).map(row => ({ id: row.id, label: row.label ?? row.name })) }));
}
