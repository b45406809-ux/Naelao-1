"use client";

import * as React from "react";

const key = (sessionId: string) => `naelao_temp_chat:${sessionId}`;

export function rememberTemporaryChat(sessionId: string): void {
  window.localStorage.setItem(key(sessionId), "1");
}

/** The choice for the open chat. Each chat keeps its own; moving to another starts from that chat's. */
export function useTemporaryChat(sessionId: string | null | undefined) {
  const [temporary, setTemporary] = React.useState(false);
  const previousRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    const previous = previousRef.current;
    previousRef.current = sessionId ?? null;
    if (sessionId && window.localStorage.getItem(key(sessionId))) setTemporary(true);
    else if (previous && previous !== sessionId) setTemporary(false);
  }, [sessionId]);
  return [temporary, setTemporary] as const;
}

/** Chooses a temporary chat before the first message, then says so for the rest of that chat. */
export function TemporaryChatToggle({ on, started, onChange }: { on: boolean; started: boolean; onChange: (on: boolean) => void }) {
  if (started) return on ? <p className="lpc-compose-note" role="status">Temporary chat · memory off</p> : null;
  return (
    <label className="lpc-compose-note">
      <input type="checkbox" checked={on} onChange={(event) => onChange(event.target.checked)} /> Temporary chat: don&apos;t use or save memory
    </label>
  );
}
