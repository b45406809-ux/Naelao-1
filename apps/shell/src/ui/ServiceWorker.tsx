"use client";

// Registers the service worker when the app starts, so it installs and works offline before anyone turns alerts on.
import * as React from "react";
import { registerServiceWorker } from "@/lib/service-worker";

export function ServiceWorker(): null {
  React.useEffect(() => { void registerServiceWorker(); }, []);
  return null;
}
