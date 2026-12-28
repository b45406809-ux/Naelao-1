"use client";

// Rendered under an assistant reply that tried to use a catalogued-but-not-yet-connected app
// (script-engine's tool-surface.ts sets needs_connector/connector_id/connector_name — see
// NaelaoAgentDO's writeAgentAnswerToSession call site). Lets the person connect it right there
// instead of having to go find the Connectors page themselves.

import * as React from "react";
import { getConnectorStatus, type ConnectorInfo } from "@/lib/api";
import type { SessionCredentials } from "@/lib/api";
import { startConnectorConnect, submitManualConnectorKey } from "@/lib/connectorActions";

export function InlineConnectorCard({
  spaceId,
  connectorId,
  connectorName,
  session,
  onContinue,
}: {
  spaceId: string;
  connectorId: string;
  connectorName: string;
  session: SessionCredentials;
  /** Set while this is the newest reply: asks the bot to finish what it could not do without the app. */
  onContinue?: (() => void) | undefined;
}) {
  const [connector, setConnector] = React.useState<ConnectorInfo | null>(null);
  const [connected, setConnected] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [manualKeyOpen, setManualKeyOpen] = React.useState(false);
  const [manualKeyValue, setManualKeyValue] = React.useState("");

  React.useEffect(() => {
    let cancelled = false;
    getConnectorStatus(spaceId, session)
      .then((list) => {
        if (cancelled) return;
        const found = list.find((c) => c.id === connectorId) ?? null;
        setConnector(found);
        setConnected(!!found?.connected && !found.needs_reconnect);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [spaceId, connectorId, session]);

  async function handleConnect() {
    if (!connector) return;
    setBusy(true);
    try {
      const { needsManualKey } = await startConnectorConnect(spaceId, session, connector, window.location.href);
      if (needsManualKey) {
        setManualKeyOpen(true);
        setBusy(false);
      }
    } catch {
      setBusy(false);
    }
  }

  async function handleManualSubmit() {
    if (!manualKeyValue.trim()) return;
    setBusy(true);
    try {
      await submitManualConnectorKey(spaceId, session, connectorId, manualKeyValue.trim());
      setConnected(true);
      setManualKeyOpen(false);
      setManualKeyValue("");
    } catch {
      /* stays actionable */
    } finally {
      setBusy(false);
    }
  }

  if (connected) {
    // Also how a hosted sign-in ends: the page comes back with the app connected and the task still waiting.
    return onContinue ? (
      <div style={{ marginTop: 6, maxWidth: 400, display: "flex", alignItems: "center", gap: 10, fontSize: 12.5, color: "var(--text)" }}>
        <span style={{ flex: 1 }}>{connectorName} is connected.</span>
        <button type="button" className="btn btn-primary btn-sm" onClick={onContinue}>Carry on</button>
      </div>
    ) : null;
  }

  return (
    <div
      style={{
        marginTop: 6, maxWidth: 400, border: "1px solid var(--border)", borderRadius: "var(--radius-sm)",
        background: "var(--surface2)", padding: 12, display: "flex", alignItems: "center", gap: 10,
      }}
    >
      <span aria-hidden style={{ fontSize: 16 }}>🔌</span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text)" }}>{connector?.needs_reconnect ? "Reconnect" : "Connect"} {connectorName}</div>
        <div style={{ fontSize: 11.5, color: "var(--text3)" }}>{connector?.needs_reconnect ? "Its sign-in has expired." : "Needed to do what was just asked."}</div>
      </div>
      {!manualKeyOpen ? (
        <button type="button" className="btn btn-primary btn-sm" onClick={handleConnect} disabled={busy || !connector}>
          {busy ? "…" : connector?.needs_reconnect ? "Reconnect" : "Connect"}
        </button>
      ) : (
        <div style={{ display: "flex", gap: 6 }}>
          <input
            className="form-input"
            type="password"
            placeholder="API key"
            value={manualKeyValue}
            onChange={(e) => setManualKeyValue(e.target.value)}
            style={{ width: 140, fontSize: 12 }}
          />
          <button type="button" className="btn btn-primary btn-sm" onClick={handleManualSubmit} disabled={busy || !manualKeyValue.trim()}>
            {busy ? "…" : "Save"}
          </button>
        </div>
      )}
    </div>
  );
}
