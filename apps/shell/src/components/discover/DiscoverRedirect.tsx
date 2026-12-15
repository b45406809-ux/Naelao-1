"use client";

import * as React from "react";
import { LivePage } from "@/components/live/LivePage";
import "@/app/live-content.css";

/** Forwards a retired route (/extensions, /spaces, /agents, /plugins) to the matching Discover tab,
 *  keeping any other query parameters (for example `needs_space` or `installationId`). */
export function DiscoverRedirect({ from, tab }: { from: string; tab?: string }) {
  React.useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    if (tab) query.set("tab", tab);
    const base = window.location.pathname.replace(new RegExp(`/${from}/?$`), "/discover");
    const qs = query.toString();
    window.location.replace(`${base}${qs ? `?${qs}` : ""}${window.location.hash}`);
  }, [from, tab]);
  return <LivePage className="lc-page"><p className="lc-empty" role="status">Opening Discover…</p></LivePage>;
}
