"use client";

// Every panel a canvas can hold. A panel is loaded only when a canvas shows it.

import * as React from "react";
import { t } from "@/lib/i18n/screens/bots";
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
// The words are getters, so they follow the page's language when a panel is drawn.
const panel = (label: () => string, blurb: () => string, icon: IconName, section: Section | null, homes: readonly Home[], load: () => Promise<PanelModule>): PanelEntry => ({ get label() { return label(); }, get blurb() { return blurb(); }, icon, section, in: homes, load });
const ALL: readonly Home[] = ["space", "bot", "project"];
const BOTS: readonly Home[] = ["space", "bot"];
const SPACE: readonly Home[] = ["space"];

export const PANELS = {
  // Dashboard
  apikeys: panel(() => t("bots.p.apikeys"), () => t("bots.p.apikeys.b"), "plug", null, SPACE, () => import("./ApiKeys")),
  week: panel(() => t("bots.p.week"), () => t("bots.p.week.b"), "chart", "dashboard", SPACE, () => import("./Week")),
  crew: panel(() => t("bots.p.crew"), () => t("bots.p.crew.b"), "people", "dashboard", SPACE, () => import("./Crew")),
  today: panel(() => t("bots.p.today"), () => t("bots.p.today.b"), "calendar", "dashboard", SPACE, () => import("./Today")),
  worked: panel(() => t("bots.p.worked"), () => t("bots.p.worked.b"), "clock", "dashboard", SPACE, () => import("./Worked")),
  finished: panel(() => t("bots.p.finished"), () => t("bots.p.finished.b"), "check", "dashboard", BOTS, () => import("./Finished")),
  // Work
  tickets: panel(() => t("bots.p.tickets"), () => t("bots.p.tickets.b"), "tasks", "work", SPACE, () => import("./Tickets")),
  approvals: panel(() => t("bots.p.approvals"), () => t("bots.p.approvals.b"), "shield", "work", SPACE, () => import("./Approvals")),
  rules: panel(() => t("bots.p.rules"), () => t("bots.p.rules.b"), "sliders", "work", BOTS, () => import("./Rules")),
  sessions: panel(() => t("bots.p.sessions"), () => t("bots.p.sessions.b"), "chat", "work", BOTS, () => import("./Sessions")),
  team: panel(() => t("bots.p.team"), () => t("bots.p.team.b"), "bot", "work", SPACE, () => import("./Team")),
  hire: panel(() => t("bots.p.hire"), () => t("bots.p.hire.b"), "hire", "work", SPACE, () => import("./Hire")),
  projects: panel(() => t("bots.p.projects"), () => t("bots.p.projects.b"), "folder", "work", SPACE, () => import("./Projects")),
  discover: panel(() => t("bots.p.discover"), () => t("bots.p.discover.b"), "compass", "work", SPACE, () => import("./Discover")),
  // Off until partner releases are on for this deployment (spec Part 33).
  clients: panel(() => t("bots.p.clients"), () => t("bots.p.clients.b"), "people", process.env.NEXT_PUBLIC_PARTNER_CLIENTS === "true" ? "work" : null, SPACE, () => import("./Clients")),
  // Everyday
  brief: panel(() => t("bots.p.brief"), () => t("bots.p.brief.b"), "file", "everyday", ["bot", "project"], () => import("./Brief")),
  files: panel(() => t("bots.p.files"), () => t("bots.p.files.b"), "folder", "everyday", ALL, () => import("./Files")),
  tasks: panel(() => t("bots.p.tasks"), () => t("bots.p.tasks.b"), "tasks", "everyday", BOTS, () => import("./Tasks")),
  memory: panel(() => t("bots.p.memory"), () => t("bots.p.memory.b"), "memory", "everyday", BOTS, () => import("./Memory")),
  knowledge: panel(() => t("bots.p.knowledge"), () => t("bots.p.knowledge.b"), "book", "everyday", ALL, () => import("./Knowledge")),
  apps: panel(() => t("bots.p.apps"), () => t("bots.p.apps.b"), "plug", "everyday", ALL, () => import("./Apps")),
  inbox: panel(() => t("bots.p.inbox"), () => t("bots.p.inbox.b"), "inbox", "everyday", BOTS, () => import("./Inbox")),
  activity: panel(() => t("bots.p.activity"), () => t("bots.p.activity.b"), "bell", "everyday", BOTS, () => import("./Activity")),
  people: panel(() => t("bots.p.people"), () => t("bots.p.people.b"), "people", "everyday", ["project"], () => import("./ProjectPeople")),
  replay: panel(() => t("bots.p.replay"), () => t("bots.p.replay.b"), "clock", null, ALL, () => import("./Replay")),
  // Automate
  sched: panel(() => t("bots.p.sched"), () => t("bots.p.sched.b"), "clock", "automate", ALL, () => import("./Schedules")),
  workflows: panel(() => t("bots.p.workflows"), () => t("bots.p.workflows.b"), "flow", "automate", BOTS, () => import("./Workflows")),
  deepsolve: panel(() => t("bots.p.deepsolve"), () => t("bots.p.deepsolve.b"), "helpers", "automate", BOTS, () => import("./DeepSolve")),
  helpers: panel(() => t("bots.p.helpers"), () => t("bots.p.helpers.b"), "helpers", "automate", BOTS, () => import("./Helpers")),
  skills: panel(() => t("bots.p.skills"), () => t("bots.p.skills.b"), "spark", "automate", BOTS, () => import("./Skills")),
  channels: panel(() => t("bots.p.channels"), () => t("bots.p.channels.b"), "channels", "automate", BOTS, () => import("./Channels")),
  // Builders
  terminal: panel(() => t("bots.p.terminal"), () => t("bots.p.terminal.b"), "terminal", "builders", BOTS, () => import("./Terminal")),
  code: panel(() => t("bots.p.code"), () => t("bots.p.code.b"), "code", "builders", BOTS, () => import("./Code")),
  computer: panel(() => t("bots.p.computer"), () => t("bots.p.computer.b"), "screen", "builders", BOTS, () => import("./ComputerView")),
  local: panel(() => t("bots.p.local"), () => t("bots.p.local.b"), "laptop", "builders", BOTS, () => import("./LocalFolders")),
  model: panel(() => t("bots.p.model"), () => t("bots.p.model.b"), "sliders", "builders", BOTS, () => import("./Model")),
  web: panel(() => t("bots.p.web"), () => t("bots.p.web.b"), "globe", "builders", BOTS, () => import("./WebPreview")),
  // Main panels that only live in their own session
  dashboard: panel(() => t("bots.p.dashboard"), () => t("bots.p.dashboard.b"), "chart", null, SPACE, () => import("./Dashboard")),
  analytics: panel(() => t("bots.p.analytics"), () => t("bots.p.analytics.b"), "chart", null, SPACE, () => import("./Analytics")),
  usage: panel(() => t("bots.p.usage"), () => t("bots.p.usage.b"), "gauge", null, SPACE, () => import("./Usage")),
  plan: panel(() => t("bots.p.plan"), () => t("bots.p.plan.b"), "card", null, SPACE, () => import("./Plan")),
  settings: panel(() => t("bots.p.settings"), () => t("bots.p.settings.b"), "gear", null, SPACE, () => import("./Settings")),
  botset: panel(() => t("bots.p.botset"), () => t("bots.p.botset.b"), "gear", "work", ["bot"], () => import("./BotSettings")),
  whatsapp: panel(() => "WhatsApp", () => t("bots.p.whatsapp.b"), "phone", null, BOTS, () => import("./WhatsApp")),
  telegram: panel(() => "Telegram", () => t("bots.p.telegram.b"), "send", null, BOTS, () => import("./Telegram")),
  computers: panel(() => t("bots.p.computers"), () => t("bots.p.computers.b"), "laptop", null, SPACE, () => import("./Computers")),
  members: panel(() => t("bots.p.members"), () => t("bots.p.members.b"), "people", null, SPACE, () => import("./Members")),
  spaces: panel(() => t("bots.p.spaces"), () => t("bots.p.spaces.b"), "spaces", null, SPACE, () => import("./Spaces")),
  help: panel(() => t("bots.p.help"), () => t("bots.p.help.b"), "help", null, SPACE, () => import("./Help")),
  board: panel(() => t("bots.p.tasks"), () => t("bots.p.board.b"), "tasks", "work", ["project"], () => import("./ProjectBoard")),
} as const satisfies Record<string, PanelEntry>;

export type PanelId = keyof typeof PANELS;
export const isPanelId = (value: unknown): value is PanelId => typeof value === "string" && value in PANELS;

export const PANEL_SECTIONS: ReadonlyArray<{ id: Section; label: string }> = [
  { id: "dashboard", get label() { return t("bots.p.dashboard"); } }, { id: "work", get label() { return t("bots.sec.work"); } }, { id: "everyday", get label() { return t("bots.sec.everyday"); } },
  { id: "automate", get label() { return t("bots.sec.automate"); } }, { id: "builders", get label() { return t("bots.sec.builders"); } },
];
export const panelsFor = (home: Home): PanelId[] => (Object.keys(PANELS) as PanelId[]).filter((id) => PANELS[id].section !== null && (PANELS[id].in as readonly Home[]).includes(home));

const loaded = new Map<PanelId, React.LazyExoticComponent<React.ComponentType<PanelProps>>>();
export function panelComponent(id: PanelId): React.LazyExoticComponent<React.ComponentType<PanelProps>> {
  let component = loaded.get(id);
  if (!component) { component = React.lazy(PANELS[id].load); loaded.set(id, component); }
  return component;
}
