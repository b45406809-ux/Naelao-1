"use client";

import * as React from "react";
import { LivePage } from "@/components/live/LivePage";
import "@/app/live-content.css";

/** Backward-compatible redirect for bookmarks to the retired native business-plugin catalogue. */
export default function PluginsRedirectPage() {
  React.useEffect(() => {
    window.location.replace(window.location.pathname.replace(/\/plugins\/?$/, "/extensions"));
  }, []);
  return <LivePage className="lc-page"><p className="lc-empty" role="status">Opening Discover…</p></LivePage>;
}
