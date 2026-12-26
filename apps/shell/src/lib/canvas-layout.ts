/** Live plan UI chat canvas (plan slices LP4 one-bot chat, LP5 group chat).
 *
 *  A chat opens as a bot-coloured canvas of cards. The default layout is locked; unlocking lets
 *  the person drag cards between the two columns, resize the column split and card heights, hide
 *  cards and reset. The + Tabs picker adds up to three side panels as cards under the main card.
 *  Everything here is pure so it can be tested; the canvas persists it in local storage per user
 *  per bot (one-bot chat) or per group thread (group chat) until a server preference exists;
 *  the colour lives beside it in the shared bot canvas prefs record. */


export type CanvasKind = "bot" | "group";

/** The 14 + Tabs picker entries, in the picker's order. */
export const CANVAS_TABS = [
  { key: "files", label: "Files", blurb: "Briefs, quotes and uploads", group: "everyday" },
  { key: "tasks", label: "Tasks", blurb: "What this bot is doing next", group: "everyday" },
  { key: "memory", label: "Memory", blurb: "What it remembers about you", group: "everyday" },
  { key: "knowledge", label: "Knowledge", blurb: "Documents its bots can search", group: "everyday" },
  { key: "apps", label: "Apps", blurb: "Accounts its bots can use", group: "everyday" },
  { key: "inbox", label: "Inbox", blurb: "Alerts, emails and mentions", group: "everyday" },
  { key: "sched", label: "Schedules", blurb: "Daily runs and check-ins", group: "automate" },
  { key: "helpers", label: "Helpers", blurb: "Small bots it hands work to", group: "automate" },
  { key: "skills", label: "Skills", blurb: "Things it knows how to do", group: "automate" },
  { key: "channels", label: "Channels", blurb: "Email, phone, voice, chat", group: "automate" },
  { key: "terminal", label: "Terminal", blurb: "", group: "builders" },
  { key: "code", label: "Code", blurb: "", group: "builders" },
  { key: "computer", label: "Computer view", blurb: "", group: "builders" },
  { key: "local", label: "Local folders", blurb: "", group: "builders" },
  { key: "model", label: "Model & context", blurb: "", group: "builders" },
  { key: "web", label: "Web preview", blurb: "", group: "builders" },
] as const;

export type CanvasTabKey = (typeof CANVAS_TABS)[number]["key"];
export type CanvasTabGroup = (typeof CANVAS_TABS)[number]["group"];

export const CANVAS_TAB_GROUPS: Array<{ id: CanvasTabGroup; label: string }> = [
  { id: "everyday", label: "Everyday" },
  { id: "automate", label: "Automate" },
  { id: "builders", label: "For builders" },
];

export const MAX_CANVAS_TABS = 3;

/** Fixed cards. "main" is the one-bot deliverable (Brief); "board" and "members" are group only.
 *  "tabs" is the row that holds the picked tabs. */
export type CanvasSlot = "main" | "chat" | "board" | "members" | "tabs";

export interface CanvasLayout {
  version: 1;
  locked: boolean;
  /** Picked tabs, oldest first, at most MAX_CANVAS_TABS. */
  added: CanvasTabKey[];
  /** Cards per column, top to bottom. */
  columns: [CanvasSlot[], CanvasSlot[]];
  /** Left column share of the canvas width, 0.3..0.8. */
  split: number;
  /** Relative heights inside a column (flex grow). */
  grow: Partial<Record<CanvasSlot, number>>;
  hidden: CanvasSlot[];
}

export function slotsFor(kind: CanvasKind): CanvasSlot[] {
  return kind === "group" ? ["chat", "board", "members", "tabs"] : ["main", "chat", "tabs"];
}

export function defaultLayout(kind: CanvasKind): CanvasLayout {
  return kind === "group"
    ? { version: 1, locked: true, added: [], columns: [["chat", "tabs"], ["board", "members"]], split: 0.7, grow: { chat: 1, tabs: 0.5, board: 1.45, members: 1 }, hidden: [] }
    : { version: 1, locked: true, added: [], columns: [["main", "tabs"], ["chat"]], split: 0.63, grow: { main: 1, tabs: 0.5, chat: 1 }, hidden: [] };
}

const TAB_KEYS = new Set<string>(CANVAS_TABS.map((tab) => tab.key));
export const clampSplit = (value: number) => Math.min(0.8, Math.max(0.3, value));
const clampGrow = (value: number) => Math.min(6, Math.max(0.2, value));

/** Accepts anything (stored JSON from an older build, a hand edit) and returns a valid layout. */
export function sanitizeLayout(kind: CanvasKind, raw: unknown): CanvasLayout {
  const base = defaultLayout(kind);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;
  const value = raw as Record<string, unknown>;
  if (value.version !== 1) return base;
  const allowed = new Set(slotsFor(kind));
  const added = Array.isArray(value.added)
    ? [...new Set(value.added.filter((key): key is CanvasTabKey => typeof key === "string" && TAB_KEYS.has(key)))].slice(-MAX_CANVAS_TABS)
    : [];
  let columns = base.columns;
  if (Array.isArray(value.columns) && value.columns.length === 2 && value.columns.every(Array.isArray)) {
    const seen = new Set<CanvasSlot>();
    const pick = (list: unknown[]) => list.filter((slot): slot is CanvasSlot => {
      if (typeof slot !== "string" || !allowed.has(slot as CanvasSlot) || seen.has(slot as CanvasSlot)) return false;
      seen.add(slot as CanvasSlot);
      return true;
    });
    const left = pick(value.columns[0] as unknown[]);
    const right = pick(value.columns[1] as unknown[]);
    // A slot missing from the stored columns (new card in a later build) goes back to its default column.
    for (const slot of slotsFor(kind)) if (!seen.has(slot)) (base.columns[0].includes(slot) ? left : right).push(slot);
    columns = [left, right];
  }
  const grow: CanvasLayout["grow"] = { ...base.grow };
  if (value.grow && typeof value.grow === "object") {
    for (const [slot, amount] of Object.entries(value.grow as Record<string, unknown>)) {
      if (allowed.has(slot as CanvasSlot) && typeof amount === "number" && Number.isFinite(amount)) grow[slot as CanvasSlot] = clampGrow(amount);
    }
  }
  // The conversation itself can never be hidden for good: a stored "chat" is dropped.
  const hidden = Array.isArray(value.hidden)
    ? [...new Set(value.hidden.filter((slot): slot is CanvasSlot => typeof slot === "string" && allowed.has(slot as CanvasSlot) && slot !== "chat"))]
    : [];
  return {
    version: 1,
    locked: value.locked !== false,
    added,
    columns,
    split: typeof value.split === "number" && Number.isFinite(value.split) ? clampSplit(value.split) : base.split,
    grow,
    hidden,
  };
}

/** Adds a tab (dropping the oldest past three) or removes it if it is already on the canvas. */
export function toggleTab(layout: CanvasLayout, key: CanvasTabKey): CanvasLayout {
  const has = layout.added.includes(key);
  const added = has ? layout.added.filter((item) => item !== key) : [...layout.added, key].slice(-MAX_CANVAS_TABS);
  // Adding a tab brings its row back if it was hidden.
  const hidden = has ? layout.hidden : layout.hidden.filter((slot) => slot !== "tabs");
  return { ...layout, added, hidden };
}

export function moveTab(layout: CanvasLayout, key: CanvasTabKey, beforeKey: CanvasTabKey | null): CanvasLayout {
  if (key === beforeKey || !layout.added.includes(key)) return layout;
  const rest = layout.added.filter((item) => item !== key);
  const at = beforeKey ? rest.indexOf(beforeKey) : -1;
  rest.splice(at < 0 ? rest.length : at, 0, key);
  return { ...layout, added: rest };
}

/** Moves a card into column `column`, before `before` (or to the end). */
export function moveSlot(layout: CanvasLayout, slot: CanvasSlot, column: 0 | 1, before: CanvasSlot | null): CanvasLayout {
  if (slot === before) return layout;
  const columns = layout.columns.map((list) => list.filter((item) => item !== slot)) as [CanvasSlot[], CanvasSlot[]];
  const target = columns[column];
  const at = before ? target.indexOf(before) : -1;
  target.splice(at < 0 ? target.length : at, 0, slot);
  // Never leave a column empty: an empty column would collapse the canvas to one side.
  if (columns[0].length === 0 || columns[1].length === 0) return layout;
  return { ...layout, columns };
}

/** Moves a card one step in reading order (left column top→bottom, then right); used by keyboard and the phone tab order. */
export function shiftSlot(layout: CanvasLayout, slot: CanvasSlot, delta: -1 | 1): CanvasLayout {
  const order = [...layout.columns[0], ...layout.columns[1]];
  const index = order.indexOf(slot);
  const next = index + delta;
  if (index < 0 || next < 0 || next >= order.length) return layout;
  const [moved] = order.splice(index, 1);
  if (moved) order.splice(next, 0, moved);
  const leftCount = layout.columns[0].length;
  return { ...layout, columns: [order.slice(0, leftCount), order.slice(leftCount)] };
}

export function hideSlot(layout: CanvasLayout, slot: CanvasSlot): CanvasLayout {
  if (slot === "chat" || layout.hidden.includes(slot)) return layout;
  // Hiding the tabs row takes its tabs off the canvas too, so the picker's ticks stay truthful.
  return { ...layout, hidden: [...layout.hidden, slot], ...(slot === "tabs" ? { added: [] } : {}) };
}

/** Moves height from `slot` to the card below it (or above, for the last card) by `delta` grow units. */
export function resizeSlot(layout: CanvasLayout, slot: CanvasSlot, neighbour: CanvasSlot, delta: number): CanvasLayout {
  const a = layout.grow[slot] ?? 1;
  const b = layout.grow[neighbour] ?? 1;
  const nextA = clampGrow(a + delta);
  const moved = nextA - a;
  const nextB = clampGrow(b - moved);
  if (nextB - b !== -moved) return layout;
  return { ...layout, grow: { ...layout.grow, [slot]: nextA, [neighbour]: nextB } };
}

/** Reset returns the default locked layout (the canvas colour is kept separately). */
export function resetLayout(kind: CanvasKind): CanvasLayout {
  return defaultLayout(kind);
}

/** Visible cards in reading order; the tabs row only shows when it holds a tab. */
export function visibleSlots(layout: CanvasLayout): [CanvasSlot[], CanvasSlot[]] {
  const show = (slot: CanvasSlot) => !layout.hidden.includes(slot) && (slot !== "tabs" || layout.added.length > 0);
  const left = layout.columns[0].filter(show);
  const right = layout.columns[1].filter(show);
  return [left, right];
}

