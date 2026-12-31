/** What a bot is shown of an app's actions. A provider's own catalogue entry (Composio) carries output schemas,
 *  versions and pages of guidance: for Gmail that overflowed the tool-output limit, so the bot saw a cut-off
 *  preview, under the app's display names, and went looking for the rest. Only what a call needs is kept. */
export interface AppTool { name: string; description: string; schema?: Record<string, unknown>; source: Record<string, unknown> }

/** Above this many actions, a listing without a search is names only (workers/mcp-hub/src/tool-search.ts). */
export const SHOW_ALL_UP_TO = 30;
const MATCHES = 10;

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const text = (value: unknown) => typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
const firstSentence = (value: unknown, max: number) => text(value).split(/(?<=[.!?]) /)[0]!.slice(0, max);

/** `slug` is the name a Composio action is called by; its `name` is only a display title. */
export function appTool(raw: unknown): AppTool | undefined {
  const source = record(raw);
  const name = text(source?.["slug"]) || text(source?.["name"]);
  if (!source || !name) return undefined;
  const schema = record(source["inputSchema"]) ?? record(source["input_parameters"]) ?? record(source["input_schema"]);
  return { name, description: text(source["description"]), ...(schema ? { schema } : {}), source };
}

function parameter(value: unknown): string {
  const field = record(value) ?? {};
  const type = Array.isArray(field["type"]) ? field["type"].join("|") : text(field["type"]) || "value";
  const choices = Array.isArray(field["enum"]) ? ` (${field["enum"].slice(0, 8).map(String).join("|")})` : "";
  const about = firstSentence(field["description"], 100);
  return `${type}${choices}${about ? `: ${about}` : ""}`;
}

/** One action as it is shown. A server's own schema is left whole; a provider catalogue entry is cut down. */
export function shownTool(tool: AppTool): unknown {
  if (tool.source["slug"] === undefined && tool.source["input_parameters"] === undefined) return tool.source;
  const properties = record(tool.schema?.["properties"]) ?? {};
  const required = Array.isArray(tool.schema?.["required"]) ? tool.schema["required"] : [];
  return { name: tool.name, description: firstSentence(tool.description, 200), required,
    params: Object.fromEntries(Object.entries(properties).map(([name, value]) => [name, parameter(value)])) };
}

/** Word matching for when no ranking by meaning is to hand. */
function byWords(tools: AppTool[], search: string): AppTool[] {
  const words = search.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 1);
  const score = (tool: AppTool) => words.reduce((sum, word) =>
    sum + (tool.name.toLowerCase().includes(word) ? 2 : 0) + (tool.description.toLowerCase().includes(word) ? 1 : 0), 0);
  return tools.map((tool) => ({ tool, score: score(tool) })).sort((a, b) => b.score - a.score).map(({ tool }) => tool);
}

/** `listed` is the hub's answer; `ranked` puts the best matches for `search` first. */
export function showListing(listed: unknown, search: string, ranked?: AppTool[]): unknown {
  const answer = record(listed);
  if (!answer || !Array.isArray(answer["tools"])) return listed;
  const tools = answer["tools"].map(appTool).filter((tool): tool is AppTool => !!tool);
  // A search the hub already answered (ten matches and the other names) is kept as it is.
  if (answer["disclosure"] === "search") return { ...answer, tools: tools.map(shownTool) };
  if (tools.length <= SHOW_ALL_UP_TO) return { ...answer, tools: tools.map(shownTool) };
  if (!search) return { total: tools.length, names: tools.map((tool) => tool.name), parameters_shown_by: "search" };
  const ordered = ranked ?? byWords(tools, search);
  return { disclosure: "search", total: tools.length, tools: ordered.slice(0, MATCHES).map(shownTool),
    other_names: ordered.slice(MATCHES).map((tool) => tool.name) };
}
