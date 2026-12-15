"use client";

import * as React from "react";
import { type BotColor, botColor, botColorByName } from "./bot-color";

/** Per-bot canvas preferences for the Live plan chat (docs/research/live-plan-ui-plan.md, LP4).
 *  Stored in local storage first (plan ruling): they do not follow a person across devices until a
 *  server preference lands. Desktop canvas and phone tabs read the same record, so a colour picked
 *  on one shows on the other. */
export interface BotCanvasPrefs {
  /** A BOT_COLORS name. Absent means the colour derived from the bot id. */
  color?: BotColor["name"];
  /** Phone: tabs can't be removed or moved while locked. Defaults to locked. */
  tabsLocked?: boolean;
  /** Desktop canvas layout (owned by the canvas; opaque here). */
  layout?: unknown;
  /** Other surfaces may add fields; unknown fields are kept on every write. */
  [field: string]: unknown;
}

export function botCanvasPrefsKey(botId: string): string {
  return `naelao:bot-canvas:${botId}`;
}

export function readBotCanvasPrefs(botId: string): BotCanvasPrefs {
  if (typeof window === "undefined") return {};
  try {
    const parsed = JSON.parse(
      window.localStorage.getItem(botCanvasPrefsKey(botId)) ?? "null"
    ) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const { color, tabsLocked, ...rest } = parsed as Record<string, unknown>;
    const prefs: BotCanvasPrefs = { ...rest };
    if (typeof color === "string" && botColorByName(color))
      prefs.color = color as BotColor["name"];
    if (typeof tabsLocked === "boolean") prefs.tabsLocked = tabsLocked;
    return prefs;
  } catch {
    return {};
  }
}

/** Event fired on window after every write: `CustomEvent<{ botId: string }>`. */
export const BOT_CANVAS_PREFS_EVENT = "naelao:bot-canvas-prefs";

export function writeBotCanvasPrefs(
  botId: string,
  prefs: BotCanvasPrefs
): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      botCanvasPrefsKey(botId),
      JSON.stringify(prefs)
    );
    window.dispatchEvent(
      new CustomEvent(BOT_CANVAS_PREFS_EVENT, { detail: { botId } })
    );
  } catch {
    /* storage full or blocked: the choice lasts for this page only */
  }
}

/** The effective colour for a bot: the chosen one, else the id-derived one. */
export function resolveBotColor(
  botId: string,
  prefs: BotCanvasPrefs
): BotColor {
  return (
    (prefs.color ? botColorByName(prefs.color) : undefined) ?? botColor(botId)
  );
}

export function useBotCanvasPrefs(botId: string): {
  prefs: BotCanvasPrefs;
  color: BotColor;
  update: (patch: Partial<BotCanvasPrefs>) => void;
} {
  const [prefs, setPrefs] = React.useState<BotCanvasPrefs>({});
  React.useEffect(() => {
    setPrefs(readBotCanvasPrefs(botId));
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<{ botId?: string }>).detail;
      if (!detail?.botId || detail.botId === botId)
        setPrefs(readBotCanvasPrefs(botId));
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === botCanvasPrefsKey(botId))
        setPrefs(readBotCanvasPrefs(botId));
    };
    window.addEventListener(BOT_CANVAS_PREFS_EVENT, onChange);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(BOT_CANVAS_PREFS_EVENT, onChange);
      window.removeEventListener("storage", onStorage);
    };
  }, [botId]);
  const update = React.useCallback(
    (patch: Partial<BotCanvasPrefs>) => {
      const next = { ...readBotCanvasPrefs(botId), ...patch };
      setPrefs(next);
      writeBotCanvasPrefs(botId, next);
    },
    [botId]
  );
  return { prefs, color: resolveBotColor(botId, prefs), update };
}
