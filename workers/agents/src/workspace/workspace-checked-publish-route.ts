import { readBoundedRequestText, verifyInternalRequest, resignForwardedRequest } from "@naelao/http";
import { workspaceCoordinatorRequest, type WorkspaceCoordinatorBindings } from "./workspace-client.js";
import { validateWorkspaceBranch, validateWorkspaceContentType, validateWorkspacePath, validateWorkspaceScope } from "./workspace-contract.js";

type Env = WorkspaceCoordinatorBindings & { PLATFORM_SECRET?: string; UNIFIED_WORKSPACE_ENABLED?: string };
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;

/** Checked one-shot adapter for authorized service clients. It never writes legacy R2. */
export async function handleWorkspaceCheckedPublish(request: Request, env: Env): Promise<Response> {
  const tenantId = request.headers.get("x-naelao-tenant-id") ?? "";
  if (!tenantId || !env.PLATFORM_SECRET || !await verifyInternalRequest(request, tenantId, env.PLATFORM_SECRET)) return Response.json({ error_code: "forbidden" }, { status: 403 });
  if (env.UNIFIED_WORKSPACE_ENABLED !== "true") return Response.json({ error_code: "workspace_global_kill_switch_active" }, { status: 423 });
  let body: { scope?: unknown; branch?: unknown; actorId?: unknown; path?: unknown; expectedHash?: unknown; contentBase64?: unknown; contentType?: unknown; idempotencyKey?: unknown };
  try { body = JSON.parse(await readBoundedRequestText(request, 30 * 1024 * 1024)) as typeof body; }
  catch { return Response.json({ error_code: "invalid_workspace_publish_request" }, { status: 400 }); }
  if (!validateWorkspaceScope(body.scope) || body.scope.tenantId !== tenantId || (body.branch !== undefined && !validateWorkspaceBranch(body.branch)) || typeof body.actorId !== "string" || !ID.test(body.actorId) ||
      typeof body.path !== "string" || !validateWorkspacePath(body.path) ||
      !(body.expectedHash === null || (typeof body.expectedHash === "string" && /^[a-f0-9]{64}$/.test(body.expectedHash))) ||
      !(body.contentBase64 === null || (typeof body.contentBase64 === "string" && body.contentBase64.length <= 28_000_000)) ||
      (body.contentType !== undefined && !validateWorkspaceContentType(body.contentType)) || typeof body.idempotencyKey !== "string" || !ID.test(body.idempotencyKey)) {
    return Response.json({ error_code: "invalid_workspace_publish_request" }, { status: 400 });
  }
  const scope = body.scope;
  const branch = typeof body.branch === "string" ? body.branch : "main";
  const headResponse = await workspaceCoordinatorRequest(env, scope, `/v1/head?branch=${branch}`, {});
  if (!headResponse.ok) return new Response(headResponse.body, { status: headResponse.status, headers: { "content-type": "application/json" } });
  const headPayload = await headResponse.json() as { head?: { revision?: number } };
  const revision = headPayload.head?.revision;
  if (!Number.isSafeInteger(revision)) return Response.json({ error_code: "workspace_head_invalid" }, { status: 503 });
  const runtimeId = "spaces-checked-publisher";
  const opened = await workspaceCoordinatorRequest(env, scope, "/v1/open", { body: { scope, branch, actorId: body.actorId, runtimeId, allocationGeneration: 1, mode: "checked_handoff" } });
  if (!opened.ok) return new Response(opened.body, { status: opened.status, headers: { "content-type": "application/json" } });
  const openPayload = await opened.json() as { session?: { id?: string; fence?: number }; head?: { revision?: number } };
  const sessionId = openPayload.session?.id;
  const fence = openPayload.session?.fence;
  const baseRevision = openPayload.head?.revision;
  if (typeof sessionId !== "string" || !Number.isSafeInteger(fence) || !Number.isSafeInteger(baseRevision) || baseRevision !== revision) {
    if (sessionId) await workspaceCoordinatorRequest(env, scope, "/v1/close", { body: { sessionId, runtimeId } }).catch(() => undefined);
    return Response.json({ error_code: "workspace_head_changed" }, { status: 409 });
  }
  const stageId = crypto.randomUUID();
  try {
    const staged = await workspaceCoordinatorRequest(env, scope, "/v1/stage", { body: { sessionId, stageId, allocationGeneration: 1, fence,
      changes: [{ path: body.path, expectedHash: body.expectedHash, contentBase64: body.contentBase64, ...(body.contentType ? { contentType: body.contentType } : {}) }] } });
    if (!staged.ok) return new Response(staged.body, { status: staged.status, headers: { "content-type": "application/json" } });
    const committed = await workspaceCoordinatorRequest(env, scope, "/v1/checkpoint", { body: { sessionId, stageId, runtimeId, baseRevision, allocationGeneration: 1, fence, idempotencyKey: body.idempotencyKey } });
    return new Response(committed.body, { status: committed.status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  } finally {
    await workspaceCoordinatorRequest(env, scope, "/v1/close", { body: { sessionId, runtimeId } }).catch(() => undefined);
  }
}

/**
 * D15.M1.6, one file: publishes the content a file had at an earlier revision as a new revision, through the same
 * checked publication as any other edit. History is never rewritten, and `expectedHash` (the content the person
 * was looking at) makes a concurrent change win over the restore.
 */
export async function handleWorkspaceFileRestore(request: Request, env: Env): Promise<Response> {
  const tenantId = request.headers.get("x-naelao-tenant-id") ?? "";
  const token = request.headers.get("x-naelao-internal-token") ?? "";
  if (!tenantId || !env.PLATFORM_SECRET || !await verifyInternalRequest(request, tenantId, env.PLATFORM_SECRET)) return Response.json({ error_code: "forbidden" }, { status: 403 });
  if (env.UNIFIED_WORKSPACE_ENABLED !== "true") return Response.json({ error_code: "workspace_global_kill_switch_active" }, { status: 423 });
  let body: { scope?: unknown; actorId?: unknown; path?: unknown; revision?: unknown; expectedHash?: unknown; idempotencyKey?: unknown };
  try { body = JSON.parse(await readBoundedRequestText(request, 8 * 1024)) as typeof body; }
  catch { return Response.json({ error_code: "invalid_workspace_restore_request" }, { status: 400 }); }
  if (!validateWorkspaceScope(body.scope) || body.scope.tenantId !== tenantId || typeof body.path !== "string" || !validateWorkspacePath(body.path) ||
      !Number.isSafeInteger(body.revision) || Number(body.revision) < 1) {
    return Response.json({ error_code: "invalid_workspace_restore_request" }, { status: 400 });
  }
  const query = new URLSearchParams({ branch: "main", revision: String(body.revision), path: body.path });
  const read = await workspaceCoordinatorRequest(env, body.scope, `/v1/read?${query.toString()}`, { method: "GET" });
  if (!read.ok) return new Response(read.body, { status: read.status, headers: { "content-type": "application/json" } });
  const { entries } = await read.json() as { entries?: Array<{ path: string; sha256: string; objectKey: string; contentType?: string }> };
  const entry = entries?.find(item => item.path === body.path);
  if (!entry) return Response.json({ error_code: "workspace_file_not_in_revision" }, { status: 404 });
  const object = await env.SCRIPTS_R2?.get(entry.objectKey);
  if (!object) return Response.json({ error_code: "workspace_content_unavailable" }, { status: 503 });
  const bytes = new Uint8Array(await object.arrayBuffer());
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), byte => byte.toString(16).padStart(2, "0")).join("");
  if (digest !== entry.sha256) return Response.json({ error_code: "workspace_content_corrupt" }, { status: 503 });
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return handleWorkspaceCheckedPublish(await resignForwardedRequest(new Request(request.url, {
    method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": tenantId, "x-naelao-internal-token": token },
    body: JSON.stringify({ scope: body.scope, actorId: body.actorId, path: body.path, expectedHash: body.expectedHash, contentBase64: btoa(binary),
      ...(entry.contentType ? { contentType: entry.contentType } : {}), idempotencyKey: body.idempotencyKey }),
  }), env.PLATFORM_SECRET), env);
}
