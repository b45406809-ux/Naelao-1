"use client";

import * as React from "react";

/** Optional section list a parent can provide to the sections' filter rows. The V1 Discover page
 *  keeps its tab row in the page shell, so sections normally get none and render only their own
 *  filter chips (or nothing). */
const DiscoverNavContext = React.createContext<React.ReactNode>(null);

export function DiscoverNavProvider({ nav, children }: { nav: React.ReactNode; children: React.ReactNode }) {
  return <DiscoverNavContext.Provider value={nav}>{children}</DiscoverNavContext.Provider>;
}

/** Renders the provided section list; a section's own filter chips passed as children join the same row. */
export function DiscoverNav({ children }: { children?: React.ReactNode } = {}) {
  const nav = React.useContext(DiscoverNavContext);
  if (!nav && !children) return null;
  return (
    <div className="ldv-row">
      {nav}
      {nav && children ? <span className="ldv-sep" aria-hidden="true" /> : null}
      {children}
    </div>
  );
}
