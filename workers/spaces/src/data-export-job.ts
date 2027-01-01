// 11.G2: builds a data export into a zip in R2. Runs in the request's waitUntil, and the cron picks up what was
// left behind (`sweepDataExports`), which also deletes expired files.
import { errorLabel } from "@naelao/http";
import { mintInternalToken, signInternalRequest } from "@naelao/http";
import { withTrace } from "@naelao/tracing";
import { readWorkspaceCompat } from "./workspace-compat.js";
import { createZipUpload } from "./zip-writer.js";
import { gadgetActorId } from "./do/MicroAppDO.js";
import { resolveEndUserSpaceRole } from "./space-auth.js";

export interface DataExportEnv {
  PLATFORM_DB: D1Database;
  PLATFORM_SECRET: string;
  EXPORTS_BUCKET: R2Bucket;
  SCRIPTS_R2?: R2Bucket;
  MICRO_APP_DO?: DurableObjectNamespace;
  ARTIFACT_R2_BUCKET?: R2Bucket;
  AGENTS_WORKER?: Fetcher;
  BILLING_WORKER?: Fetcher;
  UNIFIED_WORKSPACE_ENABLED?: string;
  DATA_JURISDICTION?: string;
}
export interface DataExportDeps<E> {
  spaceStub: (env: E, spaceId: string, tenantId: string) => Promise<{ fetch(request: Request): Promise<Response> }>;
}
export interface ExportJob {
  id: string; tenant_id: string; product_space_id: string; space_id: string; end_user_id: string; scope: "user" | "space";
  status: string; attempts: number; r2_key: string | null; size_bytes: number | null; created_at: string; expires_at: string | null;
}

export const EXPORT_TTL_MS = 7 * 86_400_000;
const LEASE_MS = 15 * 60_000;
const MAX_ATTEMPTS = 3;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 1024 * 1024 * 1024;
const MAX_ENTRIES = 60_000;
const isAdmin = (role: string | null) => role === "admin" || role === "owner";

/** The Spaces one person's data lives in: the Product root and every Space they have a membership row in. */
export async function memberSpaces(db: D1Database, tenantId: string, productId: string, userId: string): Promise<string[]> {
  const { results } = await db.prepare(
    `SELECT id FROM spaces WHERE tenant_id = ? AND (id = ? OR id IN (SELECT space_id FROM space_members WHERE end_user_id = ?))
       AND (product_id = ? OR id = ?) ORDER BY id`,
  ).bind(tenantId, productId, userId, productId, productId).all<{ id: string }>();
  return (results ?? []).map((row) => row.id);
}

export async function callStore<E extends DataExportEnv, T>(env: E, deps: DataExportDeps<E>, who: { tenantId: string; spaceId: string; userId: string; scope: "user" | "space" },
  action: string, extra: Record<string, unknown> = {}): Promise<T> {
  // Looked up for every personal call, so that it can never be a stale or caller-supplied answer.
  const alone = who.scope === "user" && Boolean(await env.PLATFORM_DB.prepare(
    `SELECT 1 AS alone FROM space_members m WHERE m.space_id = ? AND m.tenant_id = ? AND m.end_user_id = ? AND m.role = 'owner'
       AND NOT EXISTS (SELECT 1 FROM space_members o WHERE o.space_id = m.space_id AND o.tenant_id = m.tenant_id AND o.end_user_id IS NOT m.end_user_id)`,
  ).bind(who.spaceId, who.tenantId, who.userId).first());
  const stub = await deps.spaceStub(env, who.spaceId, who.tenantId);
  const response = await traced(stub).fetch(await signInternalRequest(new Request(`http://space-do/data-export/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-naelao-tenant-id": who.tenantId, "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, who.tenantId) },
    body: JSON.stringify({ tenant_id: who.tenantId, space_id: who.spaceId, user_id: who.userId, scope: who.scope, alone, ...extra }),
  }), env.PLATFORM_SECRET));
  if (!response.ok) throw new Error(`data_export_store_${action}_${response.status}`);
  return response.json() as Promise<T>;
}

const traced = (target: Parameters<typeof withTrace>[0]) => withTrace(target, { traceId: crypto.randomUUID().replace(/-/g, "") });

/** A signed JSON call to another worker. Throws when it is not bound or does not answer 200. */
async function callWorker<T>(env: DataExportEnv, target: Fetcher | undefined, url: string, tenantId: string, body: unknown): Promise<T> {
  if (!target) throw new Error("worker_not_bound");
  const response = await traced(target).fetch(await signInternalRequest(new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-naelao-tenant-id": tenantId, "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, tenantId) },
    body: JSON.stringify(body),
  }), env.PLATFORM_SECRET));
  if (!response.ok) throw new Error(`worker_call_${response.status}`);
  return response.json() as Promise<T>;
}

export interface StoreIndex {
  projects: Array<{ id: string; name: string; owned: boolean }>;
  sessions: Array<{ id: string; whole: boolean }>;
  agents: string[];
}

/** Export or erase what agent sessions remember about the person in one Space (the agents worker holds it), in
 *  batches of 20 chats. `index` is the person's own ("user" scope); `ownProjects` are bots nobody else is in. */
export async function sessionMemory(env: DataExportEnv, who: { tenantId: string; spaceId: string; userId: string }, action: "export" | "erase",
  index: StoreIndex, ownProjects: ReadonlySet<string>, onData?: (data: unknown[], part: number) => Promise<unknown>) {
  for (let at = 0, part = 1; at === 0 || at < index.sessions.length; at += 20, part++) {
    const { data } = await callWorker<{ data: unknown[] }>(env, env.AGENTS_WORKER, "http://agents-worker/internal/session-memory", who.tenantId, {
      tenantId: who.tenantId, spaceId: who.spaceId, userId: who.userId, action, base: at === 0, agentIds: index.agents,
      projects: index.projects.map((project) => ({ id: project.id, own: ownProjects.has(project.id) })),
      sessions: index.sessions.slice(at, at + 20).map((session) => ({ id: session.id, own: session.whole })),
    });
    if (data.length) await onData?.(data, part);
  }
}

/** The micro apps' own rows for this person, from every Space of the Product (they may have left some). */
async function microApps<E extends DataExportEnv>(env: E, deps: DataExportDeps<E>, job: ExportJob,
  json: (name: string, value: unknown) => Promise<unknown>, omitted: Array<{ item: string; reason: string }>) {
  const { results } = await env.PLATFORM_DB.prepare("SELECT id FROM spaces WHERE tenant_id = ? AND (id = ? OR product_id = ?) ORDER BY id")
    .bind(job.tenant_id, job.product_space_id, job.product_space_id).all<{ id: string }>();
  for (const { id } of results) {
    const item = `spaces/${safe(id)}/micro-apps.json`;
    try {
      const stub = await deps.spaceStub(env, id, job.tenant_id);
      const response = await traced(stub).fetch(await signInternalRequest(new Request(
        `http://space-do/product-user-micro-app-archives?${new URLSearchParams({ tenant_id: job.tenant_id, space_id: id })}`,
        { headers: { "x-naelao-tenant-id": job.tenant_id, "x-naelao-user-id": job.end_user_id,
          "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, job.tenant_id) } }), env.PLATFORM_SECRET));
      if (!response.ok) throw new Error("micro_app_export_failed");
      const found = await response.json() as { snapshots?: unknown[]; omissions?: Record<string, number> };
      if (found.snapshots?.length || Object.values(found.omissions ?? {}).some(Boolean)) await json(item, found);
    } catch { omitted.push({ item, reason: "unavailable" }); }
  }
}

interface SharedApp { spaceId: string; projectId: string | null; installationId: string; appId: string; gadgetScope: "SPACE_SHARED" | "PROJECT_BOUND" }

/** A Space export: the data of the micro apps the Space shares, one file each. */
export async function sharedMicroApps<E extends DataExportEnv>(env: E, deps: DataExportDeps<E>,
  who: { tenantId: string; spaceId: string; userId: string; scope: "user" | "space" }, root: string,
  json: (name: string, value: unknown) => Promise<unknown>, omitted: Array<{ item: string; reason: string }>) {
  const { apps } = await callStore<E, { apps: SharedApp[] }>(env, deps, who, "shared-apps");
  for (const scope of apps) {
    const item = `${root}/shared-apps/${safe(scope.installationId)}-${safe(scope.appId)}.json`;
    let found: { present?: boolean; snapshot?: unknown };
    try {
      if (!env.MICRO_APP_DO) throw new Error("micro_app_storage_unavailable");
      const actor = gadgetActorId(env.MICRO_APP_DO, scope.gadgetScope === "SPACE_SHARED"
        ? { scope: "SPACE_SHARED", spaceId: scope.spaceId, appId: scope.appId }
        : { scope: "PROJECT_BOUND", spaceId: scope.spaceId, projectId: scope.projectId!, appId: scope.appId });
      const response = await traced(env.MICRO_APP_DO.get(actor)).fetch(await signInternalRequest(new Request("http://micro-app/internal/archive/export", {
        method: "POST",
        headers: { "content-type": "application/json", "x-naelao-tenant-id": who.tenantId, "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, who.tenantId) },
        body: JSON.stringify({ scope }),
      }), env.PLATFORM_SECRET));
      if (!response.ok) throw new Error(`micro_app_export_${response.status}`);
      found = await response.json() as typeof found;
    } catch { omitted.push({ item, reason: "unavailable" }); continue; }
    // Outside the try: a file that does not fit the archive fails the export.
    if (found.present) await json(item, found.snapshot);
  }
}

/** A name that stays inside the archive when it is unpacked. */
const safe = (path: string) => path.split(/[\\/]+/).filter((part) => part && part !== "." && part !== "..").join("/").replace(/[\u0000-\u001f]/g, "_");

type Zip = Awaited<ReturnType<typeof createZipUpload>>;

async function collect<E extends DataExportEnv>(env: E, deps: DataExportDeps<E>, job: ExportJob, zip: Zip) {
  const omitted: Array<{ item: string; reason: string }> = [];
  const add = async (name: string, content: Uint8Array | string) => {
    if (zip.bytes >= MAX_ARCHIVE_BYTES || zip.entries >= MAX_ENTRIES) throw new Error("data_export_too_large");
    await zip.add(name, content);
  };
  const json = (name: string, value: unknown) => add(name, JSON.stringify(value, null, 2));
  const addObject = async (bucket: R2Bucket, key: string, name: string) => {
    const object = await bucket.get(key);
    if (!object || (object as R2ObjectBody).customMetadata?.deleted === "true") return omitted.push({ item: name, reason: "missing" });
    if (object.size > MAX_FILE_BYTES) return omitted.push({ item: name, reason: "over_25_mb" });
    return add(name, new Uint8Array(await object.arrayBuffer()));
  };
  /** D1 rows in pages of 500, one file per page. */
  const table = async (name: string, query: string, ...params: unknown[]) => {
    for (let offset = 0; ; offset += 500) {
      const { results } = await env.PLATFORM_DB.prepare(`${query} LIMIT 500 OFFSET ?`).bind(...params, offset).all();
      if (results.length) await json(`${name}-${offset / 500 + 1}.json`, results);
      if (results.length < 500) return;
    }
  };

  await json("profile.json", await env.PLATFORM_DB.prepare(
    "SELECT * FROM product_end_users WHERE product_space_id = ? AND end_user_id = ?",
  ).bind(job.product_space_id, job.end_user_id).first<Record<string, unknown>>().then((row) =>
    row && Object.fromEntries(Object.entries(row).filter(([column]) => !/hash|token|secret/i.test(column)))));

  if (job.scope === "user") {
    await microApps(env, deps, job, json, omitted);
    try {
      await json("billing-status.json", await callWorker(env, env.BILLING_WORKER, "http://billing/internal/product-user-billing-status",
        job.tenant_id, { product_id: job.product_space_id, end_user_id: job.end_user_id }));
    } catch { omitted.push({ item: "billing-status.json", reason: "unavailable" }); }
  }

  const spaces = job.scope === "space" ? [job.space_id] : await memberSpaces(env.PLATFORM_DB, job.tenant_id, job.product_space_id, job.end_user_id);
  for (const spaceId of spaces) {
    const who = { tenantId: job.tenant_id, spaceId, userId: job.end_user_id, scope: job.scope };
    const root = `spaces/${safe(spaceId)}`;
    const index = await callStore<E, StoreIndex>(env, deps, who, "index");
    await json(`${root}/index.json`, index);

    for (const session of index.sessions) {
      for (let after = 0, part = 1, more = true; more; part++) {
        const page = await callStore<E, { data: unknown[]; after: number; more: boolean }>(env, deps, who, "messages", { session_id: session.id, after });
        if (page.data.length) await json(`${root}/chats/${safe(session.id)}-${part}.json`, page.data);
        ({ after, more } = page);
      }
    }
    for (const section of ["facts", "notes", "suggestions", "imports", "tasks", "files"]) {
      for (let offset = 0, part = 1, more = true; more; part++) {
        const page = await callStore<E, { data: Array<Record<string, unknown>>; more: boolean }>(env, deps, who, "rows", { section, offset });
        if (section === "files") for (const file of page.data) await add(`${root}/files/${safe(String(file.project_id))}/saved/${safe(String(file.path))}`, String(file.content));
        else if (page.data.length) await json(`${root}/${section === "tasks" ? "tasks" : "memory"}/${section}-${part}.json`, page.data);
        offset += page.data.length; more = page.more;
      }
    }

    // Always the person's own view, also in a Space export: nobody else's session memory leaves.
    try {
      const own = job.scope === "user" ? index : await callStore<E, StoreIndex>(env, deps, { ...who, scope: "user" }, "index");
      await sessionMemory(env, who, "export", own, new Set(own.projects.filter((project) => project.owned).map((project) => project.id)),
        (data, part) => json(`${root}/memory/sessions-${part}.json`, data));
    } catch { omitted.push({ item: `${root}/memory/sessions`, reason: "unavailable" }); }

    if (job.scope === "space") await sharedMicroApps(env, deps, who, root, json, omitted);

    for (const project of index.projects) await workspaceFiles(env, who, project.id, `${root}/files/${safe(project.id)}`, addObject, omitted);
    if (job.scope === "space") await workspaceFiles(env, who, `space-assistant-${spaceId}`, `${root}/files/space-assistant`, addObject, omitted);

    const projectIds = JSON.stringify(index.projects.map((project) => project.id));
    // In a personal export, files a run produced come only from the person's own chats.
    const chatIds = JSON.stringify(index.sessions.filter((session) => session.whole).map((session) => session.id));
    const { results: artifacts } = await env.PLATFORM_DB.prepare(
      `SELECT id, session_id, name, content_type, size_bytes, r2_key, created_at FROM artifacts
       WHERE tenant_id = ? AND space_id = ? AND session_id IN (SELECT value FROM json_each(?)) ORDER BY id LIMIT 5000`,
    ).bind(job.tenant_id, spaceId, chatIds).all<{ id: string; name: string; r2_key: string }>();
    if (artifacts.length) await json(`${root}/artifacts.json`, artifacts.map(({ r2_key: _key, ...row }) => row));
    if (env.ARTIFACT_R2_BUCKET) for (const item of artifacts) await addObject(env.ARTIFACT_R2_BUCKET, item.r2_key, `${root}/artifacts/${safe(item.id)}-${safe(item.name)}`);
    else if (artifacts.length) omitted.push({ item: `${root}/artifacts`, reason: "storage_not_available" });

    await table(`${root}/jobs/scheduled`,
      `SELECT id, project_id, name, cron_expression, script_name, params, enabled, created_at FROM scheduled_jobs
       WHERE tenant_id = ? AND space_id = ? AND (created_by_user_id = ? OR project_id IN (SELECT value FROM json_each(?))) ORDER BY id`,
      job.tenant_id, spaceId, job.end_user_id, projectIds);
    if (job.scope === "space") await table(`${root}/usage`, `SELECT id, project_id, event_type, quantity, unit, cost_credits, provider, model_id, recorded_at FROM usage_events
      WHERE org_id = ? AND space_id = ? ORDER BY recorded_at, id`, job.tenant_id, spaceId);
    // Knowledge: the Space's own documents in a Space export; in a personal one, those of bots this person owns.
    const shelf = JSON.stringify(job.scope === "space" ? index.projects.map((project) => project.id)
      : index.projects.filter((project) => project.owned).map((project) => project.id));
    const visible = `d.tenant_id = ? AND d.space_id = ? AND ((d.project_id IS NULL AND ? = 'space') OR d.project_id IN (SELECT value FROM json_each(?)))`;
    await table(`${root}/knowledge-documents`, `SELECT d.id, d.project_id, d.title, d.created_at FROM kb_documents d WHERE ${visible} ORDER BY d.id`,
      job.tenant_id, spaceId, job.scope, shelf);
    await table(`${root}/knowledge-contents`, `SELECT c.document_id, c.chunk_index, c.content FROM kb_chunks c
      JOIN kb_documents d ON d.id = c.document_id AND d.tenant_id = c.tenant_id AND d.space_id = c.space_id
      WHERE ${visible} AND c.deleted_at IS NULL ORDER BY c.document_id, c.chunk_index`, job.tenant_id, spaceId, job.scope, shelf);
  }
  if (job.scope === "user") await table("usage",
    `SELECT id, space_id, project_id, event_type, quantity, unit, cost_credits, provider, model_id, recorded_at FROM usage_events
     WHERE org_id = ? AND (payer_user_id = ? OR bot_owner_id = ?) ORDER BY recorded_at, id`, job.tenant_id, job.end_user_id, job.end_user_id);

  await json("manifest.json", { version: 1, scope: job.scope, space_id: job.space_id, spaces, created_at: new Date().toISOString(), omitted });
}

/** A project's workspace: the published manifest when the unified workspace is on, else the legacy R2 prefix. */
async function workspaceFiles(env: DataExportEnv, who: { tenantId: string; spaceId: string }, projectId: string, into: string,
  addObject: (bucket: R2Bucket, key: string, name: string) => Promise<unknown>, omitted: Array<{ item: string; reason: string }>) {
  if (!env.SCRIPTS_R2) { omitted.push({ item: into, reason: "storage_not_available" }); return; }
  if (env.UNIFIED_WORKSPACE_ENABLED === "true") {
    const read = await readWorkspaceCompat({ enabled: true, enforcePolicy: true, agentsWorker: env.AGENTS_WORKER, platformSecret: env.PLATFORM_SECRET,
      tenantId: who.tenantId, spaceId: who.spaceId, projectId, jurisdiction: env.DATA_JURISDICTION === "eu" ? "eu" : "global" });
    if (read.kind === "error") { omitted.push({ item: into, reason: "workspace_unavailable" }); return; }
    if (read.kind === "canonical") {
      for (const entry of read.entries) await addObject(env.SCRIPTS_R2, entry.objectKey, `${into}/${safe(entry.path)}`);
      return;
    }
  }
  const prefix = `spaces/${who.spaceId}/projects/${projectId}/workspace/`;
  let cursor: string | undefined;
  do {
    const list = await env.SCRIPTS_R2.list({ prefix, limit: 1000, ...(cursor ? { cursor } : {}) });
    for (const object of list.objects) if (!object.key.endsWith("/.keep")) await addObject(env.SCRIPTS_R2, object.key, `${into}/${safe(object.key.slice(prefix.length))}`);
    cursor = list.truncated ? list.cursor : undefined;
  } while (cursor);
}

/** Builds one queued job, if nobody else holds it. */
export async function runExportJob<E extends DataExportEnv>(env: E, deps: DataExportDeps<E>, jobId: string, now = Date.now()): Promise<void> {
  const claim = await env.PLATFORM_DB.prepare(
    `UPDATE data_export_jobs SET status = 'running', attempts = attempts + 1, lease_until = ?
     WHERE id = ? AND attempts < ? AND (status = 'queued' OR (status = 'running' AND lease_until < ?))`,
  ).bind(new Date(now + LEASE_MS).toISOString(), jobId, MAX_ATTEMPTS, new Date(now).toISOString()).run();
  if (!claim.meta.changes) return;
  const job = await env.PLATFORM_DB.prepare("SELECT * FROM data_export_jobs WHERE id = ?").bind(jobId).first<ExportJob>();
  if (!job) return;
  const key = `data-exports/${job.tenant_id}/${job.space_id}/${job.end_user_id}/${job.id}.zip`;
  let zip: Zip | undefined;
  try {
    // Checked again here: the role may have changed since the request.
    if (job.scope === "space" && !isAdmin(await resolveEndUserSpaceRole(env.PLATFORM_DB, job.space_id, job.end_user_id, job.tenant_id)))
      throw new Error("data_export_forbidden");
    zip = await createZipUpload(env.EXPORTS_BUCKET, key);
    await collect(env, deps, job, zip);
    const size = await zip.finish();
    const done = await env.PLATFORM_DB.prepare(
      `UPDATE data_export_jobs SET status = 'ready', r2_key = ?, size_bytes = ?, completed_at = ?, expires_at = ?, lease_until = NULL
       WHERE id = ? AND tenant_id = ? AND status = 'running'`,
    ).bind(key, size, new Date().toISOString(), new Date(now + EXPORT_TTL_MS).toISOString(), job.id, job.tenant_id).run();
    // The job was removed meanwhile (account deletion): the file must not stay.
    if (!done.meta.changes) await env.EXPORTS_BUCKET.delete(key);
  } catch (error) {
    await zip?.abort();
    console.error("data_export_failed", job.id, errorLabel(error));
    await env.PLATFORM_DB.prepare(
      "UPDATE data_export_jobs SET status = CASE WHEN attempts >= ? THEN 'failed' ELSE 'queued' END, lease_until = NULL WHERE id = ? AND tenant_id = ? AND status = 'running'",
    ).bind(MAX_ATTEMPTS, job.id, job.tenant_id).run();
  }
}

export async function sweepDataExports<E extends DataExportEnv>(env: E, deps: DataExportDeps<E>, now = Date.now()): Promise<void> {
  const at = new Date(now).toISOString();
  const { results: expired } = await env.PLATFORM_DB.prepare(
    "SELECT id, r2_key FROM data_export_jobs WHERE status = 'ready' AND expires_at <= ? LIMIT 100",
  ).bind(at).all<{ id: string; r2_key: string }>();
  for (const job of expired) {
    await env.EXPORTS_BUCKET.delete(job.r2_key);
    await env.PLATFORM_DB.prepare("UPDATE data_export_jobs SET status = 'expired', r2_key = NULL WHERE id = ?").bind(job.id).run();
  }
  await env.PLATFORM_DB.prepare("UPDATE data_export_jobs SET status = 'failed' WHERE status = 'running' AND attempts >= ? AND lease_until < ?")
    .bind(MAX_ATTEMPTS, at).run();
  const { results: waiting } = await env.PLATFORM_DB.prepare(
    "SELECT id FROM data_export_jobs WHERE status = 'queued' OR (status = 'running' AND lease_until < ?) ORDER BY created_at LIMIT 3",
  ).bind(at).all<{ id: string }>();
  for (const job of waiting) await runExportJob(env, deps, job.id, now);
}
