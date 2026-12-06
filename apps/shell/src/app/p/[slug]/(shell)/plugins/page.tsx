"use client";

import * as React from "react";
import { LivePage } from "@/components/live/LivePage";

/** Backward-compatible redirect for bookmarks to the retired native business-plugin catalogue. */
export default function PluginsRedirectPage() {
  React.useEffect(() => {
    window.location.replace(window.location.pathname.replace(/\/plugins\/?$/, "/extensions"));
  }, []);
  return <LivePage><p className="lp-empty" role="status">Opening Extensions…</p></LivePage>;
}
