import { readBoundedResponseText } from "../shared/bounded-response-text.js";
import { parseShell, shellWords } from "./shell-parser.js";

export interface CliDispatch {
  operation: string;
  params: Record<string, unknown>;
}
/**
 * Planner coordination commands. These are deliberately parsed here, at the Bash boundary,
 * rather than exposed as native model tools. The planner gets one stable shell-shaped interface;
 * the operation names and structured payloads stay internal to the worker runtime.
 */
function plannerCoordinationCli(words: string[], rawCommand?: string): CliDispatch | null {
  if (words[0] !== "naelao") return null;
  if (words[1] === "op") {
    const operation = words[2] ?? "";
    if (!/^[a-z][a-z0-9_.-]{0,127}$/i.test(operation) || ["Bash", "Naelao"].includes(operation))
      throw new Error("usage: naelao op <operation> --params '<JSON object>'");
    if (!words.includes("--params")) throw new Error("usage: naelao op <operation> --params '<JSON object>'");
    const params = jsonFlag(words, rawCommand, "--params");
    if (!params || typeof params !== "object" || Array.isArray(params))
      throw new Error("naelao op --params must be a JSON object");
    return { operation, params: params as Record<string, unknown> };
  }
  // `naelao audio.speak {"text":"hi"}` is how a model writes an operation it was told the name of: take it as `op`.
  if (/^[a-z][a-z0-9_-]*\.[a-z0-9_.-]+$/i.test(words[1] ?? "") && rawCommand) {
    const rest = rawCommand.slice(rawCommand.indexOf(words[1]!) + words[1]!.length).trim().replace(/^--params\s+/, "").replace(/^'([\s\S]*)'$/, "$1");
    if (rest.startsWith("{")) {
      let params: unknown;
      try { params = JSON.parse(rest); } catch { throw new Error(`usage: naelao op ${words[1]} --params '<JSON object>'`); }
      if (params && typeof params === "object" && !Array.isArray(params)) return { operation: words[1]!, params: params as Record<string, unknown> };
    }
    // The flag spelling of the same: `naelao project.create_from_template --template_id client --name "Acme"`.
    if (rest.startsWith("--") && words[1] !== "project.shell") {
      const { positional, body } = bodyAndFlags(words.slice(2));
      if (!positional.length && Object.keys(body).length && Object.values(body).every((value) => typeof value === "string")) return { operation: words[1]!, params: body };
    }
  }
  if (words[1] === "environment") {
    const action = words[2] ?? "list";
    if (!["list", "execute", "status", "artifact_publish", "artifact_restore", "artifact_import", "artifact_export"].includes(action)) throw new Error("usage: naelao environment list|execute");
    const { body } = bodyAndFlags(words.slice(3));
    const input = words.includes("--json") ? jsonFlag(words, rawCommand, "--json") : body;
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("environment --json requires an object");
    const params = { ...(input as Record<string, unknown>) };
    if (typeof params.capabilities === "string") params.capabilities = params.capabilities.split(",").map(value => value.trim()).filter(Boolean);
    if (params.expected_hash === "absent") params.expected_hash = null;
    return { operation: "environment." + action, params };
  }
  if (words[1] === "tunnel") {
    const action = words[2] ?? "list";
    const { positional, body } = bodyAndFlags(words.slice(3));
    if (!["list", "inspect", "exec", "status", "cancel"].includes(action)) throw new Error("usage: naelao tunnel list|inspect|exec|status|cancel");
    if (action !== "list" && !positional[0]) throw new Error("tunnel requires an explicit machine name");
    if (action === "exec" && typeof body.command !== "string") throw new Error("usage: naelao tunnel exec <machine> --command <command> [--job] [--minutes <n>] [--request-id <id>]");
    if (action === "cancel" && !body.request_id) throw new Error("cancel requires --request-id");
    return { operation: "tunnel." + action, params: { ...body, machine: positional[0] } };
  }

  if (words[1] === "goal") {
    const action = words[2] ?? "plan";
    if (action !== "plan") throw new Error("usage: naelao goal plan --json '<objective and tasks>' (there is no goal status: a Delegate or goal plan call returns each worker's result when it finishes)");
    const { body } = bodyAndFlags(words.slice(3));
    const input = words.includes("--json") ? jsonFlag(words, rawCommand, "--json") : body;
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new Error("naelao goal plan --json requires an object");
    }
    const params = input as Record<string, unknown>;
    if (typeof params.objective !== "string" || !params.objective.trim() || !Array.isArray(params.tasks)) {
      throw new Error("naelao goal plan requires objective and tasks");
    }
    return { operation: "engine.plan_and_delegate_goal", params };
  }

  if (words[1] === "agent") {
    if (words[2] !== "send") throw new Error("usage: naelao agent send --id <worker-id> --task <follow-up>");
    const { body } = bodyAndFlags(words.slice(3));
    if (typeof body.id !== "string" || !body.id.trim() || typeof body.task !== "string" || !body.task.trim())
      throw new Error("usage: naelao agent send --id <worker-id> --task <follow-up>");
    return { operation: "agent.send", params: { id: body.id, task: body.task } };
  }

  if (words[1] === "workers") {
    const action = words[2] ?? "list";
    const { positional, body } = bodyAndFlags(words.slice(3));
    if (action === "list") return { operation: "workers.list", params: {} };
    if (action === "show" && (positional[0] || body.id)) return { operation: "workers.show", params: { id: positional[0] ?? body.id } };
    if (action === "delegate") return { operation: "workers.delegate", params: { worker: body.worker ?? positional[0], task: body.task } };
    if (action === "build") return { operation: "workers.build", params: body };
    throw new Error("usage: naelao workers list | show <id> | delegate --worker <id> --task <text> | build --name <n> --tools <a,b> [--skills <a,b>] --task <text>");
  }
  if (words[1] === "tools") {
    const query = words.slice(3).join(" ").trim();
    if (words[2] === "search" && query) return { operation: "tools.search", params: { query } };
    if (words[2] === "describe" && words[3]) return { operation: "tools.describe", params: { name: words[3] } };
    throw new Error("usage: naelao tools search <query> | naelao tools describe <operation>");
  }
  if (words[1] === "skills") return interceptPlatformWordsSkill(words.slice(1));

  if (words[1] === "project" && words[2] === "agents") {
    const action = words[3] ?? "list";
    if (action === "list") {
      const { body } = bodyAndFlags(words.slice(4));
      return { operation: "thread.list_project_agents", params: typeof body.query === "string" ? { query: body.query } : {} };
    }
    const { body } = bodyAndFlags(words.slice(4));
    if (action === "consult") {
      if (typeof body.agent_id !== "string" || typeof body.message !== "string") {
        throw new Error("usage: naelao project agents consult --agent-id <id> --message <text>");
      }
      return { operation: "thread.consult", params: body };
    }
    if (action === "delegate") {
      if (typeof body.agent_id !== "string" || typeof body.task !== "string") {
        throw new Error("usage: naelao project agents delegate --agent-id <id> --task <text>");
      }
      return { operation: "thread.delegate", params: body };
    }
    throw new Error("usage: naelao project agents [list|consult|delegate] ...");
  }

  if (words[1] === "project" && words[2] === "sessions") {
    if (words[3] === "ask") {
      const { positional, body } = bodyAndFlags(words.slice(4));
      const sessionId = positional[0] ?? body.session_id;
      const question = typeof body.question === "string" ? body.question : positional.slice(1).join(" ");
      if (typeof sessionId !== "string" || !sessionId || !question.trim()) throw new Error("usage: naelao project sessions ask <session-id> --question <text>");
      return { operation: "project_journal.ask_session", params: { session_id: sessionId, question } };
    }
    if (words[3] === "tell") {
      const rest = words.slice(4);
      const { positional, body } = bodyAndFlags(rest.filter((word) => word !== "--stop"));
      const sessionId = positional[0] ?? body.session_id ?? body.session;
      const message = typeof body.message === "string" ? body.message : positional.slice(1).join(" ");
      if (typeof sessionId !== "string" || !sessionId || !message.trim()) throw new Error("usage: naelao project sessions tell <session-id|all> --message <text> [--stop]");
      return { operation: "project_journal.tell_session", params: { session_id: sessionId, message, ...(rest.includes("--stop") ? { stop: true } : {}) } };
    }
    if ((words[3] ?? "list") !== "list" || words.length > 4) throw new Error("usage: naelao project sessions list | ask <session-id> --question <text> | tell <session-id|all> --message <text> [--stop]");
    return { operation: "project_journal.list_sessions", params: {} };
  }

  if (words[1] === "schedule") {
    const usage = "usage: naelao schedule list | create --name <name> --cron '<5 fields, UTC>' --goal <text> | update <id> [--cron <c>] [--goal <text>] [--name <n>] | pause <id> | resume <id> | cancel <id>";
    const action = words[2] ?? "list";
    const { positional, body } = bodyAndFlags(words.slice(3));
    const id = positional[0] ?? body.id;
    if (action === "list") return { operation: "schedule.list", params: {} };
    if (action === "create") {
      if (typeof body.cron !== "string" || typeof body.goal !== "string") throw new Error(usage);
      return { operation: "schedule.create", params: body };
    }
    if (!["update", "pause", "resume", "cancel"].includes(action) || typeof id !== "string" || !id) throw new Error(usage);
    return { operation: `schedule.${action}`, params: { ...body, id } };
  }

  if (words[1] === "project" && words[2] === "say") {
    const { positional, body } = bodyAndFlags(words.slice(3));
    const project = positional[0] ?? body.project;
    const message = typeof body.message === "string" ? body.message : positional.slice(1).join(" ");
    if (typeof project !== "string" || !project || !message.trim()) throw new Error("usage: naelao project say <project name> --message <text>");
    return { operation: "project_journal.say_in_project", params: { project, message } };
  }

  if (words[1] === "project" && words[2] === "decision") {
    const { positional, body } = bodyAndFlags(words.slice(3));
    const decisionId = positional[0] ?? body.decision_id;
    const revisionValue = body.revision;
    const revision = typeof revisionValue === "string" ? Number(revisionValue) : revisionValue;
    if (typeof decisionId !== "string" || !decisionId || !Number.isSafeInteger(revision) || (revision as number) < 1
      || positional.length > 1 || Object.keys(body).some(key => key !== "revision" && key !== "decision_id")) {
      throw new Error("usage: naelao project decision <decision-id> --revision <positive-integer>");
    }
    return { operation: "project_journal.read_decision", params: { decision_id: decisionId, revision } };
  }

  if (words[1] === "worker" && words[2]) {
    if (words[2] === "run" || words.includes("--task")) {
      const workerId = words[2] === "run" ? words[3] : words[2];
      const { body } = bodyAndFlags(words.slice(words[2] === "run" ? 4 : 3));
      if (!workerId || typeof body.task !== "string" || !body.task.trim()) throw new Error("usage: naelao worker run <worker_id> --task <objective>");
      return { operation: "delegate_to_space_worker", params: { worker_id: workerId, task: body.task } };
    }
    const workerId = words[2];
    const { positional, body } = bodyAndFlags(words.slice(3));
    const operation = typeof body.operation === "string" ? body.operation : positional[0];
    if (!operation) throw new Error("usage: naelao worker <worker_id> <operation> [--params <json>]");
    let params: Record<string, unknown> = {};
    if (body.params !== undefined) {
      try {
        const parsed = jsonFlag(words, rawCommand, "--params") ?? (typeof body.params === "string" ? JSON.parse(body.params) : body.params);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("object required");
        params = parsed as Record<string, unknown>;
      } catch {
        throw new Error("naelao worker --params must be a JSON object");
      }
    }
    return {
      operation: "delegate_to_space_worker",
      params: { worker_id: workerId, task: { operation, params } },
    };
  }

  throw new Error("usage: naelao project agents list|consult|delegate, naelao project sessions list|ask|tell, naelao project say, naelao op <operation> --params '<JSON object>' or naelao worker <worker_id> <operation>");
}

/** Recover JSON flags before shell tokenization removes JSON's inner quotes. */
/**
 * `[naelao] goal plan --json <object>` whose whole remainder is exactly one JSON object (optionally
 * wrapped in single quotes). Planner JSON routinely contains apostrophes ("it's", 'surprise'), which
 * close a shell single quote early, so the shell tokenizer refused the command after the person had
 * already approved it. Nothing may follow the closing brace, so no second command can ride along.
 */
export function directGoalPlanCommand(command: string): Record<string, unknown> | undefined {
  const match = command.trim().match(/^(?:naelao\s+)?goal\s+plan\s+--json\s+([\s\S]+)$/);
  if (!match) return undefined;
  let raw = match[1]!.trim();
  if (raw.startsWith("'") && raw.endsWith("'")) raw = raw.slice(1, -1).trim();
  if (!raw.startsWith("{") || !raw.endsWith("}")) return undefined;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return undefined; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const params = value as Record<string, unknown>;
  if (typeof params.objective !== "string" || !params.objective.trim() || !Array.isArray(params.tasks)) return undefined;
  return params;
}

/** A script run by the shell hands over its words, already unquoted, without the raw text (`--params '{}'` in a
 *  pipeline or a list of commands): the flag's value is then the word after it. */
function jsonFlag(words: string[], command: string | undefined, flag: string): unknown {
  if (command !== undefined) return rawJsonFlag(command, flag);
  const at = words.indexOf(flag);
  return at < 0 ? undefined : rawJsonFlag(`${flag} ${words[at + 1] ?? ""}`, flag);
}

function rawJsonFlag(command: string | undefined, flag: string): unknown {
  if (!command) return undefined;
  const marker = command.indexOf(flag);
  if (marker < 0) return undefined;
  let raw = command.slice(marker + flag.length).trim();
  if (!raw) return undefined;
  if (raw.startsWith("'") && raw.endsWith("'")) raw = raw.slice(1, -1);
  const candidates = [raw, raw.replace(/\\\\"/g, '"')];
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start >= 0 && end > start) {
    const objectText = raw.slice(start, end + 1);
    candidates.push(objectText, objectText.replace(/\\\\"/g, '"'));
  }
  for (const candidate of candidates) {
    try {
      const first = JSON.parse(candidate);
      return typeof first === "string" ? JSON.parse(first) : first;
    } catch {
      // Try the next shell-quoting representation.
    }
  }
  return undefined;
}

/** Shell-word parser without eval, substitution, redirection, or expansion. */
export function parseCliWords(command: string): string[] {
  return shellWords(command);
}

/** Maps terminal-native platform commands to existing authorized production operations. */
export function interceptPlatformCli(command: string): CliDispatch | null {
  const tree = parseShell(command);
  if (tree.length !== 1 || tree[0]!.commands.length !== 1 || tree[0]!.commands[0]!.redirects.length) return null;
  const words = tree[0]!.commands[0]!.argv;
  return interceptPlatformWords(words, command);
}

export function interceptPlatformWords(words: string[], command?: string): CliDispatch | null {
  // Here, not only for a command on its own, so that `mail inbox | grep …` reads the mail it says it does.
  if(words[0]==="phone"){
    const operation=({status:"phone.status",inbox:"phone.inbox",read:"phone.read",actions:"phone.actions",draft:"phone.draft",send:"phone.send"} as Record<string,string>)[words[1]??"status"];
    if(!operation)throw new Error("usage: phone status|inbox|read|actions|draft|send");
    const {body,positional}=bodyAndFlags(words.slice(2));return{operation,params:{...body,...positional[0]?{id:positional[0]}:{}}};
  }
  if(words[0]==="mail"){
    const operation=({identity:"mail.identity",inbox:"mail.inbox",read:"mail.read",draft:"mail.draft",send:"mail.send"} as Record<string,string>)[words[1]??"identity"];
    if(!operation)throw new Error("usage: mail identity|inbox|read|draft|send");
    const {body,positional}=bodyAndFlags(words.slice(2));return{operation,params:{...body,...positional[0]?{id:positional[0]}:{}}};
  }
  const plannerCommand = plannerCoordinationCli(words, command);
  if (plannerCommand) return plannerCommand;
  if (words[0] === "conversation") {
    const action = words[1] ?? "search";
    if (action !== "search" && action !== "research")
      throw new Error("usage: conversation search|research <query> [--limit 1..20] [--scan-limit 50..10000] [--before-id <cursor>] [--process summarize|extract|compress]");
    const { positional, body } = bodyAndFlags(words.slice(2));
    const input = words.includes("--json") ? jsonFlag(words, command, "--json") : body;
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("conversation --json requires an object");
    const params = { ...(input as Record<string, unknown>) };
    const query = params.query ?? positional.join(" ").trim();
    if (typeof query !== "string" || !query.trim()) throw new Error("usage: conversation search|research <query>");
    params.query = query.trim();
    for (const key of ["limit", "scan_limit"] as const) {
      if (typeof params[key] === "string") params[key] = Number(params[key]);
    }
    if (typeof params.entities === "string") {
      try { params.entities = rawJsonFlag(command, "--entities") ?? JSON.parse(params.entities); }
      catch { throw new Error("conversation --entities requires a JSON object"); }
    }
    if (action === "search") {
      delete params.process;
      delete params.entities;
    }
    return { operation: `conversation.${action}`, params };
  }
  if (words[0] === "document") {
    const action = words[1];
    if (!["summarize", "extract", "compress", "partition"].includes(action ?? "")) throw new Error("usage: document summarize|extract|compress|partition --path <workspace-file> [--entities <json>] [--query <question>]");
    const { body } = bodyAndFlags(words.slice(2));
    const input = words.includes("--json") ? jsonFlag(words, command, "--json") : body;
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("document --json requires an object");
    const params = { ...input } as Record<string, unknown>;
    if (typeof params.entities === "string") {
      try { params.entities = rawJsonFlag(command, "--entities") ?? JSON.parse(params.entities); }
      catch { throw new Error("document --entities requires a JSON object"); }
    }
    if (typeof params.max_output_tokens === "string") { params.maxOutputTokens = Number(params.max_output_tokens); delete params.max_output_tokens; }
    if (typeof params.threshold === "string") params.threshold = Number(params.threshold);
    if (typeof params.rate === "string" && params.rate !== "auto") params.rate = Number(params.rate);
    return { operation: `document.${action}`, params };
  }
  if (words[0] === "knowledge" && words[1] === "brief") {
    const { body } = bodyAndFlags(words.slice(2));
    return { operation: "knowledge.search_brief", params: { query: body.query, ...(body.top_k !== undefined ? { top_k: Number(body.top_k) } : {}) } };
  }
  if (words[0] === "attachment") {
    const action = words[1] ?? "list";
    if (action === "list" && words.length === 2) return { operation: "attachment.list", params: {} };
    if (["inspect", "read", "ocr"].includes(action) && words[2] && words.length === 3) {
      return { operation: `attachment.${action}`, params: { id: words[2] } };
    }
    if (action === "copy" && words[2] && words[3] && words.length === 4) {
      return { operation: "attachment.copy", params: { id: words[2], path: words[3] } };
    }
    throw new Error("usage: attachment list | attachment inspect <id> | attachment read <id> | attachment ocr <id> | attachment copy <id> <workspace-path>");
  }
  if (words[0] === "skill" || words[0] === "skills") {
    const action = words[1] ?? "list";
    if (action === "list" && words.length <= 2) return { operation: "skill.list", params: {} };
    if (action === "search" && words.slice(2).join(" ").trim()) return { operation: "skill.search", params: { query: words.slice(2).join(" ").trim() } };
    if (action === "read" && words[2]) return { operation: "skill.read", params: { name: words[2], args: words.slice(3) } };
    throw new Error("usage: skill list | skill search <query> | skill read <name>");
  }
  if (words[0] === "tool" && words[1] === "help" && words[2]) {
    return { operation: "tools.describe", params: { name: words[2] } };
  }
  if (words[0] === "runtime") {
    if (words[1] === "list" && words.length === 2) return { operation: "runtime.list", params: {} };
    if (words[1] === "find" && words[2] && words.length === 3) return { operation: "runtime.find", params: { binary: words[2] } };
    throw new Error("usage: runtime list | runtime find <binary>");
  }
  if (words[0] === "lsp") {
    const action = words[1];
    if (!["index", "find-refs", "find-symbol", "get-signatures", "status"].includes(action ?? ""))
      throw new Error("usage: lsp index [path ...] | find-refs <name> | find-symbol <name> | get-signatures <path> | status");
    return { operation: "lsp.command", params: { argv: words.slice(1) } };
  }
  if (words[0] === "workflow" && words[1] === "run" && words[2]) {
    return { operation: "workflow.run", params: { name: words[2], params: {}, detach: words.includes("--detach") } };
  }
  if (words[0] === "schedule" && words[1] === "--cron" && words[2] && words[3]) {
    return { operation: "workflow.schedule", params: { cron: words[2], name: words[3] } };
  }
  if (words[0] === "browse" && words[1]) {
    return { operation: "browser.navigate", params: { url: words[1], save_screenshot: true, accessibility_text: true } };
  }
  if (words[0] === "see") {
    const cropAt = words.indexOf("--crop");
    const path = words[1] && words[1] !== "--crop" ? words[1] : "latest";
    if (path === "display" || path === "computer") return { operation: "computer.see", params: {} };
    return { operation: "browser.see", params: { path, ...(cropAt >= 0 && words[cropAt + 1] ? { crop: words[cropAt + 1] } : {}) } };
  }
  const scoped = words[0]?.match(/^(ext|auto):([a-z][a-z0-9_-]*)$/i);
  // Models read the "ext:" namespace as "call this extension" and write `ext:web-search search <q>`.
  // web-search is a prebuilt, not a daemon (daemons only take start/stop/status/query/symbols), so
  // that used to ask for approval and then fail. Route it to the read-only prebuilt operation.
  if (scoped && scoped[1]!.toLowerCase() === "ext" && scoped[2]!.toLowerCase() === "web-search") {
    const [action, ...rest] = words.slice(1);
    const text = rest.join(" ").trim();
    if ((action === "search" || action === "query") && text) return { operation: "search", params: { query: text } };
    if ((action === "fetch" || action === "fetch_page" || action === "fetch-page" || action === "read") && rest[0]) return { operation: "fetch_page", params: { url: rest[0] } };
    throw new Error("usage: ext:web-search search <query> | ext:web-search fetch <url> (or the web-search.search tool)");
  }
  if (scoped) return { operation: `${scoped[1]!.toLowerCase()}:${scoped[2]!}`, params: { argv: words.slice(1) } };
  if (words[0] === "avos" && words[1] === "chore" && words[2]) {
    return { operation: "avos.chore", params: { name: words[2], argv: words.slice(3) } };
  }
  if (words[0] === "avos") throw new Error("usage: avos chore <name> [args]");
  return null;
}

export interface VirtualCliVault {
  fetchWithAuth(url: string, options: { credentialName: string; method?: string; idempotencyKey?: string; body?: unknown; headers?: Record<string, string>; auth?: { type: "basic"; username: string } }): Promise<Response>;
}
export interface SynthesizedCliStore { read(path: string): Promise<string | null>; write(path: string, source: string): Promise<void> }
export interface VirtualCliDaemonRegistry { execute(name: string, argv: string[]): Promise<unknown> }
export interface VirtualCliNamespaceRegistry { execute(name: string, argv: string[]): Promise<unknown> }
export interface MarkdownFetchResult { url: string; status: number; content: string; content_type?: string; format?: string; truncated?: boolean }
export interface VirtualCliContext { vault?: VirtualCliVault; tenantId: string; spaceId: string; projectId?: string; fetchMarkdown?: (url: string) => Promise<MarkdownFetchResult>; daemons?: VirtualCliDaemonRegistry; automations?: VirtualCliNamespaceRegistry; chores?: VirtualCliNamespaceRegistry }
export interface VirtualCliResult { exit_code: number; stdout: string; stderr?: string }

const API_COMMANDS = new Set(["api", "stripe", "gh", "r2", "resend", "twilio"]);
export function isRegisteredVirtualCli(name: string): boolean { return API_COMMANDS.has(name) || name === "jq" || name === "fetch-md"; }

function bodyAndFlags(args: string[]): { positional: string[]; body: Record<string, unknown> } {
  const positional: string[] = [];
  const body: Record<string, unknown> = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!arg.startsWith("--")) { positional.push(arg); continue; }
    const [raw, inline] = arg.slice(2).split("=", 2);
    const value = inline ?? (args[i + 1] && !args[i + 1]!.startsWith("--") ? args[++i] : true);
    body[raw!.replaceAll("-", "_")] = value;
  }
  return { positional, body };
}
async function responseText(response: Response): Promise<string> {
  let text: string;
  try { text = await readBoundedResponseText(response, response.ok ? 1024 * 1024 : 8 * 1024); }
  catch { throw new Error(response.ok ? "virtual_cli_response_too_large" : `virtual_cli_http_${response.status}:response_body_unavailable`); }
  if (!response.ok) throw new Error(`virtual_cli_http_${response.status}:${text.slice(0, 300)}`);
  try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
}
function jqValue(filter: string, input: string): string {
  let value: unknown = JSON.parse(input);
  if (filter !== ".") {
    if (!/^\.(?:[A-Za-z_$][\w$]*|\d+)(?:\.(?:[A-Za-z_$][\w$]*|\d+))*$/.test(filter)) throw new Error("jq: unsupported deterministic filter");
    for (const key of filter.slice(1).split(".")) value = (value as Record<string, unknown> | undefined)?.[key];
  }
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

/** Credential-safe V8 dispatcher: only logical vault names cross this boundary. */
export class VirtualCliDispatcher {
  constructor(private readonly ctx: VirtualCliContext, private readonly store?: SynthesizedCliStore) {
    if (!ctx.tenantId || !ctx.spaceId) throw new Error("virtual_cli_scope_required");
  }
  async execute(words: string[], stdin = ""): Promise<VirtualCliResult | null> {
    const [command, ...args] = words;
    if (!command) return null;
    const daemon = command.match(/^ext:([a-z][a-z0-9_-]*)$/i)?.[1];
    if (daemon) {
      if (!this.ctx.daemons) throw new Error("daemon_registry_unavailable");
      const result = await this.ctx.daemons.execute(daemon, args);
      return { exit_code: 0, stdout: JSON.stringify(result, null, 2) };
    }
    const automation = command.match(/^auto:([a-z][a-z0-9_-]*)$/i)?.[1];
    if (automation) {
      if (!this.ctx.automations) throw new Error("automation_registry_unavailable");
      if (!/^(?:trigger|status|pause)$/.test(args[0] ?? "")) throw new Error("usage: auto:<automation> [trigger|status|pause]");
      return { exit_code: 0, stdout: JSON.stringify(await this.ctx.automations.execute(automation, args), null, 2) };
    }
    if (command === "avos") {
      if (args[0] !== "chore" || !args[1]) throw new Error("usage: avos chore <name> [args]");
      if (!this.ctx.chores) throw new Error("chore_registry_unavailable");
      return { exit_code: 0, stdout: JSON.stringify(await this.ctx.chores.execute(args[1], args.slice(2)), null, 2) };
    }
    if (command === "jq") return { exit_code: 0, stdout: jqValue(args[0] ?? ".", stdin) };
    if (command === "fetch-md") {
      if (args.length !== 1 || !/^https?:\/\//i.test(args[0]!)) throw new Error("usage: fetch-md <http(s)-url>");
      if (!this.ctx.fetchMarkdown) throw new Error("fetch-md unavailable: knowledge worker is not configured");
      const result = await this.ctx.fetchMarkdown(args[0]!);
      if (result.status < 200 || result.status >= 300) {
        return { exit_code: 1, stdout: "", stderr: `fetch-md failed (HTTP ${result.status})${result.content ? `: ${result.content.slice(0, 300)}` : ""}` };
      }
      const notes = [
        result.format === "markdown" ? undefined : `Server returned ${result.content_type || "an unspecified content type"}; content is unconverted source, not Markdown-for-agents.`,
        result.truncated ? "Response was truncated at the platform content limit." : undefined,
      ].filter(Boolean).join(" ");
      return { exit_code: 0, stdout: result.content, ...(notes ? { stderr: notes } : {}) };
    }
    if (!API_COMMANDS.has(command)) return null;
    const { positional, body } = bodyAndFlags(args);
    let url: string; let credentialName: string; let method = "GET"; let providerBodyOverride: unknown; let omitProviderBody = false;
    let providerHeaders: Record<string, string> = { "content-type": "application/json" };
    if (command === "api") {
      if (positional[0] !== "request" || positional.length !== 3) throw new Error("usage: api request <method> <https-url> --credential <vault-name> [--body <json>] [--headers <json>] [--idempotency-key <key>]");
      method = positional[1]!.toUpperCase();
      if (!/^(GET|HEAD|POST|PUT|PATCH|DELETE)$/.test(method)) throw new Error("api_method_denied");
      url = positional[2]!;
      let parsed: URL;
      try { parsed = new URL(url); } catch { throw new Error("api_https_url_required"); }
      if (parsed.protocol !== "https:" || parsed.username || parsed.password || url.length > 2048) throw new Error("api_https_url_required");
      credentialName = String(body["credential"] ?? "");
      if (!/^[A-Za-z0-9_]{1,64}(?:::[A-Za-z0-9_]{1,32})?$/.test(credentialName)) throw new Error("usage: api request <method> <https-url> --credential <vault-name>");
      let requestBody: unknown;
      if (body["body"] !== undefined) {
        if (typeof body["body"] !== "string" || body["body"].length > 65_536) throw new Error("api_body_limit");
        if (method === "GET" || method === "HEAD") throw new Error("api_body_not_allowed_for_read");
        try { requestBody = JSON.parse(body["body"]); } catch { throw new Error("api_body_must_be_json"); }
      }
      let headers: Record<string, string> = {};
      if (body["headers"] !== undefined) {
        if (typeof body["headers"] !== "string" || body["headers"].length > 4096) throw new Error("api_headers_invalid");
        let parsedHeaders: unknown;
        try { parsedHeaders = JSON.parse(body["headers"]); } catch { throw new Error("api_headers_invalid"); }
        if (!parsedHeaders || typeof parsedHeaders !== "object" || Array.isArray(parsedHeaders) || Object.values(parsedHeaders).some(value => typeof value !== "string")) throw new Error("api_headers_invalid");
        headers = parsedHeaders as Record<string, string>;
        try { new Headers(headers); } catch { throw new Error("api_headers_invalid"); }
      }
      const idempotencyKey = typeof body["idempotency_key"] === "string" ? body["idempotency_key"] : undefined;
      if (["POST", "PUT", "PATCH", "DELETE"].includes(method) && (!idempotencyKey || !/^[A-Za-z0-9._:-]{1,120}$/.test(idempotencyKey))) throw new Error("api_idempotency_key_required");
      if (!this.ctx.vault) throw new Error("virtual_cli_credentials_unavailable");
      const response = await this.ctx.vault.fetchWithAuth(url, {
        credentialName, method,
        ...(requestBody === undefined ? {} : { body: requestBody }),
        ...(idempotencyKey ? { idempotencyKey } : {}),
        headers,
      });
      return { exit_code: response.ok ? 0 : 1, stdout: await responseText(response) };
    } else if (command === "stripe") {
      const [resource, action = "list", id, ...extra] = positional;
      if (!resource) throw new Error("usage: stripe <resource> <action>");
      if (!/^[A-Za-z0-9_/-]+$/.test(resource) || resource.split("/").some((part) => !part || part === "." || part === "..")) throw new Error("stripe_resource_invalid");
      if (extra.length || !["list", "create", "retrieve", "get", "update", "delete"].includes(action)) throw new Error("usage: stripe <resource> list|create|retrieve|update|delete [id] [--field value]");
      const needsId = ["retrieve", "get", "update", "delete"].includes(action);
      if (needsId !== Boolean(id)) throw new Error("stripe_resource_id_required");
      const resourcePath = resource.split("/").map(encodeURIComponent).join("/");
      url = `https://api.stripe.com/v1/${resourcePath}${id ? `/${encodeURIComponent(id)}` : ""}`;
      credentialName = "STRIPE_KEY";
      method = ["list", "retrieve", "get"].includes(action) ? "GET" : action === "delete" ? "DELETE" : "POST";
      providerHeaders = { "content-type": "application/x-www-form-urlencoded" };
    } else if (command === "gh") {
      credentialName = "GITHUB_TOKEN";
      if (positional[0] === "api") {
        const endpoint = positional[1];
        if (positional.length !== 2 || !endpoint || endpoint.startsWith("/") || endpoint.includes("?") || endpoint.includes("#")) {
          throw new Error("usage: gh api <endpoint-path> [--method GET|POST|PUT|PATCH|DELETE] [--params <json>] [--body <json>] [--idempotency-key <key>]");
        }
        const parts = endpoint.split("/");
        if (parts.some((part) => !part || part === "." || part === ".." || !/^[A-Za-z0-9_.-]+$/.test(part))) throw new Error("gh_endpoint_invalid");
        url = `https://api.github.com/${parts.map(encodeURIComponent).join("/")}`;
        const requestedMethod = typeof body.method === "string" ? body.method.toUpperCase() : "GET";
        delete body.method;
        if (!/^(GET|POST|PUT|PATCH|DELETE)$/.test(requestedMethod)) throw new Error("gh_method_denied");
        method = requestedMethod;
        let params: unknown;
        let requestBody: unknown;
        try {
          if (body.params !== undefined) params = typeof body.params === "string" ? JSON.parse(body.params) : body.params;
          if (body.body !== undefined) requestBody = typeof body.body === "string" ? JSON.parse(body.body) : body.body;
        } catch { throw new Error("gh_params_must_be_json"); }
        delete body.params;
        delete body.body;
        const validObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
        if (params !== undefined && !validObject(params)) throw new Error("gh_params_must_be_object");
        if (requestBody !== undefined && !validObject(requestBody)) throw new Error("gh_body_must_be_object");
        if (["GET", "HEAD"].includes(method)) {
          if (requestBody !== undefined) throw new Error("gh_body_not_allowed_for_read");
          if (params) {
            const query = new URLSearchParams();
            for (const [key, value] of Object.entries(params)) {
              if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") query.append(key, String(value));
              else if (Array.isArray(value) && value.every((item) => ["string", "number", "boolean"].includes(typeof item))) value.forEach((item) => query.append(key, String(item)));
              else throw new Error("gh_params_invalid");
            }
            const target = new URL(url);
            query.forEach((value, key) => target.searchParams.append(key, value));
            url = target.toString();
          }
        } else {
          if (params !== undefined && requestBody !== undefined) throw new Error("gh_params_and_body_conflict");
          providerBodyOverride = requestBody ?? params;
          omitProviderBody = providerBodyOverride === undefined;
        }
      } else if (positional[0] === "repos" && positional[1] === "list" && positional.length === 2) {
        url = "https://api.github.com/user/repos";
        const target = new URL(url);
        for (const [key, value] of Object.entries(body)) {
          if (key === "idempotency_key") continue;
          if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") throw new Error("gh_params_invalid");
          target.searchParams.append(key, String(value));
        }
        url = target.toString();
        for (const key of Object.keys(body)) delete body[key];
      } else {
        throw new Error("usage: gh api <endpoint-path> [--method GET|POST|PUT|PATCH|DELETE] [--params <json>] [--body <json>] [--idempotency-key <key>]");
      }
    } else if (command === "resend") {
      if (positional[0] !== "emails" || positional[1] !== "send") throw new Error("usage: resend emails send [--field value]");
      url = "https://api.resend.com/emails"; credentialName = "RESEND_API_KEY"; method = "POST";
    } else if (command === "r2") {
      const [accountId, action, bucket] = positional;
      if (!accountId || !/^[a-fA-F0-9]{32}$/.test(accountId)) throw new Error("usage: r2 <account-id> list|get|create|delete [bucket] [--location-hint <region>] [--idempotency-key <key>]");
      if (!["list", "get", "create", "delete"].includes(action ?? "")) throw new Error("usage: r2 <account-id> list|get|create|delete [bucket]");
      if ((action === "list") !== (positional.length === 2) || (action !== "list" && positional.length !== 3)) throw new Error("r2_bucket_required");
      if (bucket !== undefined && !/^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/.test(bucket)) throw new Error("r2_bucket_invalid");
      const collectionUrl = `https://api.cloudflare.com/client/v4/accounts/${accountId}/r2/buckets`;
      const key = bucket && action !== "create" ? `/${encodeURIComponent(bucket)}` : "";
      url = collectionUrl + key;
      credentialName = "CLOUDFLARE_API_TOKEN";
      method = action === "list" || action === "get" ? "GET" : action === "delete" ? "DELETE" : "POST";
      if (action === "list") {
        const target = new URL(url);
        for (const [name, value] of Object.entries(body)) {
          if (name === "idempotency_key") continue;
          if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") throw new Error("r2_params_invalid");
          target.searchParams.append(name, String(value));
        }
        url = target.toString();
        for (const name of Object.keys(body)) delete body[name];
      } else if (action === "create") {
        if (Object.keys(body).some((name) => !["idempotency_key", "location_hint"].includes(name))) throw new Error("r2_create_parameter_invalid");
        const locationHint = body.location_hint;
        if (locationHint !== undefined && (typeof locationHint !== "string" || !/^[a-zA-Z0-9-]{2,16}$/.test(locationHint))) throw new Error("r2_location_hint_invalid");
        providerBodyOverride = { name: bucket, ...(locationHint ? { locationHint } : {}) };
        providerHeaders = { "content-type": "application/json" };
      } else if (action === "get" || action === "delete") {
        if (Object.keys(body).some((name) => name !== "idempotency_key")) throw new Error("r2_params_invalid");
        if (action === "delete") omitProviderBody = true;
      }
    } else {
      const [accountSid, resource, action] = positional;
      if (!accountSid || !resource || !action || !/^AC[a-fA-F0-9]{32}$/.test(accountSid) || !/^[A-Za-z][A-Za-z0-9]*$/.test(resource)) {
        throw new Error("usage: twilio <account-sid> <resource> <list|get|create|update|delete> [id] [--field value]");
      }
      const allowedActions = ["list", "get", "create", "update", "delete"];
      if (!allowedActions.includes(action)) throw new Error("usage: twilio <account-sid> <resource> <list|get|create|update|delete> [id] [--field value]");
      const id = positional[3];
      if (positional.length > 4 || (["get", "update", "delete"].includes(action) !== Boolean(id))) throw new Error("twilio_resource_id_required");
      const collection = resource[0]!.toUpperCase() + resource.slice(1);
      url = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/${collection}${id ? `/${encodeURIComponent(id)}` : ""}.json`;
      credentialName = "TWILIO_AUTH_TOKEN";
      method = ["list", "get"].includes(action) ? "GET" : action === "delete" ? "DELETE" : "POST";
      if (method === "DELETE") omitProviderBody = true;
      providerHeaders = { "content-type": "application/x-www-form-urlencoded" };
    }
    if (!this.ctx.vault) throw new Error("virtual_cli_credentials_unavailable");
    const idempotencyKey = typeof body["idempotency_key"] === "string" ? body["idempotency_key"] : undefined;
    delete body["idempotency_key"];
    if (!["GET", "HEAD"].includes(method) && (!idempotencyKey || !/^[A-Za-z0-9._:-]{1,120}$/.test(idempotencyKey))) {
      throw new Error("api_idempotency_key_required");
    }
    let providerBody: unknown = omitProviderBody ? undefined : (providerBodyOverride ?? body);
    if (command === "stripe" || command === "twilio") {
      const fields = new URLSearchParams();
      for (const [key, value] of Object.entries(body)) {
        if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") fields.append(key, String(value));
      }
      if (method === "GET") {
        const target = new URL(url);
        fields.forEach((value, key) => target.searchParams.append(key, value));
        url = target.toString();
      } else {
        providerBody = method === "POST" && fields.size ? fields.toString() : undefined;
      }
    }
    const response = await this.ctx.vault.fetchWithAuth(url, {
      credentialName,
      method,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      ...(providerBody !== undefined && method !== "GET" && method !== "HEAD" ? { body: providerBody } : {}),
      headers: providerHeaders,
      ...(command === "twilio" ? { auth: { type: "basic" as const, username: positional[0]! } } : {}),
    });
    return { exit_code: 0, stdout: await responseText(response) };
  }
  static validateSynthesized(name: string, source: string): void {
    VirtualCliDispatcher.synthesizedCapabilities(source);
    if (!/^[a-z][a-z0-9_-]{0,63}$/i.test(name)) throw new Error("invalid_command_name");
    // Persisted commands created before the TypeScript annotation requirement used the same
    // two-argument ABI as plain JavaScript. Accept both spellings while still rejecting any
    // different export/signature.
    if (new TextEncoder().encode(source).byteLength > 16_384 || !/export\s+async\s+function\s+run\s*\(\s*args(?:\s*:\s*string\[\])?\s*,\s*ctx(?:\s*:\s*RuntimeContext)?\s*\)/.test(source)) throw new Error("invalid_synthesized_command_schema");
    if (/\b(?:eval|Function)\s*\(|\bimport\s*\(|\b(?:WebSocket|connect|createConnection|Deno)\b|\b(?:process\.env|ctx\.vault\.(?:get|read)|STRIPE_KEY|GITHUB_TOKEN|RESEND_API_KEY)\b/.test(source)) throw new Error("unsafe_synthesized_command");
    if (/\$\{[^}]+\}/.test(source)) throw new Error("unsafe_string_interpolation");
  }
  static synthesizedCapabilities(source: string): string[] {
    const headers = source.match(/^\/\/ @naelao-capabilities: (.+)$/gm) ?? [];
    if (!headers.length) return [];
    if (headers.length !== 1) throw new Error("invalid_command_capabilities");
    let value: unknown;
    try { value = JSON.parse(headers[0]!.slice("// @naelao-capabilities: ".length)); } catch { throw new Error("invalid_command_capabilities"); }
    if (!Array.isArray(value) || value.length > 64 || value.some(capability => typeof capability !== "string" || !/^(?:tool:[A-Za-z][A-Za-z0-9_.:-]{0,180}|storage\.(?:read|write|list)|proxy\.request)$/.test(capability))) throw new Error("invalid_command_capabilities");
    return [...new Set(value as string[])];
  }
  async registerSynthesized(name: string, source: string): Promise<string> {
    VirtualCliDispatcher.validateSynthesized(name, source);
    if (!this.store) throw new Error("virtual_cli_store_unavailable");
    const path = `/.avos/bin/${name}.ts`;
    await this.store.write(path, source);
    return path;
  }
}

/** `naelao skills ...` is the same as the `skill ...` command. */
function interceptPlatformWordsSkill(words: string[]): CliDispatch {
  const action = words[1] ?? "list";
  if (action === "list") return { operation: "skill.list", params: {} };
  if (action === "search" && words.slice(2).join(" ").trim()) return { operation: "skill.search", params: { query: words.slice(2).join(" ").trim() } };
  if (action === "read" && words[2]) return { operation: "skill.read", params: { name: words[2], args: words.slice(3) } };
  throw new Error("usage: naelao skills list | search <query> | read <name>");
}
