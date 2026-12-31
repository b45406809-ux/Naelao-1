// Plain words for what a bot wants to do.

import { t } from "@/lib/i18n/screens/chat";

/** Phrases for actions whose name does not read as a verb ("Bash.platform_commands" read as
 *  "Space wants to platform commands." on staging, 2026-12-20). */
const ACTION_PHRASES = {
  bash: "chat.action.bash",
  "bash.platform_commands": "chat.action.commands",
  "workers.build": "chat.action.buildHelper",
  "workers.delegate": "chat.action.delegate",
  "engine.plan_and_delegate_goal": "chat.action.delegateMany",
  "skill.read": "chat.action.readSkill",
  "browser.navigate": "chat.action.openPage",
  "web.search": "chat.action.searchWeb",
  "workflow.create": "chat.action.createWorkflow",
  "workflow.run": "chat.action.runWorkflow",
  "workflow.cancel": "chat.action.cancelWorkflow",
  "workflow.retry": "chat.action.retryWorkflow",
  askuser: "chat.action.ask",
} as const;

const ACTION_VERBS = new Set(["add", "answer", "approve", "build", "call", "cancel", "change", "check", "click", "close", "copy", "create",
  "delete", "download", "draft", "edit", "extract", "fetch", "fill", "find", "get", "install", "list", "move", "navigate", "open", "post",
  "read", "remove", "rename", "reply", "run", "save", "schedule", "search", "see", "send", "set", "share", "sign", "start", "stop",
  "submit", "summarize", "type", "update", "upload", "use", "write", "index", "translate", "transcribe", "compress", "query",
  "inspect", "resume", "retry", "signal", "click", "scroll", "press", "screenshot", "record", "replay", "attach", "pay", "book", "invite"]);

export function humanAction(name: string): string {
  const id = name.trim().toLowerCase();
  if (Object.hasOwn(ACTION_PHRASES, id)) return t(ACTION_PHRASES[id as keyof typeof ACTION_PHRASES]);
  const words = name.replace(/^[a-z]+[._:]/i, "").replace(/[._-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim().toLowerCase();
  if (!words) return t("chat.action.some");
  return ACTION_VERBS.has(words.split(" ")[0]!) ? words : t("chat.action.use", { name: words });
}

export function paramPreview(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 120 ? `${text.slice(0, 117)}…` : text;
}
