"use client";

// What a panel may do with the session it sits in, and (separately, because it changes with every word) its chat engine.

import * as React from "react";
import type { ChatEngine } from "../chat/useChatEngine";
import type { PanelId } from "../panels/registry";

export interface SessionTools {
  /** Sends a message in this session's chat, as the person. */
  ask: (text: string) => void;
  /** Puts words in the composer for the person to finish. */
  draft: (text: string) => void;
  /** Adds a panel to this canvas (or shows it, if it is there). */
  openPanel: (id: PanelId) => void;
  /** Phone: switch to the chat. */
  showChat: () => void;
}
const Tools = React.createContext<SessionTools | null>(null);
const Engine = React.createContext<ChatEngine | null>(null);

export function SessionProviders({ tools, engine, children }: { tools: SessionTools; engine: ChatEngine; children: React.ReactNode }) {
  return <Tools.Provider value={tools}><Engine.Provider value={engine}>{children}</Engine.Provider></Tools.Provider>;
}
/** For parts that also render outside a session. */
export function useSessionIfAny(): SessionTools | null {
  return React.useContext(Tools);
}
export function useSession(): SessionTools {
  const value = React.useContext(Tools);
  if (!value) throw new Error("useSession needs a session");
  return value;
}
/** Re-renders with every word of a reply; only panels that show the live run should use it. */
export function useEngine(): ChatEngine {
  const value = React.useContext(Engine);
  if (!value) throw new Error("useEngine needs a session");
  return value;
}
