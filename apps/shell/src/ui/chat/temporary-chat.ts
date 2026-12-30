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

