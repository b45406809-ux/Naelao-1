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
  tier: "economy" | "standard" | "strong";
}

export const WORKER_ROSTER: readonly RosterWorker[] = [
  { id: "coder", title: "Coder", use_for: "write or change files, run scripts (python3/node), build, test, archives",
    tools: ["Bash", "Read", "Write", "Edit", "code.run_js", "code.execute_python"], shell: ["python3", "node", "tar", "zip", "yq", "jq", "sqlite3", "curl"],
    skills: ["reusable-command-authoring"], tier: "standard" },
  { id: "researcher", title: "Researcher", use_for: "search the web, read pages and documents, compare sources, cite",
    tools: ["web-search.search", "web-search.fetch_page", "Bash"], shell: ["fetch-md", "curl", "jq"], skills: ["conversation-research-worker"], tier: "economy" },
  { id: "data", title: "Data analyst", use_for: "CSV/JSON/YAML/SQLite data: clean, query, summarise, chart-ready tables",
    tools: ["Bash", "Read", "Write", "code.execute_python"], shell: ["sqlite3", "python3", "jq", "yq", "awk", "sort"], skills: [], tier: "economy" },
  { id: "browser", title: "Browser operator", use_for: "operate websites: log in, click, fill forms, screenshot",
    tools: ["browser-use.navigate", "browser-use.act", "browser-use.screenshot"], shell: ["browse", "see"], skills: [], tier: "standard" },
  { id: "comms", title: "Communications", use_for: "draft and send email, SMS or calls (sending always needs approval)",
    tools: ["business-email.draft", "business-email.send", "phone.draft", "phone.send"], shell: ["mail", "phone"], skills: [], tier: "economy" },
  { id: "writer", title: "Writer", use_for: "documents, reports, canvases and deliverables in the workspace",
    tools: ["Read", "Write", "Edit", "document-processing.convert"], shell: ["cat", "pandoc"], skills: [], tier: "standard" },
];

export function findRosterWorker(id: string): RosterWorker | undefined {
  return WORKER_ROSTER.find((worker) => worker.id === id.trim().toLowerCase());
}

/** The brief handed to a delegated worker so it knows its role, tools and skills. */
export function workerBrief(worker: Pick<RosterWorker, "title" | "tools" | "shell" | "skills">, task: string): string {
  return [
    `You are the ${worker.title} worker.`,
    `Use these tools: ${worker.tools.join(", ") || "none"}.`,
    worker.shell.length ? `Shell commands available in Bash: ${worker.shell.join(", ")}.` : "",
    worker.skills.length ? `Read these skills first (skill read <name>): ${worker.skills.join(", ")}.` : "",
    `Task: ${task}`,
  ].filter(Boolean).join("\n");
}
