import * as React from "react";
import { UiImage } from "@/components/GenerativeUi";
import type { MentionTarget } from "../live/chat/mention-highlight";
import { splitMentionText } from "../live/chat/mention-highlight";
import type { SidePanelTab } from "../AssistantSidePanels";

export type WorkspaceTab = "stats" | "assistant" | "threads" | "messages" | "model" | "connectors" | "members" | SidePanelTab | `canvas:${string}`;

/** A picture someone sent from a chat app is recorded on its own line: `![picture](inbox/name.jpg)`. */
export function splitSentPictures(text: string): { words: string; pictures: string[] } {
  const pictures: string[] = [];
  const words = text.replace(/^!\[picture\]\((inbox\/[\w-]+\.(?:jpg|png|webp|gif))\)$\n?/gm, (_line, path: string) => { pictures.push(path); return ""; });
  return { words: pictures.length ? words.trim() : text, pictures };
}

export function renderUserMessage(text: string, mentionTargets: MentionTarget[]): React.ReactNode {
  const sent = splitSentPictures(text);
  if (sent.pictures.length) return <>
    {sent.words ? renderUserMessage(sent.words, mentionTargets) : null}
    {sent.pictures.map((path) => <UiImage key={path} props={{ path, alt: "Picture you sent" }} />)}
  </>;
  if (mentionTargets.length === 0) return text;
  return splitMentionText(text, mentionTargets).map((segment, index) => segment.target
    ? <span key={index} className="lpc-mention-text" style={{ "--mention-color": segment.target.color.hex, "--mention-rgb": segment.target.color.rgb } as React.CSSProperties}>{segment.text}</span>
    : segment.text);
}

export function workspaceTabIcon(tab: WorkspaceTab): string {
  if (tab.startsWith("canvas:")) return "◫";
  switch (tab) {
    case "stats": return "∿";
    case "assistant": return "✦";
    case "threads": return "#";
    case "messages": return "≡";
    case "model": return "◈";
    case "connectors": return "⌁";
    case "members": return "♙";
    case "config": return "⚙";
    case "memory": return "◉";
    case "crons": return "◷";
    case "channels": return "⌁";
    case "heartbeats": return "♥";
    case "sub-agents": return "↗";
    case "files": return "□";
    case "artifacts": return "▧";
    case "skills": return "✣";
    case "notifications": return "♢";
    case "local-machine": return "▦";
  }
  return "•";
}

export const BUILTIN_WORKSPACE_TABS = new Set<string>([
  "stats", "assistant", "threads", "messages", "model", "connectors", "members",
  "config", "memory", "crons", "channels", "heartbeats", "sub-agents", "tasks", "files",
  "artifacts", "skills", "notifications", "local-machine",
]);

export function isWorkspaceTab(value: unknown): value is WorkspaceTab {
  return typeof value === "string" && (BUILTIN_WORKSPACE_TABS.has(value) || value.startsWith("canvas:"));
}
