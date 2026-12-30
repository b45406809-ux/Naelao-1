"use client";

import * as React from "react";

export type ThemeMode = "light" | "dark" | "system";
const KEY = "naelao_theme";
const EVENT = "naelao:theme";

export function readTheme(): ThemeMode {
  try {
    const stored = window.localStorage.getItem(KEY);
    return stored === "light" || stored === "dark" ? stored : "system";
  } catch { return "system"; }
}

function apply(mode: ThemeMode) {
  const dark = mode === "dark" || (mode === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.setAttribute("data-th", dark ? "dark" : "light");
}

/** System, light or dark. Every open copy of the hook and every tab stays in step. */
export function useThemeMode() {
  const [mode, setMode] = React.useState<ThemeMode>("system");
  React.useEffect(() => {
    const sync = () => { const next = readTheme(); setMode(next); apply(next); };
    sync();
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", sync);
    window.addEventListener("storage", sync);
    window.addEventListener(EVENT, sync);
    return () => { media.removeEventListener("change", sync); window.removeEventListener("storage", sync); window.removeEventListener(EVENT, sync); };
  }, []);
  const set = React.useCallback((next: ThemeMode) => {
    try { window.localStorage.setItem(KEY, next); } catch { /* the choice lasts for this page only */ }
    setMode(next); apply(next); window.dispatchEvent(new Event(EVENT));
  }, []);
  return { mode, set };
}
