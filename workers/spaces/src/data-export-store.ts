// 11.G2: the Space DO side of data export and of legacy-runtime erasure. `/data-export/*` is internal and signed.
// The Spaces worker has already checked who the caller is and, for `space` scope, that they are a Space admin.
// This file decides what that person may take out, and every read goes through that decision:
//   - never another member's private chat, private fact, private note or own bot's memory and files;
//   - `user`: their own chats, their own messages in shared chats, what bots they own know;
//   - `space`: the same plus the whole of shared chats, shared memory and shared app data of projects they belong to.
import { digestExtensionManifest, validateExtensionManifest, type ExtensionManifest } from "@naelao/agent-sdk";
import { queryAll } from "@naelao/db";
import { verifyInternalRequest } from "@naelao/http";

type Sql = Parameters<typeof queryAll>[0];
type Scope = "user" | "space";
/** `alone`: the worker found the person owns the Space and nobody else is in it. */
interface Who { tenantId: string; spaceId: string; userId: string; scope: Scope; alone?: boolean }

const PAGE = 200;
/** A bot with no creator or owner: installed from a template before 11.G2 recorded the installer. It is the
 *  Space's, so a Space export has it; it is one person's only while they are alone in the Space. */
const ORPHAN_BOT = "p.entity_type = 'bot' AND p.role IS NOT 'space' AND p.owner_user_id IS NULL AND p.created_by IS NULL";

/** Same set as SpaceDO's SHARED_CHAT_SESSIONS: chats other people also write in. */
const SHARED = `SELECT t.session_id FROM threads t WHERE t.session_id IS NOT NULL AND (
  EXISTS (SELECT 1 FROM projects p WHERE p.id = t.project_id AND p.entity_type = 'shared_project')
  OR EXISTS (SELECT 1 FROM bot_group_memberships g WHERE g.group_thread_id = t.id AND g.role = 'guest'))`;
/** Shared chats this person is in now. Params: userId, userId. */
const MINE_SHARED = `SELECT t.session_id FROM threads t WHERE t.session_id IN (${SHARED}) AND (
  EXISTS (SELECT 1 FROM shared_project_memberships m WHERE m.project_id = t.project_id AND m.principal_type = 'human' AND m.principal_id = ? AND m.status = 'active')
  OR EXISTS (SELECT 1 FROM bot_group_memberships g WHERE g.group_thread_id = t.id AND g.bot_owner_user_id = ? AND g.status = 'accepted'))`;

function projects(sql: Sql, who: Who) {
  const rows = queryAll<{ id: string; name: string; owned: number; orphan: number; member: number; open: number }>(sql,
    `SELECT p.id, p.name, COALESCE(p.owner_user_id = ?, 0) AS owned, (${ORPHAN_BOT}) AS orphan,
       (EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.user_id = ?)
        OR EXISTS (SELECT 1 FROM shared_project_memberships s WHERE s.project_id = p.id AND s.principal_type = 'human' AND s.principal_id = ? AND s.status = 'active')) AS member,
       (p.owner_user_id IS NULL AND p.entity_type = 'bot' AND p.visibility = 'public') AS open
     FROM projects p WHERE p.space_id = ? ORDER BY p.id`, who.userId, who.userId, who.userId, who.spaceId);
  return rows.map((row) => ({ ...row, owned: Boolean(row.owned || (who.alone && row.orphan)) }))
    .filter((row) => row.owned || (who.scope === "space" && (row.member || row.open || row.orphan)))
    .map((row) => ({ id: row.id, name: row.name, owned: row.owned }));
}

/** Shared chats this person is or was in, also when none of their messages are left. Params: userId, userId. */
const EVER_SHARED = `SELECT t.session_id FROM threads t WHERE t.session_id IN (${SHARED}) AND (
  EXISTS (SELECT 1 FROM shared_project_memberships m WHERE m.project_id = t.project_id AND m.principal_type = 'human' AND m.principal_id = ?)
  OR EXISTS (SELECT 1 FROM bot_group_memberships g WHERE g.group_thread_id = t.id AND g.bot_owner_user_id = ?))`;

/** Every chat in the export. `whole` = all its messages; otherwise only the ones this person wrote. */
function sessions(sql: Sql, who: Who) {
  const { userId, spaceId, tenantId } = who;
  const own = queryAll<{ id: string }>(sql,
    `SELECT id FROM sessions WHERE tenant_id = ? AND space_id = ? AND end_user_id = ? AND id NOT IN (${SHARED})`, tenantId, spaceId, userId);
  const wrote = queryAll<{ id: string }>(sql,
    `SELECT id FROM sessions WHERE tenant_id = ? AND space_id = ? AND id IN (${SHARED})
       AND id IN (SELECT session_id FROM messages WHERE author_id = ?)`, tenantId, spaceId, userId);
  const joined = who.scope === "space" ? queryAll<{ id: string }>(sql,
    `SELECT id FROM sessions WHERE tenant_id = ? AND space_id = ? AND id IN (${MINE_SHARED})`, tenantId, spaceId, userId, userId) : [];
  // Listed so that what agent sessions remember about the person there is exported and erased too.
  const past = queryAll<{ id: string }>(sql,
    `SELECT id FROM sessions WHERE tenant_id = ? AND space_id = ? AND id IN (${EVER_SHARED})`, tenantId, spaceId, userId, userId);
  const found = new Map<string, boolean>();
  for (const row of past) found.set(row.id, false);
  for (const row of own) found.set(row.id, true);
  for (const row of wrote) found.set(row.id, false);
  for (const row of joined) found.set(row.id, true);
  return [...found].sort(([a], [b]) => a.localeCompare(b)).map(([id, whole]) => {
    const thread = queryAll<{ title: string | null; project_id: string | null; created_at: string }>(sql,
      "SELECT title, project_id, created_at FROM threads WHERE session_id = ? LIMIT 1", id)[0];
    return { id, whole, title: thread?.title ?? null, project_id: thread?.project_id ?? null, created_at: thread?.created_at ?? null };
  });
}

function rows(sql: Sql, who: Who, section: string, offset: number): unknown[] | null {
  const { userId } = who;
  const allowed = projects(sql, who);
  const ids = JSON.stringify(allowed.map((project) => project.id));
  const owned = JSON.stringify(allowed.filter((project) => project.owned).map((project) => project.id));
  // Memory a whole team shares: only in a Space export; in a personal one, only of bots this person owns.
  // `_assistant` is the Space bot's memory (import-store.ts).
  const team = JSON.stringify([...(who.scope === "space" ? [...allowed.map((project) => project.id), "_assistant"] : allowed.filter((project) => project.owned).map((project) => project.id)),
    // What the Space bot remembers for this person alone.
    `_assistant~${userId}`]);
  const page = (query: string, ...params: unknown[]) => queryAll(sql, `${query} LIMIT ${PAGE} OFFSET ?`, ...params, offset);
  switch (section) {
    case "facts": return page(`SELECT id, project_id, entity, relation, attribute, visibility, created_at, updated_at FROM project_facts
      WHERE owner_user_id = ? OR (owner_user_id IS NULL AND contact_id IS NULL AND visibility = 'bot' AND project_id IN (SELECT value FROM json_each(?)))
      ORDER BY id`, userId, team);
    case "notes": {
      const chats = who.scope === "space" ? JSON.stringify(queryAll<{ id: string }>(sql,
        `SELECT 'chat:' || id AS id FROM threads WHERE session_id IN (${MINE_SHARED})`, userId, userId).map((row) => row.id)) : "[]";
      return page(`SELECT id, project_id, text, created_at FROM project_notes WHERE audience = ?
        OR (audience = 'bot' AND project_id IN (SELECT value FROM json_each(?))) OR audience IN (SELECT value FROM json_each(?)) ORDER BY id`,
      `user:${userId}`, team, chats);
    }
    case "files": return page("SELECT project_id, path, content, updated_at FROM workspace_files WHERE project_id IN (SELECT value FROM json_each(?)) ORDER BY project_id, path", ids);
    case "tasks": return page("SELECT * FROM tasks WHERE project_id IN (SELECT value FROM json_each(?)) ORDER BY id", ids);
    case "suggestions": return page("SELECT * FROM project_memory_suggestions WHERE proposed_by = ? ORDER BY id", userId);
    case "imports": return page(`SELECT 'memory' AS kind, source, label, content, status, created_at FROM import_memory_suggestions WHERE user_id = ?
      UNION ALL SELECT 'chat', source, external_id, thread_id, NULL, imported_at FROM chat_imports WHERE user_id = ? ORDER BY kind, created_at`, userId, userId);
    default: return null;
  }
}

/** The micro apps a Space shares (not anyone's private ones): what each one's object needs to hand out its data. */
async function sharedApps(sql: Sql, who: Who) {
  if (who.scope !== "space") return [];
  const allowed = new Set(projects(sql, who).map((project) => project.id));
  const installations = queryAll<{ instance_id: string; extension_id: string; project_id: string | null; instance_key: string; scope: string;
    manifest_json: string; release_version: string; pinned_artifact_sha256: string }>(sql,
    `SELECT instance_id, extension_id, project_id, instance_key, scope, manifest_json, release_version, pinned_artifact_sha256
       FROM extension_installation_manifests WHERE tenant_id = ? AND space_id = ? AND status IN ('active', 'disabled')
        AND scope IN ('SPACE_SHARED', 'PROJECT_BOUND', 'PROJECT_SHARED') AND release_version IS NOT NULL AND pinned_artifact_sha256 IS NOT NULL
       ORDER BY instance_id`, who.tenantId, who.spaceId);
  const apps = [];
  for (const installation of installations) {
    const shared = installation.scope === "SPACE_SHARED";
    if (shared ? installation.project_id : !allowed.has(installation.project_id ?? "")) continue;
    let manifest: ExtensionManifest;
    try { manifest = validateExtensionManifest(JSON.parse(installation.manifest_json)); } catch { continue; }
    const gadgetScope = shared ? "SPACE_SHARED" as const : "PROJECT_BOUND" as const;
    const prefix = installation.instance_key && installation.instance_key !== "default" ? `${installation.instance_key}_` : "";
    const manifestSha256 = await digestExtensionManifest(manifest);
    for (const primitive of manifest.bundle?.primitives ?? []) {
      if (primitive.kind !== "canvas" && !(primitive.kind === "gadget" && primitive.scope === gadgetScope)) continue;
      apps.push({ tenantId: who.tenantId, spaceId: who.spaceId, projectId: shared ? null : installation.project_id,
        installationId: installation.instance_id, extensionId: installation.extension_id, releaseVersion: installation.release_version,
        artifactSha256: installation.pinned_artifact_sha256, manifestSha256, appId: `${prefix}${primitive.id}`, gadgetScope });
    }
  }
  return apps;
}

/** Legacy runtime data that is this person's alone: files of bots nobody else is in, and their private chats. */
function eraseRuntime(sql: Sql, who: Who) {
  const bots = queryAll<{ id: string }>(sql,
    `SELECT p.id FROM projects p WHERE p.space_id = ? AND (p.owner_user_id = ? OR (? = 1 AND ${ORPHAN_BOT}))
       AND p.entity_type = 'bot' AND p.role IS NOT 'space' AND NOT EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.user_id != ?) ORDER BY p.id`,
    who.spaceId, who.userId, who.alone ? 1 : 0, who.userId).map((row) => row.id);
  queryAll(sql, "DELETE FROM workspace_files WHERE project_id IN (SELECT value FROM json_each(?))", JSON.stringify(bots));
  const own = sessions(sql, { ...who, scope: "user" }).filter((session) => session.whole).map((session) => session.id);
  return { project_ids: bots, session_ids: own };
}

export async function handleDataExport(sql: Sql, request: Request, secret: string): Promise<Response> {
  const tenantId = request.headers.get("x-naelao-tenant-id") ?? "";
  if (request.method !== "POST" || !tenantId || !await verifyInternalRequest(request.clone() as Request, tenantId, secret))
    return Response.json({ error_code: "forbidden" }, { status: 403 });
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || body.tenant_id !== tenantId) return Response.json({ error_code: "forbidden" }, { status: 403 });
  const { space_id: spaceId, user_id: userId, scope } = body;
  if (typeof spaceId !== "string" || !spaceId || typeof userId !== "string" || !userId || (scope !== "user" && scope !== "space"))
    return Response.json({ error_code: "bad_request" }, { status: 400 });
  const who: Who = { tenantId, spaceId, userId, scope, alone: body.alone === true };
  const action = new URL(request.url).pathname.replace("/data-export/", "");
  // `agents`: named bots answer in their own session objects, whose memory export and erasure must visit too.
  if (action === "index") return Response.json({ projects: projects(sql, who), sessions: sessions(sql, who),
    agents: queryAll<{ id: string }>(sql, "SELECT id FROM agent_definitions WHERE space_id = ? ORDER BY id LIMIT 200", spaceId).map((row) => row.id) });
  if (action === "shared-apps") return Response.json({ apps: await sharedApps(sql, who) });
  if (action === "erase-runtime") return Response.json(eraseRuntime(sql, who));
  if (action === "rows") {
    const data = rows(sql, who, String(body.section), Math.max(0, Number(body.offset) || 0));
    return data ? Response.json({ data, more: data.length === PAGE }) : Response.json({ error_code: "bad_request" }, { status: 400 });
  }
  if (action !== "messages") return Response.json({ error_code: "not_found" }, { status: 404 });
  const session = sessions(sql, who).find((item) => item.id === body.session_id);
  if (!session) return Response.json({ error_code: "not_found" }, { status: 404 });
  const data = queryAll<{ seq: number }>(sql,
    `SELECT rowid AS seq, id, role, content, author_type, author_id, tool_name, created_at FROM messages
     WHERE session_id = ? AND rowid > ? AND (? = 1 OR author_id = ?) ORDER BY rowid LIMIT ${PAGE}`,
    session.id, Math.max(0, Number(body.after) || 0), session.whole ? 1 : 0, userId);
  return Response.json({ data, after: data.at(-1)?.seq ?? 0, more: data.length === PAGE });
}
