// Every page of the app is a session: a chat plus a canvas of panels. This file names them all.

import type { IconName } from "./icons";
import type { PanelId } from "./panels/registry";

/** A Space bot session with its own polished canvas, written `#name` everywhere. */
export interface HashSession {
  name: string;
  /** The route below the product root. The addresses people already have keep working. */
  path: string;
  icon: IconName;
  /** What it is for, used in search. */
  about: string;
  panel: PanelId;
  /** Words shown in the empty chat. */
  ask: string;
}

export const HASH_SESSIONS: readonly HashSession[] = [
  { name: "approvals", path: "approvals", icon: "shield", about: "Everything waiting on your OK", panel: "approvals", ask: "Ask why something needs your OK, or tell me what bots may do alone." },
  { name: "dashboard", path: "dashboard", icon: "chart", about: "How the Space is doing", panel: "dashboard", ask: "Ask what the crew did, or what needs attention." },
  { name: "sessions", path: "sessions", icon: "chat", about: "All conversations", panel: "sessions", ask: "Tell me what you talked about and I will find the session." },
  { name: "bots", path: "bots", icon: "bot", about: "Your bots and what they do", panel: "team", ask: "Ask who does what, or change a bot's job." },
  { name: "discover", path: "discover", icon: "compass", about: "Bots, apps and templates to add", panel: "discover", ask: "Describe what you want and I will find something that fits." },
  { name: "files", path: "files", icon: "folder", about: "Files the crew made or uses", panel: "files", ask: "Ask for a file, or tell me what to make." },
  { name: "knowledge", path: "knowledge", icon: "book", about: "What bots can look things up in", panel: "knowledge", ask: "Ask what the bots know, or give them something to learn." },
  { name: "workflows", path: "workflows", icon: "flow", about: "Work that runs in steps", panel: "workflows", ask: "Describe the steps and I will draft the workflow." },
  { name: "apps", path: "connectors", icon: "plug", about: "Accounts bots can use", panel: "apps", ask: "Ask which bot can use what." },
  { name: "analytics", path: "analytics", icon: "chart", about: "Results over time", panel: "analytics", ask: "Ask what changed this week and why." },
  { name: "api-keys", path: "api-keys", icon: "plug", about: "Keys for your own programs", panel: "apikeys", ask: "Ask how to use a key." },
  { name: "usage", path: "usage", icon: "gauge", about: "Credits spent, by bot and model", panel: "usage", ask: "Ask where the credits went." },
  { name: "activity", path: "notifications", icon: "bell", about: "What happened, newest first", panel: "activity", ask: "Ask what happened while you were away." },
  { name: "settings", path: "settings", icon: "gear", about: "Your account, look, alerts and keys", panel: "settings", ask: "Tell me what you want to change." },
  { name: "projects", path: "shared-projects", icon: "folder", about: "Shared work with people and bots", panel: "projects", ask: "Tell me what the project is for and who should be in it." },
  { name: "plan", path: "plan", icon: "card", about: "Your plan, credits and bills", panel: "plan", ask: "Ask whether your plan still fits." },
  { name: "hire", path: "agents/new", icon: "hire", about: "Describe a job and get a bot", panel: "hire", ask: "Describe the job in your own words. I will set the bot up." },
  { name: "whatsapp", path: "whatsapp", icon: "phone", about: "Talk to your bots on WhatsApp", panel: "whatsapp", ask: "Ask about a WhatsApp conversation." },
  { name: "telegram", path: "telegram", icon: "send", about: "Talk to your bots on Telegram", panel: "telegram", ask: "Ask about a Telegram conversation." },
  { name: "schedules", path: "schedules", icon: "clock", about: "Work that runs by itself", panel: "sched", ask: "Tell me what should run, and when." },
  { name: "channels", path: "channels", icon: "channels", about: "Where people reach your bots", panel: "channels", ask: "Tell me where people should be able to reach you." },
  { name: "inbox", path: "inbox", icon: "inbox", about: "Messages from clients", panel: "inbox", ask: "Ask who is still waiting for an answer." },
  { name: "computers", path: "computers", icon: "laptop", about: "Computers and folders bots can use", panel: "computers", ask: "Ask what a bot can do on a computer." },
  { name: "memory", path: "memory", icon: "memory", about: "What bots remember", panel: "memory", ask: "Tell me something to remember, or to forget." },
  { name: "members", path: "members", icon: "people", about: "People in this Space", panel: "members", ask: "Tell me who to invite and what they may do." },
  { name: "spaces", path: "spaces", icon: "spaces", about: "Switch, create or set up a Space", panel: "spaces", ask: "Tell me what the new Space is for." },
  { name: "help", path: "help", icon: "help", about: "How things work", panel: "help", ask: "Ask me how to do something." },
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
