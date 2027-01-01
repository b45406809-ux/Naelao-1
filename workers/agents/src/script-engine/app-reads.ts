/**
 * Which connected-app calls only read. These run without asking (owner, 2026-12-31: looking things up is
 * not sensitive). Anything that cannot be told apart is treated as a write and asks.
 */
import { hubFetch, hubList, resolveServer } from "./prebuilt/mcp-connector.js";
import type { ScriptEngineEnv } from "./types.js";

/** The stand-in name the approval plan trusts for read-only `mcp.call`. Asking first about `mcp.call` removes it. */
export const APP_READ_ACTION = "mcp.call:read";

/** Finding out which apps and actions there are. It changes nothing, so it does not ask either. */
export const APP_LISTINGS: readonly string[] = ["mcp.list_servers", "mcp.list_tools"];

/** Words that mean something changes, is sent or is spent. A name carrying one asks even if marked read-only. */
const EFFECT_WORDS = new Set(("ADD APPROVE ARCHIVE ASSIGN BUY CANCEL CLEAR CLOSE COPY CREATE DELETE DOWNLOAD EDIT EXECUTE EXPORT GENERATE IMPORT "
  + "INSERT INVITE MARK MERGE MODIFY MOVE PATCH PAY POST PUBLISH PURCHASE PUT REFUND REJECT REMOVE RENAME REPLY RESET REVOKE RUN SEND SET SHARE "
  + "SUBMIT SUBSCRIBE SYNC TRASH UNSUBSCRIBE UPDATE UPLOAD WRITE").split(" "));
const CHANGE_HINTS = ["createHint", "updateHint", "destructiveHint"];

interface ComposioTool { slug?: string; tags?: unknown }

/** A tool name that says it changes, sends or spends something. */
export const namesAnEffect = (slug: string): boolean => slug.toUpperCase().split(/[_.-]/).some((word) => EFFECT_WORDS.has(word));

/** The app's own marking says read-only and nothing else does, and the name does not say otherwise. */
export function isReadOnlyTool(tool: ComposioTool | undefined): boolean {
  const tags = Array.isArray(tool?.tags) ? tool.tags : [];
  return tags.includes("readOnlyHint") && !CHANGE_HINTS.some((hint) => tags.includes(hint))
    && !namesAnEffect(String(tool?.slug));
}

/** A scripted loop asks about the same app many times; its tool list is read once per run. */
const listings = new WeakMap<ScriptEngineEnv, Map<string, ComposioTool[]>>();

export async function isReadOnlyAppCall(env: ScriptEngineEnv, params: Record<string, unknown>): Promise<boolean> {
  const ref = typeof params.server === "string" ? params.server.trim() : "";
  const tool = typeof params.tool === "string" ? params.tool.trim() : "";
  if (!ref || !tool) return false;
  try {
    const ctx = { env, run: async () => { throw new Error("unavailable"); } };
    const server = await resolveServer(ctx, ref);
    const listed = (await hubList(ctx, "/mcp-servers")) as { data?: Array<{ id: string; connector_provider?: string }> };
    // Only Composio's marking is believed. A custom server can call a delete read-only.
    if (listed.data?.find((item) => item.id === server.id)?.connector_provider !== "composio") return false;
    const known = listings.get(env) ?? new Map<string, ComposioTool[]>();
    listings.set(env, known);
    let tools = known.get(server.id);
    if (!tools) {
      tools = ((await hubFetch(ctx, `/mcp-servers/${server.id}/tools`, { method: "GET" })) as { tools?: ComposioTool[] }).tools ?? [];
      if (tools.length) known.set(server.id, tools);
    }
    return isReadOnlyTool(tools.find((item) => item.slug === tool));
  } catch {
    return false;
  }
}
