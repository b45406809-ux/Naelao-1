// Every page of the app is a session: a chat plus a canvas of panels. This file names them all.

import type { IconName } from "./icons";
import type { t } from "@/lib/i18n/screens/shell";
import type { PanelId } from "./panels/registry";

type ShellKey = Parameters<typeof t>[0];

/** A Space bot session with its own polished canvas, written `#name` everywhere. */
export interface HashSession {
  name: string;
  /** The route below the product root. The addresses people already have keep working. */
  path: string;
  icon: IconName;
  /** What it is for, used in search. A message key. */
  about: ShellKey;
  panel: PanelId;
  /** Words shown in the empty chat. A message key. */
  ask: ShellKey;
}

export const HASH_SESSIONS: readonly HashSession[] = [
  { name: "approvals", path: "approvals", icon: "shield", about: "shell.hash.approvals.about", panel: "approvals", ask: "shell.hash.approvals.ask" },
  { name: "dashboard", path: "dashboard", icon: "chart", about: "shell.hash.dashboard.about", panel: "dashboard", ask: "shell.hash.dashboard.ask" },
  { name: "sessions", path: "sessions", icon: "chat", about: "shell.hash.sessions.about", panel: "sessions", ask: "shell.hash.sessions.ask" },
  { name: "bots", path: "bots", icon: "bot", about: "shell.hash.bots.about", panel: "team", ask: "shell.hash.bots.ask" },
  { name: "discover", path: "discover", icon: "compass", about: "shell.hash.discover.about", panel: "discover", ask: "shell.hash.discover.ask" },
  { name: "files", path: "files", icon: "folder", about: "shell.hash.files.about", panel: "files", ask: "shell.hash.files.ask" },
  { name: "knowledge", path: "knowledge", icon: "book", about: "shell.hash.knowledge.about", panel: "knowledge", ask: "shell.hash.knowledge.ask" },
  { name: "workflows", path: "workflows", icon: "flow", about: "shell.hash.workflows.about", panel: "workflows", ask: "shell.hash.workflows.ask" },
  { name: "apps", path: "connectors", icon: "plug", about: "shell.hash.apps.about", panel: "apps", ask: "shell.hash.apps.ask" },
  { name: "analytics", path: "analytics", icon: "chart", about: "shell.hash.analytics.about", panel: "analytics", ask: "shell.hash.analytics.ask" },
  { name: "api-keys", path: "api-keys", icon: "plug", about: "shell.hash.api-keys.about", panel: "apikeys", ask: "shell.hash.api-keys.ask" },
  { name: "usage", path: "usage", icon: "gauge", about: "shell.hash.usage.about", panel: "usage", ask: "shell.hash.usage.ask" },
  { name: "activity", path: "notifications", icon: "bell", about: "shell.hash.activity.about", panel: "activity", ask: "shell.hash.activity.ask" },
  { name: "settings", path: "settings", icon: "gear", about: "shell.hash.settings.about", panel: "settings", ask: "shell.hash.settings.ask" },
  { name: "projects", path: "shared-projects", icon: "folder", about: "shell.hash.projects.about", panel: "projects", ask: "shell.hash.projects.ask" },
  { name: "plan", path: "plan", icon: "card", about: "shell.hash.plan.about", panel: "plan", ask: "shell.hash.plan.ask" },
  { name: "hire", path: "agents/new", icon: "hire", about: "shell.hash.hire.about", panel: "hire", ask: "shell.hash.hire.ask" },
  { name: "whatsapp", path: "whatsapp", icon: "phone", about: "shell.hash.whatsapp.about", panel: "whatsapp", ask: "shell.hash.whatsapp.ask" },
  { name: "telegram", path: "telegram", icon: "send", about: "shell.hash.telegram.about", panel: "telegram", ask: "shell.hash.telegram.ask" },
  { name: "schedules", path: "schedules", icon: "clock", about: "shell.hash.schedules.about", panel: "sched", ask: "shell.hash.schedules.ask" },
  { name: "channels", path: "channels", icon: "channels", about: "shell.hash.channels.about", panel: "channels", ask: "shell.hash.channels.ask" },
  { name: "inbox", path: "inbox", icon: "inbox", about: "shell.hash.inbox.about", panel: "inbox", ask: "shell.hash.inbox.ask" },
  { name: "computers", path: "computers", icon: "laptop", about: "shell.hash.computers.about", panel: "computers", ask: "shell.hash.computers.ask" },
  { name: "memory", path: "memory", icon: "memory", about: "shell.hash.memory.about", panel: "memory", ask: "shell.hash.memory.ask" },
  { name: "members", path: "members", icon: "people", about: "shell.hash.members.about", panel: "members", ask: "shell.hash.members.ask" },
  { name: "spaces", path: "spaces", icon: "spaces", about: "shell.hash.spaces.about", panel: "spaces", ask: "shell.hash.spaces.ask" },
  { name: "help", path: "help", icon: "help", about: "shell.hash.help.about", panel: "help", ask: "shell.hash.help.ask" },
  ...(process.env.NEXT_PUBLIC_PARTNER_CLIENTS === "true"
    ? [{ name: "clients", path: "clients", icon: "people", about: "shell.hash.clients.about", panel: "clients", ask: "shell.hash.clients.ask" } as const] : []),
];

export const hashSession = (name: string) => HASH_SESSIONS.find((item) => item.name === name);

export type View =
  | { kind: "new" }
  | { kind: "space"; threadId?: string; fresh?: boolean }
  | { kind: "hash"; name: string; rest: string[] }
  | { kind: "bot"; botId: string; threadId?: string; fresh?: boolean }
  | { kind: "project"; projectId: string }
  | { kind: "thread"; threadId: string }
  | { kind: "session"; sessionId: string }
  | { kind: "home" }
  | { kind: "missing" };

/** Old addresses that moved into another session. */
const MOVED: Record<string, string> = { agents: "bots", "agents/new": "hire", extensions: "discover", plugins: "discover", connectors: "apps", notifications: "activity", "shared-projects": "projects", "settings/billing": "plan", "projects/all": "bots", projects: "bots", "dashboard/assistant": "channels", threads: "sessions", apps: "apps", activity: "activity", hire: "hire" };

export function parseRoute(route: string): View {
  const parts = route.split("/").filter(Boolean).map(decodeURIComponent);
  const [a, b, c, d] = parts;
  if (!a || a === "home") return { kind: "home" };
  if (a === "new") return { kind: "new" };
  if (a === "tickets") return { kind: "space", ...(b === "new" ? { fresh: true } : b ? { threadId: b } : {}) };
  if ((a === "bots" || a === "projects") && b && b !== "all") {
    if ((c === "chats" || c === "threads") && d) return { kind: "bot", botId: b, threadId: d };
    if (c && c !== "new") return { kind: "missing" };
    return { kind: "bot", botId: b, ...(c === "new" ? { fresh: true } : {}) };
  }
  if (a === "agents" && b && b !== "new") return { kind: "bot", botId: b };
  if (a === "shared-projects" && b && b !== "new") return { kind: "project", projectId: b };
  if (a === "threads" && b) return { kind: "thread", threadId: b };
  if (a === "sessions" && b) return { kind: "session", sessionId: b };
  const moved = MOVED[`${a}/${b ?? ""}`] ?? MOVED[a];
  if (moved) return { kind: "hash", name: moved, rest: parts.slice(1) };
  if (hashSession(a)) return { kind: "hash", name: a, rest: parts.slice(1) };
  return { kind: "missing" };
}
