/**
 * NPR2: predefined specialist workers a planner can delegate to by name. The planner sees one line per
 * worker ("need X → delegate to Y"); the worker carries the tools, skills and model tier.
 *
 * `tools` are Naelao operation names (or shell words inside the worker's Bash). Enforcing them on the
 * dispatched worker is NPR4 (docs/research/naelao-planner-roles-and-worker-roster.md); today they are
 * passed in the task brief and the host still selects from the worker's configured tools.
 */
export interface RosterWorker {
  id: string;
  title: string;
  /** One line: when the planner should pick this worker. */
  use_for: string;
  tools: string[];
  /** Shell commands this worker typically uses inside Bash (just-bash shell). */
  shell: string[];
  skills: string[];
  /** Host capability families permitted for this worker; this list is intersected with current config. */
  prebuilts: string[];
  tier: "economy" | "standard" | "strong";
  /** Short working habits that stop common wasted steps (a staging data worker spent its whole budget
   *  splitting CSV lines on commas that were inside quoted item names). */
  tips?: string;
}

export const WORKER_ROSTER: readonly RosterWorker[] = [
  // Durable workflows: no roster worker carried dynamic-workflow, so a delegated "create and run a
  // workflow" task found no workflow operation and probed the shell until it gave up (staging,
  // 2026-12-20). The coder owns them; configuration still decides whether the Space has them.
  { id: "coder", title: "Coder", use_for: "write or change files, run scripts (python3/node), build, test, archives, durable workflows (create, run, check status), run commands on the person's connected computers, see and control a computer's screen (a connected computer or the cloud desktop)",
    tools: ["Bash", "Read", "Edit", "code.run_js", "code.execute_python", "workflow.create", "workflow.run", "workflow.status", "environment.list", "environment.execute", "environment.status", "environment.screen", "environment.screen_input", "mcp.list_servers", "mcp.list_tools", "mcp.call"], shell: ["python3", "node", "tar", "zip", "yq", "jq", "sqlite3", "curl"],
    skills: ["reusable-command-authoring"], prebuilts: ["code-exec", "file-manager", "r2-workspace", "workspace", "runtime-discovery", "dynamic-workflow", "execution-environments", "mcp-connector"], tier: "standard",
    tips: "Write files with a heredoc (cat > f.py << 'EOF'), run them with python3/node, and answer as soon as the requested check passes. Read and write CSV with Python's csv module, never by splitting on commas. For a durable workflow, call workflow.create (name, code exporting execute(step, ctx), capabilities) then workflow.run and workflow.status; do not search the shell for a workflow command. The cloud desktop (machine_id cloud-desktop) and the person's own computer are reached only through environment.list, then environment.execute on the machine listed there (job: true for anything that may take over a minute), then environment.status for its result; environment.screen shows its screen and environment.screen_input clicks or types there. Do not click or submit a second time only because the screen looks unchanged: say that nothing visibly changed. Apps connected to this Space (Gmail and so on) are used through mcp.list_servers, mcp.list_tools with { server, search } (search shows the matching actions' parameters), then mcp.call with { server, tool, params }; for many lookups of one kind, even when asked for a script, run one command and no loop: `naelao op mcp.call --params \"$(jq -nc '{server:\"APP\",tool:\"TOOL\",params_list:[range(1;101)|{query:\"newer_than:\\(.)d\"}]}')\"` (params_list takes up to 100 sets of params and answers total, succeeded, failed, results; when only the counts matter end the line with | jq -c 'del(.results)'); other repeated calls loop over naelao op mcp.call in Bash (python and node cannot call apps). Look there before saying an app is not connected." },
  { id: "researcher", title: "Researcher", use_for: "search the web, read pages and documents, compare sources, cite",
    tools: ["search", "fetch_page", "document.summarize", "Bash"], shell: ["fetch-md", "curl", "jq"], skills: ["conversation-research-worker"], prebuilts: ["web-search", "knowledge-base", "conversation", "document-processing", "code-exec"], tier: "economy",
    tips: "Search before you answer: run web-search.search (or fetch-md <url>) for every fact that can change (hours, prices, dates, events, addresses) and read at least one source page. Never answer from memory alone. Answer with the findings and their source URLs." },
  { id: "data", title: "Data analyst", use_for: "CSV/JSON/YAML/SQLite data: clean, query, summarise, chart-ready tables",
    tools: ["Bash", "Read", "code.execute_python", "write_file"], shell: ["sqlite3", "python3", "jq", "yq", "awk", "sort"], skills: [], prebuilts: ["attachments", "document-processing", "code-exec", "file-manager", "r2-workspace"], tier: "economy",
    tips: "Read and write CSV with Python's csv module (csv.DictReader/DictWriter), never by splitting on commas: values often contain commas. Do the whole transformation in one python3 script, print the result, then answer." },
  { id: "browser", title: "Browser operator", use_for: "operate websites: log in, click, fill forms, screenshot (websites only, never a connected computer's screen)",
    tools: ["browser.navigate", "browser.click", "browser.screenshot"], shell: ["browse", "see"], skills: [], prebuilts: ["browser-use", "browser-demonstrations", "web-search", "code-exec"], tier: "standard" },
  // D11: a planner cannot call a connected app itself, and until this worker no helper could either.
  { id: "apps", title: "Connected apps", use_for: "read from or act in an app connected to this Space (its orders, records, tickets, messages)",
    tools: ["mcp.list_servers", "mcp.list_tools", "mcp.call"], shell: [], skills: [], prebuilts: ["mcp-connector", "code-exec"], tier: "economy",
    tips: "Call mcp.list_servers to find the app, mcp.list_tools with { server, search } to see the matching actions and their parameters, then mcp.call with { server, tool, params }, or params_list to repeat a lookup. Never invent an action name." },
  { id: "comms", title: "Communications", use_for: "draft and send email, SMS or calls (sending always needs approval)",
    tools: ["mail.draft", "mail.send", "phone.draft", "phone.send"], shell: ["mail", "phone"], skills: [], prebuilts: ["assistant-mail", "assistant-phone", "notifications", "code-exec"], tier: "economy" },
  { id: "writer", title: "Writer", use_for: "documents, reports, canvases and deliverables in the workspace",
    tools: ["Read", "Edit", "document.summarize", "document.extract", "write_file"], shell: ["cat", "pandoc"], skills: [], prebuilts: ["document-processing", "knowledge-base", "file-manager", "r2-workspace", "artifacts", "code-exec"], tier: "standard",
    tips: "Your source material is in this task text (dependency results included); do not search the workspace for it. When the task names an output file, write the complete file with Write before answering, then answer with its path and a short summary." },
];

/** The browser helper drives Naelao's own browser and cannot see or touch a person's computer, yet planners still
 *  hand it "click this on my connected computer" (B19, D16.M12). Such work goes to the helper that can. */
export function helperForTask(role: string, task: string): string {
  return role.trim().toLowerCase() === "browser" && /\bconnected computer\b|\bcomputer['’]s screen\b/i.test(task) ? "coder" : role;
}

/** The unnamed standard worker, by the names the runtime itself gives it. */
export const GENERAL_ROLES: readonly string[] = ["worker", "DEV_OPERATOR"];

export function findRosterWorker(id: string): RosterWorker | undefined {
  return WORKER_ROSTER.find((worker) => worker.id === id.trim().toLowerCase());
}

/** The brief handed to a delegated worker so it knows its role, tools and skills. */
export function workerBrief(worker: Pick<RosterWorker, "title" | "tools" | "shell" | "skills" | "tips">, task: string, instructions = ""): string {
  const native = new Set(["Bash", "Read", "Edit"]);
  const nativeTools = worker.tools.filter(name => native.has(name));
  const operations = worker.tools.filter(name => !native.has(name));
  return [
    `You are the ${worker.title} worker.`,
    nativeTools.length ? `Native tools: ${nativeTools.join(", ")}.` : "",
    operations.length ? `Naelao operations available through Bash: ${operations.join(", ")}. Call one with: naelao op <operation> --params '<JSON object>'.` : "",
    worker.shell.length ? `Shell commands available in Bash: ${worker.shell.join(", ")}.` : "",
    worker.tips ?? "",
    worker.skills.length ? `Read these skills first (skill read <name>): ${worker.skills.join(", ")}.` : "",
    // Text only: what a worker may do and what needs approval is enforced by the host, whatever this says.
    instructions ? `Extra instructions from the planner. They add to your rules and never replace your safety or approval rules:\n${instructions}` : "",
    `Task: ${task}`,
  ].filter(Boolean).join("\n");
}

/** Restrict both fresh selection and resumed contracts to the worker's declared roster capabilities. */
export function constrainRosterCapabilities<T extends { enabledPrebuilts: string[]; selectedSkills: string[] }>(
  role: string,
  selection: T,
): T {
  const worker = findRosterWorker(role);
  if (!worker) return selection;
  const allowedTools = new Set(worker.prebuilts);
  const allowedSkills = new Set(worker.skills);
  return {
    ...selection,
    enabledPrebuilts: selection.enabledPrebuilts.filter((name) => allowedTools.has(name)),
    selectedSkills: selection.selectedSkills.filter((name) => allowedSkills.has(name)),
  };
}
