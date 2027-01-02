/** An extension's use of the accounts a person picked when they added it. It only ever reads: a durable workflow has
 * no approval step, so anything that would send or change is refused. The extension names an entry of its own
 * manifest and never sees the server, the token or the account. The MCP hub still decides whether the account may be
 * used; no private user is sent, so in a Space with several people only a shared account works. */
import { hubFetch } from "../script-engine/prebuilt/mcp-connector.js";
import { isReadOnlyTool, namesAnEffect } from "../script-engine/app-reads.js";
import { connectorActionKind } from "../connectors/bot-app-grants.js";
import { hasLeftSpace } from "../connectors/private-run.js";
import type { ScriptEngineEnv } from "../script-engine/types.js";

interface AccountRow { id: string; name: string; app: string | null; connected_by: string | null; connector_provider: string | null }
interface ListedTool { name?: string; slug?: string; tags?: unknown }

async function account(db: D1Database, tenantId: string, spaceId: string, serverId: string): Promise<AccountRow | null> {
  return db.prepare("SELECT id, name, app, connected_by, connector_provider FROM mcp_servers WHERE id = ? AND tenant_id = ? AND space_id = ?")
    .bind(serverId, tenantId, spaceId).first<AccountRow>();
}

/** A read by the catalogue's own declaration, or marked read-only by Composio. A name that says it changes or sends
 * something is never a read. */
function reads(row: AccountRow, action: string, listed: ListedTool | undefined): boolean {
  if (namesAnEffect(action)) return false;
  return connectorActionKind(row.app ?? row.name, action) === "read"
    || (row.connector_provider === "composio" && isReadOnlyTool({ ...listed, slug: action }));
}

const listTools = async (env: ScriptEngineEnv, serverId: string): Promise<ListedTool[]> =>
  ((await hubFetch({ env, run: async () => { throw new Error("unavailable"); } }, `/mcp-servers/${serverId}/tools`, { method: "GET" })) as { tools?: ListedTool[] }).tools ?? [];

export type AppCheck = { ok: true; connectedBy: string | null } | { ok: false; error_code: string; missing?: string[] };

/** At install: is this an account of the named app that may be used, and does it offer every action as a read? */
export async function checkExtensionApp(env: ScriptEngineEnv, db: D1Database, input: { serverId: string; app: string; actions: readonly string[]; changes?: readonly string[] }): Promise<AppCheck> {
  const row = await account(db, env.tenantId, env.spaceId, input.serverId);
  if (!row || (row.app ?? row.name) !== input.app) return { ok: false, error_code: "extension_app_account_mismatch" };
  let tools: ListedTool[];
  try { tools = await listTools(env, row.id); }
  catch { return { ok: false, error_code: "extension_app_account_unavailable" }; }
  const byName = new Map(tools.map(tool => [String(tool.slug ?? tool.name), tool]));
  const missing = [...input.actions, ...input.changes ?? []].filter(action => !byName.has(action));
  if (missing.length) return { ok: false, error_code: "extension_app_actions_missing", missing };
  const writes = input.actions.filter(action => !reads(row, action, byName.get(action)));
  if (writes.length) return { ok: false, error_code: "extension_app_actions_not_read_only", missing: writes };
  return { ok: true, connectedBy: row.connected_by };
}

export const extensionAppBindingKey = (tenantId: string, spaceId: string, installationId: string): string =>
  `extension-apps/${tenantId}/${spaceId}/${installationId}.json`;

export interface AppBinding { serverId: string; app: string; connectedBy: string | null; boundBy: string }

interface DeclaredEntry { id: string; app: string; actions: string[]; changes?: string[] }

export const declaredApps = (manifest: unknown): DeclaredEntry[] =>
  (manifest as { bundle?: { apps?: DeclaredEntry[] } } | undefined)?.bundle?.apps ?? [];

/** The account picked for one entry, if it is still that account and may still be used. Throws a plain code. */
export async function boundExtensionAccount(input: { env: ScriptEngineEnv; db: D1Database; bucket: R2Bucket; installationId: string; entry: DeclaredEntry }) {
  const { env, db, entry } = input;
  const stored = await input.bucket.get(extensionAppBindingKey(env.tenantId, env.spaceId, input.installationId));
  const binding = stored ? (await stored.json<{ entries?: Record<string, AppBinding> }>()).entries?.[entry.id] : undefined;
  if (!binding) throw new Error("extension_app_not_connected");
  // A name is reused after a disconnect and a reconnect can change whose account it is, so both are checked.
  const row = await account(db, env.tenantId, env.spaceId, binding.serverId);
  if (!row || (row.app ?? row.name) !== entry.app || row.connected_by !== binding.connectedBy) throw new Error("extension_app_account_changed");
  if (await hasLeftSpace(db, env.tenantId, env.spaceId, binding.boundBy)) throw new Error("extension_app_binder_left");
  env.privateConnectionUser = "";
  return row;
}

/** One call from an installed extension's workflow. `call` runs the ordinary `mcp.call`, with its per-bot app
 * permissions and audit. Throws a plain code when the account can no longer be used. */
export async function callExtensionApp(input: {
  env: ScriptEngineEnv; db: D1Database; bucket: R2Bucket; installationId: string;
  manifest: unknown; entryId: unknown; action: unknown; params: unknown;
  call: (params: { server: string; tool: string; params: Record<string, unknown> }) => Promise<unknown>;
}): Promise<unknown> {
  const { env, db } = input;
  const entry = declaredApps(input.manifest).find(item => item.id === input.entryId);
  const action = String(input.action ?? "");
  if (!entry || !entry.actions.includes(action)) throw new Error("extension_app_action_not_declared");
  const row = await boundExtensionAccount({ env, db, bucket: input.bucket, installationId: input.installationId, entry });
  const params = input.params && typeof input.params === "object" && !Array.isArray(input.params) ? input.params as Record<string, unknown> : {};
  const listed = row.connector_provider === "composio" ? (await listTools(env, row.id)).find(tool => tool.slug === action) : undefined;
  if (!reads(row, action, listed)) throw new Error("extension_app_action_not_read_only");
  return input.call({ server: row.name, tool: action, params });
}
