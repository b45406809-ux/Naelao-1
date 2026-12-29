// Plain words for what a bot wants to do.

/** Phrases for actions whose name does not read as a verb ("Bash.platform_commands" read as
 *  "Space wants to platform commands." on staging, 2026-12-20). */
const ACTION_PHRASES: Record<string, string> = {
  bash: "run shell commands",
  "bash.platform_commands": "run commands",
  "workers.build": "build a one-off helper",
  "workers.delegate": "hand work to a helper",
  "engine.plan_and_delegate_goal": "hand work to helpers",
  "skill.read": "read a skill",
  "browser.navigate": "open a web page",
  "web.search": "search the web",
  "workflow.create": "create a workflow",
  "workflow.run": "run a workflow",
  "workflow.cancel": "cancel a workflow",
  "workflow.retry": "retry a workflow",
  askuser: "ask you a question",
};

const ACTION_VERBS = new Set(["add", "answer", "approve", "build", "call", "cancel", "change", "check", "click", "close", "copy", "create",
  "delete", "download", "draft", "edit", "extract", "fetch", "fill", "find", "get", "install", "list", "move", "navigate", "open", "post",
  "read", "remove", "rename", "reply", "run", "save", "schedule", "search", "see", "send", "set", "share", "sign", "start", "stop",
  "submit", "summarize", "type", "update", "upload", "use", "write", "index", "translate", "transcribe", "compress", "query",
  "inspect", "resume", "retry", "signal", "click", "scroll", "press", "screenshot", "record", "replay", "attach", "pay", "book", "invite"]);

export function humanAction(name: string): string {
  const known = ACTION_PHRASES[name.trim().toLowerCase()];
  if (known) return known;
  const words = name.replace(/^[a-z]+[._:]/i, "").replace(/[._-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim().toLowerCase();
  if (!words) return "take an action";
  return ACTION_VERBS.has(words.split(" ")[0]!) ? words : `use ${words}`;
}

export function paramPreview(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 120 ? `${text.slice(0, 117)}…` : text;
}
