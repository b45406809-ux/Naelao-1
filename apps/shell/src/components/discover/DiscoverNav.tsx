"use client";

import * as React from "react";

/** The Discover section list (Discover, Spaces, Space templates, …). The Discover page provides it;
 *  each section places it where its own filter row sits, so it isn't a second header on top. */
const DiscoverNavContext = React.createContext<React.ReactNode>(null);

export function DiscoverNavProvider({ nav, children }: { nav: React.ReactNode; children: React.ReactNode }) {
  return <DiscoverNavContext.Provider value={nav}>{children}</DiscoverNavContext.Provider>;
}

export function DiscoverNav() {
  return <>{React.useContext(DiscoverNavContext)}</>;
}
