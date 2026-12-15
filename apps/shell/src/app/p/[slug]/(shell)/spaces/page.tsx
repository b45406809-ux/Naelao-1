"use client";

import { SpacesMap } from "@/components/spaces/SpacesMap";

/** Spaces (V1Spaces board): the current Space with its subspaces, your Spaces, and a new Space.
 *  Reached from the ⌘K search dialog and the Space switcher; Discover keeps its own Spaces tab. */
export default function SpacesPage() {
  return <SpacesMap />;
}
