"use client";
import * as React from "react";

export function VirtualDesktopGuiCanvas({ streamUrl, frameUrl }: { streamUrl?: string; frameUrl?: string }) {
  if (streamUrl) return <iframe data-testid="virtual-desktop-gui-canvas" className="desktop-frame" title="Container virtual desktop" src={streamUrl} allow="clipboard-read; clipboard-write" />;
  return <div data-testid="virtual-desktop-gui-canvas" className="desktop-frame desktop-placeholder">{frameUrl ? <img src={frameUrl} alt="Live container desktop frame" /> : <p className="lp-screen-note">No screen to show yet. When your bot uses a browser or computer, you can watch it here.</p>}</div>;
}
