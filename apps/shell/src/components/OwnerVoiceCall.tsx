"use client";

import * as React from "react";
import { VoiceClient, type VoiceStatus } from "agents/voice/client";
import { ApiError, getAgentVoiceHost, requestOwnerVoiceTicket, type SessionCredentials } from "@/lib/api";
import { userFacingErrorMessage } from "../lib/user-facing-errors";

/** Owner/admin voice call for the currently open planner session. The short-lived ticket is
 * fetched only after an explicit click and is never persisted in browser storage. */
export function OwnerVoiceCall({
  spaceId,
  sessionId,
  projectId,
  session,
}: {
  spaceId: string;
  sessionId: string;
  projectId?: string;
  session: SessionCredentials;
}) {
  const clientRef = React.useRef<VoiceClient | null>(null);
  const [status, setStatus] = React.useState<VoiceStatus>("idle");
  const [transcript, setTranscript] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => () => {
    clientRef.current?.endCall();
    clientRef.current?.disconnect();
    clientRef.current = null;
  }, []);

  async function start() {
    if (busy || clientRef.current) return;
    setBusy(true);
    setError(null);
    try {
      const ticket = await requestOwnerVoiceTicket(spaceId, sessionId, session, projectId);
      const client = new VoiceClient({
        agent: ticket.agent,
        name: ticket.name,
        host: getAgentVoiceHost(),
        query: { ticket: ticket.ticket },
        maxTranscriptMessages: 24,
      });
      client.addEventListener("statuschange", setStatus);
      client.addEventListener("transcriptchange", (messages) => setTranscript(messages.slice(-8).map((message) => `${message.role}: ${message.text}`).join("\n")));
      client.addEventListener("error", (message) => { if (message) setError(message); });
      clientRef.current = client;
      client.connect();
      await client.startCall();
    } catch (cause) {
      clientRef.current?.endCall();
      clientRef.current?.disconnect();
      clientRef.current = null;
      setStatus("idle");
      setError(cause instanceof ApiError && cause.status === 403
        ? "Owner or admin access is required for planner voice calls."
        : userFacingErrorMessage(cause, undefined, "Could not start the voice call."));
    } finally {
      setBusy(false);
    }
  }

  function stop() {
    clientRef.current?.endCall();
    clientRef.current?.disconnect();
    clientRef.current = null;
    setStatus("idle");
  }

  const inCall = status !== "idle" || Boolean(clientRef.current);
  // Icon button sized/styled like the other composer-dock icons (.dock-btn). Status, errors and
  // the rolling transcript float above the bar so they never reflow it.
  const label = inCall ? "End planner voice call" : "Talk to planner";
  const tooltip = inCall ? `End voice call · ${status}` : busy ? "Connecting…" : "Talk to planner";
  return (
    <span className="owner-voice-call" aria-label="Planner voice call" style={{ position: "relative", display: "inline-flex" }}>
      <button
        type="button"
        className={`dock-btn${inCall ? " open" : ""}`}
        onClick={inCall ? stop : () => void start()}
        disabled={!inCall && busy}
        aria-label={label}
        aria-pressed={inCall}
        title={tooltip}
      >
        <svg viewBox="0 0 20 20" fill="none" strokeWidth={1.5} stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" width={16} height={16} aria-hidden="true">
          {inCall ? <rect x="5" y="5" width="10" height="10" rx="1.5" /> : <path d="M6.5 3h2l1 3.5-1.6 1.1a8 8 0 003.5 3.5l1.1-1.6 3.5 1v2a1.8 1.8 0 01-2 1.8A12.5 12.5 0 014.7 5 1.8 1.8 0 016.5 3z" />}
        </svg>
      </button>
      {(error || transcript) && (
        <span style={{ position: "absolute", right: 0, bottom: "calc(100% + 8px)", width: 280, maxWidth: "80vw", zIndex: 5, textAlign: "left", fontSize: 12, background: "var(--surface)", border: "1px solid var(--border)", borderRadius: "var(--radius)", padding: 8 }}>
          {error && <span role="status">{error}</span>}
          {transcript && <pre aria-live="polite" style={{ margin: 0, whiteSpace: "pre-wrap" }}>{transcript}</pre>}
        </span>
      )}
    </span>
  );
}
