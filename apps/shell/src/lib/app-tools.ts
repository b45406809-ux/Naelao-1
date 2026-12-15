// App tools in Naelao's own chat. A micro-app open in the canvas can declare tools by postMessage
// (`naelao.app-tools.register`); they ride along with the next message as `app.<name>` tools the bot
// may call. When the bot calls one, the run pauses, the chat asks the micro-app to run it, sends the
// result back, and the run continues. The tool runs inside the sandboxed micro-app with only what that
// app can already do. See packages/agent-sdk/src/app-tools.ts for the server side.

import { validateAppTools, type AppToolDefinition, type AppToolResult } from "@naelao/agent-sdk";

export type { AppToolDefinition, AppToolResult };

type Runner = (name: string, args: Record<string, unknown>) => Promise<AppToolResult>;
interface Entry { source: string; tools: AppToolDefinition[]; run: Runner; at: number }

const entries = new Map<string, Entry>();
let clock = 0;

/** Registers (or replaces) one app's tools. Returns a function that removes them. Throws on invalid tools. */
export function registerAppTools(source: string, tools: unknown, run: Runner): () => void {
  const checked = validateAppTools(tools);
  const entry: Entry = { source, tools: checked, run, at: ++clock };
  if (!checked.length) { entries.delete(source); return () => undefined; }
  entries.set(source, entry);
  return () => { if (entries.get(source) === entry) entries.delete(source); };
}

/** The tools to send with a new message: the most recently registered app's, since a run has one source. */
export function activeAppTools(): { app_tools: AppToolDefinition[]; app_tool_source: string } | null {
  let latest: Entry | undefined;
  for (const entry of entries.values()) if (!latest || entry.at > latest.at) latest = entry;
  return latest ? { app_tools: latest.tools, app_tool_source: latest.source } : null;
}

export interface PendingAppToolCall { call_id: string; name: string; args: Record<string, unknown>; source: string }

/** Reads the app-tool call out of a run's pending question, if it is one. */
export function pendingAppToolCall(pending: unknown): PendingAppToolCall | null {
  const call = pending && typeof pending === "object" ? (pending as { app_tool?: unknown }).app_tool : undefined;
  if (!call || typeof call !== "object") return null;
  const c = call as { call_id?: unknown; name?: unknown; args?: unknown; source?: unknown };
  if (typeof c.call_id !== "string" || typeof c.name !== "string" || typeof c.source !== "string") return null;
  const args = c.args && typeof c.args === "object" && !Array.isArray(c.args) ? c.args as Record<string, unknown> : {};
  return { call_id: c.call_id, name: c.name, args, source: c.source };
}

/** Runs a call in the app that declared it. A closed app or an app error becomes a failed result, never a throw. */
export async function runAppToolCall(call: PendingAppToolCall, timeoutMs = 60_000): Promise<AppToolResult> {
  const entry = entries.get(call.source);
  if (!entry || !entry.tools.some((tool) => tool.name === call.name)) {
    return { ok: false, error: `The app that offers ${call.name} is not open any more.` };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      entry.run(call.name, call.args),
      new Promise<AppToolResult>((resolve) => { timer = setTimeout(() => resolve({ ok: false, error: `The app did not answer within ${Math.round(timeoutMs / 1000)} seconds.` }), timeoutMs); }),
    ]);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message.slice(0, 300) : "The app could not run this tool." };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** For tests. */
export function clearAppTools(): void { entries.clear(); }
