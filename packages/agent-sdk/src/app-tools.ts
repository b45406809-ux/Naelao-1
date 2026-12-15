// App tools: tools that the person's own app declares and runs, not Naelao. Two kinds of app send them:
// - an AG-UI client such as CopilotKit, which lists them in RunAgentInput.tools;
// - a Naelao micro-app in the canvas, which registers them with the shell by postMessage.
//
// The bot sees each one as the operation `app.<name>`. When the bot calls one, the run pauses and the app
// is asked to run it; the app sends the result back and the run resumes with that result as a completed
// step. The tool runs in the person's browser with the person's own access, never with Naelao's
// credentials or connectors, so it can do nothing the person could not already do in that app.

export interface AppToolDefinition {
  name: string;
  description: string;
  /** JSON Schema for the arguments. */
  parameters?: Record<string, unknown>;
}

export interface AppToolCall {
  call_id: string;
  name: string;
  args: Record<string, unknown>;
  /** "ag-ui" or "micro-app:<appId>". */
  source: string;
}

export interface AppToolResult { ok: boolean; output?: unknown; error?: string }

export const APP_TOOL_PREFIX = "app.";
export const MAX_APP_TOOLS = 20;
export const MAX_APP_TOOL_SCHEMA_BYTES = 8 * 1024;
export const MAX_APP_TOOLS_BYTES = 32 * 1024;
export const MAX_APP_TOOL_RESULT_BYTES = 32 * 1024;
const NAME = /^[A-Za-z][A-Za-z0-9_]{0,47}$/;
const SOURCE = /^(ag-ui|micro-app:[a-z][a-z0-9_-]{1,63})$/;

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;

export function appToolOperation(name: string): string {
  return `${APP_TOOL_PREFIX}${name}`;
}

export function isAppToolSource(value: unknown): value is string {
  return typeof value === "string" && SOURCE.test(value);
}

/** Checks a list of app tools. Throws `app_tools_invalid: <why>` so routes can return it as a 400. */
export function validateAppTools(input: unknown): AppToolDefinition[] {
  if (input === undefined || input === null) return [];
  const fail = (why: string): never => { throw new Error(`app_tools_invalid: ${why}`); };
  if (!Array.isArray(input)) fail("app tools must be a list");
  const list = input as unknown[];
  if (list.length > MAX_APP_TOOLS) fail(`at most ${MAX_APP_TOOLS} app tools`);
  const names = new Set<string>();
  const out: AppToolDefinition[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail("each app tool must be an object");
    const tool = raw as Record<string, unknown>;
    if (typeof tool.name !== "string" || !NAME.test(tool.name)) fail("names use letters, digits and _ (max 48), starting with a letter");
    const name = tool.name as string;
    if (names.has(name)) fail(`duplicate name ${name}`);
    names.add(name);
    const description = typeof tool.description === "string" ? tool.description.trim() : "";
    if (!description || description.length > 1000) fail(`${name} needs a description of at most 1000 characters`);
    let parameters: Record<string, unknown> | undefined;
    if (tool.parameters !== undefined) {
      if (!tool.parameters || typeof tool.parameters !== "object" || Array.isArray(tool.parameters)) fail(`${name} parameters must be a JSON Schema object`);
      let size = 0;
      try { size = bytes(tool.parameters); } catch { fail(`${name} parameters must be plain JSON`); }
      if (size > MAX_APP_TOOL_SCHEMA_BYTES) fail(`${name} parameters are larger than 8 KB`);
      parameters = JSON.parse(JSON.stringify(tool.parameters)) as Record<string, unknown>;
    }
    out.push({ name, description, ...(parameters ? { parameters } : {}) });
  }
  if (bytes(out) > MAX_APP_TOOLS_BYTES) fail("app tools are larger than 32 KB in total");
  return out;
}

/** Checks a result an app sends back. Oversized output is replaced by a note, so a finished action is never reported as failed. */
export function normalizeAppToolResult(input: unknown): AppToolResult {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("app_tool_result_invalid");
  const raw = input as Record<string, unknown>;
  if (typeof raw.ok !== "boolean") throw new Error("app_tool_result_invalid");
  if (!raw.ok) return { ok: false, error: typeof raw.error === "string" && raw.error.trim() ? raw.error.trim().slice(0, 1000) : "The app could not run this tool." };
  if (raw.output === undefined) return { ok: true };
  let size: number;
  try { size = bytes(raw.output); } catch { throw new Error("app_tool_result_invalid"); }
  if (size > MAX_APP_TOOL_RESULT_BYTES) return { ok: true, output: { result_omitted: true, reason: "The app's result was larger than 32 KB." } };
  return { ok: true, output: JSON.parse(JSON.stringify(raw.output)) as unknown };
}

/** The parameter hint the bot reads for one app tool. */
export function appToolHint(tool: AppToolDefinition): string {
  const schema = tool.parameters ? ` Arguments (JSON Schema): ${JSON.stringify(tool.parameters)}` : " No arguments.";
  return `${tool.description}${schema} Runs in the person's app; the run pauses until the app answers.`;
}
