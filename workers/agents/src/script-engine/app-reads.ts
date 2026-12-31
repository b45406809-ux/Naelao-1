/**
 * Which connected-app calls only read. These run without asking (owner, 2026-12-31: looking things up is
 * not sensitive). Anything that cannot be told apart is treated as a write and asks.
 */
import { hubFetch, resolveServer } from "./prebuilt/mcp-connector.js";
import type { ScriptEngineEnv } from "./types.js";

/** The stand-in name the approval plan trusts for read-only `mcp.call`. Asking first about `mcp.call` removes it. */
export const APP_READ_ACTION = "mcp.call:read";

const READ_VERBS = new Set(["GET", "LIST", "SEARCH", "FETCH", "FIND", "READ"]);
/** Words that mean something changes, is sent or is spent, wherever they appear in the name. */
const EFFECT_WORDS = new Set(("ADD AND APPROVE ARCHIVE ASSIGN BUY CANCEL CLEAR CLOSE COPY CREATE DELETE DOWNLOAD EDIT EXECUTE EXPORT GENERATE IMPORT "
  + "INSERT INVITE MARK MERGE MODIFY MOVE OR PATCH PAY POST PUBLISH PURCHASE PUT REFUND REJECT REMOVE RENAME REPLY RESET REVOKE RUN SEND SET SHARE "
  + "SUBMIT SUBSCRIBE SYNC TRASH UNSUBSCRIBE UPDATE UPLOAD WRITE").split(" "));

/** Composio names its actions TOOLKIT_VERB_THING, so the verb is the second word. */
export function isComposioRead(slug: string): boolean {
  if (!/^[A-Z0-9]+(_[A-Z0-9]+)+$/.test(slug)) return false;
  const words = slug.split("_");
  return READ_VERBS.has(words[1]!) && !words.some((word) => EFFECT_WORDS.has(word));
}

export async function isReadOnlyAppCall(env: ScriptEngineEnv, params: Record<string, unknown>): Promise<boolean> {
  const ref = typeof params.server === "string" ? params.server.trim() : "";
  const tool = typeof params.tool === "string" ? params.tool.trim() : "";
  if (!ref || !tool) return false;
  try {
    const ctx = { env, run: async () => { throw new Error("unavailable"); } };
    const server = await resolveServer(ctx, ref);
    const listed = (await hubFetch(ctx, "/mcp-servers", { method: "GET" })) as { data?: Array<{ id: string; connector_provider?: string }> };
    // Only names we or Composio wrote are believed. A custom server can call a delete "get".
    return listed.data?.find((item) => item.id === server.id)?.connector_provider === "composio"
      ? isComposioRead(tool)
      : false;
  } catch {
    return false;
  }
}
