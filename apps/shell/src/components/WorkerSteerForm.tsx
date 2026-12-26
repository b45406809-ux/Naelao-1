"use client";

import * as React from "react";

/** One line to a running worker; it reads it at its next step. */
export function WorkerSteerForm({ goal, onSend }: { goal: string; onSend: (message: string) => Promise<void> }) {
  const [message, setMessage] = React.useState("");
  const [status, setStatus] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const text = message.trim();
    if (!text || busy) return;
    setBusy(true); setStatus(null);
    try { await onSend(text); setMessage(""); setStatus("Sent. The worker reads it at its next step."); }
    catch { setStatus("Couldn't send that to the worker."); }
    finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} style={{ display: "flex", gap: 6, marginTop: 6 }}>
      <input className="input" aria-label={`Message to worker: ${goal}`} placeholder="Tell this worker something" maxLength={4000}
        value={message} onChange={(event) => setMessage(event.target.value)} style={{ flex: 1, minWidth: 0, fontSize: 11 }} />
      <button type="submit" className="tp-header-btn" disabled={busy || !message.trim()}>Send</button>
      {status && <span role="status">{status}</span>}
    </form>
  );
}
