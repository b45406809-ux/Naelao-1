/** What a bot is shown of an app's actions. A provider's own catalogue entry (Composio) carries output schemas,
 *  versions and pages of guidance: for Gmail that overflowed the tool-output limit, so the bot saw a cut-off
 *  preview, under the app's display names, and went looking for the rest. Only what a call needs is kept. */
export interface AppTool { name: string; description: string; schema?: Record<string, unknown>; source: Record<string, unknown> }

/** Above this many actions, a server's listing is searched (workers/mcp-hub/src/tool-search.ts). */
export const SHOW_ALL_UP_TO = 30;
const MATCHES = 10;
/** The bot sees about this much of one result; a longer one is cut. */
const SHOWN_CHARS = 1_800;

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const text = (value: unknown) => typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
const firstSentence = (value: unknown, max: number) => text(value).split(/(?<=[.!?]) /)[0]!.slice(0, max);
const fromCatalogue = (tool: AppTool) => tool.source["slug"] !== undefined || tool.source["input_parameters"] !== undefined;

/** `slug` is the name a Composio action is called by; its `name` is only a display title. */
export function appTool(raw: unknown): AppTool | undefined {
  const source = record(raw);
  const name = text(source?.["slug"]) || text(source?.["name"]);
  if (!source || !name) return undefined;
  const schema = record(source["inputSchema"]) ?? record(source["input_parameters"]) ?? record(source["input_schema"]);
  return { name, description: text(source["description"]), ...(schema ? { schema } : {}), source };
}

function parameter(value: unknown, required: boolean): string {
  const field = record(value) ?? {};
  const type = Array.isArray(field["type"]) ? field["type"].join("|") : text(field["type"]) || "value";
  const choices = Array.isArray(field["enum"]) ? ` (${field["enum"].slice(0, 6).map(String).join("|")})` : "";
  const about = firstSentence(field["description"], required ? 100 : 60);
  return `${type}${choices}${about ? `: ${about}` : ""}`;
}

function fields(schema: unknown, depth: number): string {
  const node = record(schema);
  const items = record(node?.["items"]);
  if (items) return `[${fields(items, depth)}]`;
  const properties = record(node?.["properties"]);
  if (!properties || depth === 0) return "";
  return `{${Object.entries(properties).map(([name, value]) => name + fields(value, depth - 1)).join(",")}}`;
}

/** Where to look in what `mcp.call` hands back, from the catalogue's declared output. A script that had to guess
 *  counted no messages in a full answer, and the bot ran every search again. */
function returned(tool: AppTool): string {
  const output = record(tool.source["output_parameters"]);
  const properties = record(output?.["properties"]);
  const shape = fields(properties?.["data"] ?? output, 2);
  return shape ? `result${shape}`.slice(0, 300) : "";
}

/** One action as it is shown. A server's own schema is left whole; a provider catalogue entry is cut down. */
export function shownTool(tool: AppTool): unknown {
  if (!fromCatalogue(tool)) return tool.source;
  const properties = record(tool.schema?.["properties"]) ?? {};
  const required = Array.isArray(tool.schema?.["required"]) ? tool.schema["required"].map(String) : [];
  const returns = returned(tool);
  return { name: tool.name, description: firstSentence(tool.description, 160), required, ...(returns ? { returns } : {}),
    params: Object.fromEntries(Object.entries(properties).map(([name, value]) => [name, parameter(value, required.includes(name))])) };
}

/** Word matching for when no ranking by meaning is to hand. */
function byWords(tools: AppTool[], search: string): AppTool[] {
  const words = search.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 2);
  const score = (tool: AppTool) => words.reduce((sum, word) =>
    sum + (tool.name.toLowerCase().includes(word) ? 4 : 0) + (tool.description.toLowerCase().includes(word) ? 1 : 0), 0);
  return tools.map((tool) => ({ tool, score: score(tool) })).sort((a, b) => b.score - a.score).map(({ tool }) => tool);
}

/** As many of the best matches in full as fit in one result, and the names of the rest. */
function matches(ordered: AppTool[], total: number) {
  const listing = (count: number) => ({ disclosure: "search" as const, total, tools: ordered.slice(0, count).map(shownTool),
    other_names: ordered.slice(count).map((tool) => tool.name) });
  let count = Math.min(MATCHES, ordered.length);
  while (count > 1 && JSON.stringify(listing(count)).length > SHOWN_CHARS) count--;
  return listing(count);
}

/** `listed` is the hub's answer; `ranked` puts the best matches for `search` first. */
export function showListing(listed: unknown, search: string, ranked?: AppTool[]): unknown {
  const answer = record(listed);
  if (!answer || !Array.isArray(answer["tools"])) return listed;
  const tools = answer["tools"].map(appTool).filter((tool): tool is AppTool => !!tool);
  const catalogue = tools.some(fromCatalogue);
  // A server's own listing is data a script may read whole: only a ranking by meaning changes it.
  if (!catalogue && !ranked) return listed;
  // A search the hub already answered (ten matches and the other names) is kept as it is.
  if (answer["disclosure"] === "search") return { ...answer, tools: tools.map(shownTool) };
  if (catalogue && !search) return { total: tools.length, names: tools.map((tool) => tool.name), parameters_shown_by: "search" };
  const ordered = ranked ?? byWords(tools, search);
  if (catalogue) return matches(ordered, tools.length);
  return { disclosure: "search", total: tools.length, tools: ordered.slice(0, MATCHES).map(shownTool),
    other_names: ordered.slice(MATCHES).map((tool) => tool.name) };
}
