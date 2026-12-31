"use client";

// Every panel a canvas can hold. A panel is loaded only when a canvas shows it.

import * as React from "react";
import type { Project, SessionCredentials, ThreadSummary } from "@/lib/api";
import type { SharedProject } from "@/lib/api/shared-projects";
import type { IconName } from "../icons";

export interface PanelProps {
  spaceId: string;
  session: SessionCredentials;
  /** Set inside a bot's session (the Space bot included). */
  bot?: Project | undefined;
  /** Set inside a project's session. */
  project?: SharedProject | undefined;
  thread?: ThreadSummary | undefined;
  /** True when the panel sits in the row under the main one: show the short version. */
  small: boolean;
  /** What follows the session in the address, e.g. ["billing"] or an item id. */
  rest: string[];
}
type PanelModule = { default: React.ComponentType<PanelProps> };
type Section = "dashboard" | "work" | "everyday" | "automate" | "builders";
/** Where a panel makes sense: the Space bot, any other bot, or a project. */
type Home = "space" | "bot" | "project";

interface PanelEntry { label: string; blurb: string; icon: IconName; section: Section | null; in: readonly Home[]; load: () => Promise<PanelModule> }
const panel = (label: string, blurb: string, icon: IconName, section: Section | null, homes: readonly Home[], load: () => Promise<PanelModule>): PanelEntry => ({ label, blurb, icon, section, in: homes, load });
const ALL: readonly Home[] = ["space", "bot", "project"];
const BOTS: readonly Home[] = ["space", "bot"];
const SPACE: readonly Home[] = ["space"];

export const PANELS = {
  // Dashboard
  apikeys: panel("API keys", "Let your programs use your bots", "plug", null, SPACE, () => import("./ApiKeys")),
  week: panel("This week", "Runs, hours and credits", "chart", "dashboard", SPACE, () => import("./Week")),
  crew: panel("Crew right now", "Who is working or waiting", "people", "dashboard", SPACE, () => import("./Crew")),
  today: panel("Coming up today", "Runs planned for today", "calendar", "dashboard", SPACE, () => import("./Today")),
  worked: panel("Who worked when", "A timeline of the crew", "clock", "dashboard", SPACE, () => import("./Worked")),
  finished: panel("Finished recently", "Outcomes you can open", "check", "dashboard", BOTS, () => import("./Finished")),
  // Work
  tickets: panel("Tickets", "What needs you, and what is under way", "tasks", "work", SPACE, () => import("./Tickets")),
  approvals: panel("Approvals", "Waiting on you", "shield", "work", SPACE, () => import("./Approvals")),
  rules: panel("Approval rules", "What bots may do alone", "sliders", "work", BOTS, () => import("./Rules")),
  sessions: panel("Sessions", "Recent conversations", "chat", "work", BOTS, () => import("./Sessions")),
  team: panel("Team", "Bots and what they do", "bot", "work", SPACE, () => import("./Team")),
  hire: panel("Hire a bot", "Describe the job", "hire", "work", SPACE, () => import("./Hire")),
  projects: panel("Projects", "Shared work and invites", "folder", "work", SPACE, () => import("./Projects")),
  discover: panel("Discover", "Bots and add-ons to try", "compass", "work", SPACE, () => import("./Discover")),
  // Everyday
  brief: panel("Brief", "The latest thing made here", "file", "everyday", ["bot", "project"], () => import("./Brief")),
  files: panel("Files", "Briefs, quotes and uploads", "folder", "everyday", ALL, () => import("./Files")),
  tasks: panel("Tasks", "What is being done next", "tasks", "everyday", BOTS, () => import("./Tasks")),
  memory: panel("Memory", "What it remembers about you", "memory", "everyday", BOTS, () => import("./Memory")),
  knowledge: panel("Knowledge", "Documents bots can search", "book", "everyday", ALL, () => import("./Knowledge")),
  apps: panel("Apps", "Accounts bots can use", "plug", "everyday", ALL, () => import("./Apps")),
  inbox: panel("Inbox", "Messages from clients", "inbox", "everyday", BOTS, () => import("./Inbox")),
  activity: panel("Activity", "What happened, newest first", "bell", "everyday", BOTS, () => import("./Activity")),
  people: panel("People", "Who is in this project", "people", "everyday", ["project"], () => import("./ProjectPeople")),
  // Automate
  sched: panel("Schedules", "Daily runs and check-ins", "clock", "automate", ALL, () => import("./Schedules")),
  workflows: panel("Workflows", "Work that runs in steps", "flow", "automate", BOTS, () => import("./Workflows")),
  helpers: panel("Helpers", "Small bots it hands work to", "helpers", "automate", BOTS, () => import("./Helpers")),
  skills: panel("Skills", "Things it knows how to do", "spark", "automate", BOTS, () => import("./Skills")),
  channels: panel("Channels", "Email, phone, voice, chat", "channels", "automate", BOTS, () => import("./Channels")),
  // Builders
  terminal: panel("Terminal", "Commands as they run", "terminal", "builders", BOTS, () => import("./Terminal")),
  code: panel("Code", "Changes and pull requests", "code", "builders", BOTS, () => import("./Code")),
  computer: panel("Computer view", "Watch or take over the screen", "screen", "builders", BOTS, () => import("./ComputerView")),
  local: panel("Local folders", "Folders on your computer", "laptop", "builders", BOTS, () => import("./LocalFolders")),
  model: panel("Model & context", "What it thinks with", "sliders", "builders", BOTS, () => import("./Model")),
  web: panel("Web preview", "Pages it made", "globe", "builders", BOTS, () => import("./WebPreview")),
  // Main panels that only live in their own session
  dashboard: panel("Dashboard", "How the Space is doing", "chart", null, SPACE, () => import("./Dashboard")),
  analytics: panel("Analytics", "Results over time", "chart", null, SPACE, () => import("./Analytics")),
  usage: panel("Usage", "Credits by bot and model", "gauge", null, SPACE, () => import("./Usage")),
  plan: panel("Plan", "Your plan and bills", "card", null, SPACE, () => import("./Plan")),
  settings: panel("Settings", "Account, look, alerts and keys", "gear", null, SPACE, () => import("./Settings")),
  botset: panel("Bot settings", "Name, job, limits and access", "gear", "work", ["bot"], () => import("./BotSettings")),
  whatsapp: panel("WhatsApp", "Conversations on WhatsApp", "phone", null, BOTS, () => import("./WhatsApp")),
  telegram: panel("Telegram", "Conversations on Telegram", "send", null, BOTS, () => import("./Telegram")),
  computers: panel("Computers", "Computers bots can use", "laptop", null, SPACE, () => import("./Computers")),
  members: panel("Members", "People in this Space", "people", null, SPACE, () => import("./Members")),
  spaces: panel("Spaces", "Your Spaces", "spaces", null, SPACE, () => import("./Spaces")),
  help: panel("Help", "How things work", "help", null, SPACE, () => import("./Help")),
  board: panel("Tasks", "Shared by everyone here", "tasks", "work", ["project"], () => import("./ProjectBoard")),
} as const satisfies Record<string, PanelEntry>;

export type PanelId = keyof typeof PANELS;
export const isPanelId = (value: unknown): value is PanelId => typeof value === "string" && value in PANELS;

export const PANEL_SECTIONS: ReadonlyArray<{ id: Section; label: string }> = [
  { id: "dashboard", label: "Dashboard" }, { id: "work", label: "Work" }, { id: "everyday", label: "Everyday" }, { id: "automate", label: "Automate" }, { id: "builders", label: "For builders" },
];
export const panelsFor = (home: Home): PanelId[] => (Object.keys(PANELS) as PanelId[]).filter((id) => PANELS[id].section !== null && (PANELS[id].in as readonly Home[]).includes(home));

const loaded = new Map<PanelId, React.LazyExoticComponent<React.ComponentType<PanelProps>>>();
export function panelComponent(id: PanelId): React.LazyExoticComponent<React.ComponentType<PanelProps>> {
  let component = loaded.get(id);
  if (!component) { component = React.lazy(PANELS[id].load); loaded.set(id, component); }
  return component;
}
