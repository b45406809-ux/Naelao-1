/** An extension's ask to send or change something through an account picked at install (spec Part 36 B). Nothing
 * happens until an owner, an admin or whoever shared the account says yes in Approvals, unless they allowed a number a
 * day for that action. A request is handed to the app at most once. */
import { boundExtensionAccount, declaredApps } from "./extension-apps.js";
import type { ScriptEngineEnv } from "../script-engine/types.js";

export type ChangeStatus = "waiting" | "done" | "failed" | "declined" | "expired" | "unknown";
export interface ChangeRow {
  tenant_id: string; space_id: string; installation_id: string; request_key: string; request_id: string; project_id: string;
  agent_id: string; agent_do_id: string; actor_id: string; entry_id: string; app: string; action: string;
  params_json: string; summary: string; status: ChangeStatus; approval_id: string | null; created_at: string;
}

const MAX_PARAMS_BYTES = 8 * 1024;
const MAX_WAITING_PER_INSTALLATION = 20;

export interface ChangeHost {
  env: ScriptEngineEnv; db: D1Database; bucket: R2Bucket;
  /** `mcp.call` under the workflow's bot. A yes or an allowance stands in for its ask-first permission; a
   * read-only permission still refuses. */
  call(params: { server: string; tool: string; params: Record<string, unknown> }): Promise<{ ok?: boolean }>;
}

async function currentStatus(db: D1Database, row: ChangeRow, approvalStatus: (id: string) => Promise<string | undefined>): Promise<ChangeStatus> {
  if (row.status !== "waiting" || !row.approval_id) return row.status;
  const decided = await approvalStatus(row.approval_id);
  const status = decided === "rejected" ? "declined" : decided === "timeout" || decided === "expired" ? "expired" : null;
  if (!status) return row.status;
  await db.prepare("UPDATE extension_app_changes SET status=?,decided_at=? WHERE tenant_id=? AND space_id=? AND request_id=? AND status='waiting'")
    .bind(status, new Date().toISOString(), row.tenant_id, row.space_id, row.request_id).run();
  return status;
}

export async function requestExtensionChange(host: ChangeHost, input: {
  installationId: string; projectId: string; manifest: unknown; agentId: string; agentDoId: string; actorId: string;
  params: Record<string, unknown>;
  approvalStatus(approvalId: string): Promise<string | undefined>;
  /** Puts it in Approvals and tells the people who can decide. */
  ask(request: { requestId: string; server: string; tool: string; params: Record<string, unknown>; summary: string;
    connectedBy: string | null }): Promise<string>;
}): Promise<{ ok: true; request_id: string; status: ChangeStatus }> {
  const { env, db } = host, { app: entryId, action, params: sent, summary, key } = input.params;
  const entry = declaredApps(input.manifest).find(item => item.id === entryId);
  if (!entry || typeof action !== "string" || !entry.changes?.includes(action)) throw new Error("extension_app_change_not_declared");
  const params = sent && typeof sent === "object" && !Array.isArray(sent) ? sent as Record<string, unknown> : {};
  const paramsJson = JSON.stringify(params);
  if (typeof summary !== "string" || !summary.trim() || summary.length > 200) throw new Error("extension_app_change_summary_required");
  if (typeof key !== "string" || !/^[A-Za-z0-9._:@-]{1,96}$/.test(key)) throw new Error("extension_app_change_key_required");
  if (new TextEncoder().encode(paramsJson).byteLength > MAX_PARAMS_BYTES) throw new Error("extension_app_change_too_large");

  const find = () => db.prepare("SELECT * FROM extension_app_changes WHERE tenant_id=? AND space_id=? AND installation_id=? AND request_key=?")
    .bind(env.tenantId, env.spaceId, input.installationId, key).first<ChangeRow>();
  const before = await find();
  if (before) return { ok: true, request_id: before.request_id, status: await currentStatus(db, before, input.approvalStatus) };

  const row = await boundExtensionAccount({ env, db, bucket: host.bucket, installationId: input.installationId, entry });
  const waiting = await db.prepare("SELECT COUNT(*) AS count FROM extension_app_changes WHERE tenant_id=? AND space_id=? AND installation_id=? AND status='waiting' AND created_at>?")
    .bind(env.tenantId, env.spaceId, input.installationId, new Date(Date.now() - 7 * 86_400_000).toISOString()).first<{ count: number }>();
  if ((waiting?.count ?? 0) >= MAX_WAITING_PER_INSTALLATION) throw new Error("extension_app_change_too_many_waiting");

  const requestId = crypto.randomUUID(), now = new Date().toISOString();
  const inserted = await db.prepare(`INSERT OR IGNORE INTO extension_app_changes (tenant_id,space_id,installation_id,request_key,request_id,project_id,
    agent_id,agent_do_id,actor_id,entry_id,app,action,params_json,summary,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(env.tenantId, env.spaceId, input.installationId, key, requestId, input.projectId, input.agentId, input.agentDoId,
      input.actorId, entry.id, entry.app, action, paramsJson, summary.trim(), now).run();
  // Another run with the same key got there first.
  if ((inserted.meta?.changes ?? 0) < 1) { const other = (await find())!; return { ok: true, request_id: other.request_id, status: other.status }; }
  const saved: ChangeRow = { tenant_id: env.tenantId, space_id: env.spaceId, installation_id: input.installationId, request_key: key, request_id: requestId,
    project_id: input.projectId, agent_id: input.agentId, agent_do_id: input.agentDoId, actor_id: input.actorId, entry_id: entry.id, app: entry.app,
    action, params_json: paramsJson, summary: summary.trim(), status: "waiting", approval_id: null, created_at: now };

  // The day's allowance is taken in one statement, so two runs cannot both have the last one.
  const day = now.slice(0, 10);
  const allowed = await db.prepare(`UPDATE extension_app_changes SET allowed_day=?1 WHERE tenant_id=?3 AND space_id=?4 AND request_id=?2 AND
    (SELECT COUNT(*) FROM extension_app_changes WHERE tenant_id=?3 AND space_id=?4 AND installation_id=?5 AND entry_id=?6 AND action=?7 AND allowed_day=?1)
    < COALESCE((SELECT per_day FROM extension_app_allowances WHERE tenant_id=?3 AND space_id=?4 AND installation_id=?5 AND entry_id=?6 AND action=?7), 0)`)
    .bind(day, requestId, env.tenantId, env.spaceId, input.installationId, entry.id, action).run();
  if ((allowed.meta?.changes ?? 0) > 0)
    return { ok: true, request_id: requestId, status: await runExtensionChange(host, saved, input.manifest) };

  const mine = [env.tenantId, env.spaceId, requestId] as const;
  try {
    const approvalId = await input.ask({ requestId, server: row.name, tool: action, params, summary: saved.summary, connectedBy: row.connected_by });
    await db.prepare("UPDATE extension_app_changes SET approval_id=? WHERE tenant_id=? AND space_id=? AND request_id=?").bind(approvalId, ...mine).run();
  } catch (error) {
    // Nobody can answer a request that is not in Approvals, so the next run may ask again.
    await db.prepare("DELETE FROM extension_app_changes WHERE tenant_id=? AND space_id=? AND request_id=? AND status='waiting'").bind(...mine).run();
    throw error;
  }
  return { ok: true, request_id: requestId, status: "waiting" };
}

/** Runs a waiting request. The caller has checked the yes or the allowance, and that the extension is still active. */
export async function runExtensionChange(host: ChangeHost, row: ChangeRow, manifest: unknown): Promise<ChangeStatus> {
  const { db } = host;
  // Marked before the call: a crash here leaves "unknown", which is never repeated.
  const claimed = await db.prepare("UPDATE extension_app_changes SET status='unknown',decided_at=? WHERE tenant_id=? AND space_id=? AND request_id=? AND status='waiting'")
    .bind(new Date().toISOString(), row.tenant_id, row.space_id, row.request_id).run();
  if ((claimed.meta?.changes ?? 0) < 1) return row.status;
  const finish = async (status: ChangeStatus) => {
    await db.prepare("UPDATE extension_app_changes SET status=? WHERE tenant_id=? AND space_id=? AND request_id=?")
      .bind(status, row.tenant_id, row.space_id, row.request_id).run();
    return status;
  };
  let server: string;
  try {
    const entry = declaredApps(manifest).find(item => item.id === row.entry_id);
    if (!entry || entry.app !== row.app || !entry.changes?.includes(row.action)) return finish("failed");
    server = (await boundExtensionAccount({ env: host.env, db, bucket: host.bucket, installationId: row.installation_id, entry })).name;
  } catch { return finish("failed"); }
  try {
    const result = await host.call({ server, tool: row.action, params: JSON.parse(row.params_json) as Record<string, unknown> });
    return finish(result.ok === false ? "failed" : "done");
  } catch { return "unknown"; }
}
