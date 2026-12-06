"use client";

import * as React from "react";

/** The Discover section list (Discover, Spaces, Space templates, …). The Discover page provides it;
 *  each section places it where its own filter row sits, so it isn't a second header on top. */
const DiscoverNavContext = React.createContext<React.ReactNode>(null);

export function DiscoverNavProvider({ nav, children }: { nav: React.ReactNode; children: React.ReactNode }) {
  return <DiscoverNavContext.Provider value={nav}>{children}</DiscoverNavContext.Provider>;
}

/** Renders the section list; a section's own filter chips passed as children join the same row. */
export function DiscoverNav({ children }: { children?: React.ReactNode } = {}) {
  const nav = React.useContext(DiscoverNavContext);
  return (
    <div className="ldv-row">
      {nav}
      {children ? <span className="ldv-sep" aria-hidden="true" /> : null}
      {children}
    </div>
  );
}
