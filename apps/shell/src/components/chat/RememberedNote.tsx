"use client";

import * as React from "react";
import type { SessionCredentials } from "@/lib/api/core";
import { deleteAssistantMemory, getAssistantMemory, type MemoryFact } from "@/lib/api/spaces";

/** Facts that were not there before the reply. Only ones the person can take back. */
export function newlyRemembered(before: ReadonlySet<string>, after: MemoryFact[]): Array<MemoryFact & { id: string }> {
  return after.filter((fact): fact is MemoryFact & { id: string } => Boolean(fact.id) && fact.deletable !== false && !before.has(fact.id!));
}

const factText = (fact: MemoryFact) => `${fact.key}: ${typeof fact.value === "string" ? fact.value : JSON.stringify(fact.value)}`;

/** D05.M7.3: after a reply, say what the bot kept from it, with Undo. Learning runs behind the reply, so it looks twice. */
export function RememberedNote({ spaceId, session, running }: { spaceId: string; session: SessionCredentials; running: boolean }) {
  const [facts, setFacts] = React.useState<Array<MemoryFact & { id: string }>>([]);
  const before = React.useRef<Promise<Set<string> | null> | null>(null);
  React.useEffect(() => {
    if (running) {
      setFacts([]);
      before.current = getAssistantMemory(spaceId, session).then((all) => new Set(all.flatMap((fact) => fact.id ? [fact.id] : []))).catch(() => null);
      return;
    }
    const known = before.current;
    if (!known) return;
    let cancelled = false;
    const look = async () => {
      const ids = await known;
      const all = ids ? await getAssistantMemory(spaceId, session).catch(() => null) : null;
      if (!cancelled && ids && all) setFacts(newlyRemembered(ids, all));
    };
    const timers = [setTimeout(() => void look(), 5_000), setTimeout(() => void look(), 20_000)];
    return () => { cancelled = true; timers.forEach(clearTimeout); };
  // The session object is rebuilt on each render; the reply starting or ending is what matters.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, spaceId]);

  const undo = async (fact: MemoryFact & { id: string }) => {
    try {
      await deleteAssistantMemory(spaceId, fact.category, fact.id, session);
      before.current = before.current?.then((ids) => ids ? new Set([...ids, fact.id]) : ids) ?? null;
      setFacts((current) => current.filter((item) => item.id !== fact.id));
    } catch { /* the note stays, so the person can try again or use the memory panel */ }
  };
  return <RememberedList facts={facts} onUndo={(fact) => void undo(fact)} />;
}

export function RememberedList({ facts, onUndo }: { facts: Array<MemoryFact & { id: string }>; onUndo: (fact: MemoryFact & { id: string }) => void }) {
  if (!facts.length) return null;
  return <>{facts.map((fact) => (
    <p key={fact.id} className="lpc-compose-note" role="status">
      Remembered: {factText(fact)}{" "}
      <button type="button" className="lpc-link" onClick={() => onUndo(fact)}>Undo</button>
    </p>
  ))}</>;
}
