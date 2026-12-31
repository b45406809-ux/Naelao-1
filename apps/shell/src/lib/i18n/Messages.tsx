"use client";

// D22.W13: the browser bundle has English only. The root layout hands over the active language, and it is registered
// while rendering, so it is there before any child calls t(). A language change reloads the page.

import * as React from "react";
import { registerMessages, type Locale, type MessageKey } from "./catalog";
import { setRenderLocale } from "./translator";

export function Messages({ locale, strings, children }: { locale: Locale; strings: Record<MessageKey, string> | null; children?: React.ReactNode }) {
  if (strings) registerMessages(locale, strings);
  if (typeof document === "undefined") setRenderLocale(locale);
  return <>{children}</>;
}
