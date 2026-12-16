import * as React from "react";
import type { ExtensionProviderConnection } from "@/lib/api";

// D12.8.13: the Slack controls of a channel extension, moved out of ChannelConnect.tsx. The parent renders the
// Telegram and WhatsApp blocks between the connect button and the routing controls, so they are two components.
// The markup and guards are unchanged.
export function SlackConnectButton({ canManage, provider, status, busy, loading, onConnect, onDisconnect }: {
  canManage: boolean; provider: string; status: ExtensionProviderConnection | null; busy: boolean; loading: boolean;
  onConnect: () => void; onDisconnect: () => void;
}) {
  return (
    <>
    {canManage && provider === "slack" && <button type="button" className="btn-ghost" style={{ marginLeft: 8, fontSize: 11 }} disabled={busy || loading} onClick={() => void (status?.status === "active" ? onDisconnect() : onConnect())}>
      {busy ? "Working…" : status?.status === "active" ? "Disconnect" : "Connect Slack workspace"}
    </button>}
    </>
  );
}

export function SlackRoutingControls({ canManage, provider, connectionId, status, busy, availableRoutes, routingKeys, onRoutingKeysChange, onLoadRoutes, onSaveRoutes }: {
  canManage: boolean; provider: string; connectionId: string; status: ExtensionProviderConnection | null; busy: boolean;
  availableRoutes: Array<{ id: string; name: string; private: boolean }>; routingKeys: string[];
  onRoutingKeysChange: (keys: string[]) => void; onLoadRoutes: () => void; onSaveRoutes: () => void;
}) {
  return (
    <>
    {canManage && provider === "slack" && status?.status === "active" && <div style={{ marginTop: 6 }}>
      <div style={{ fontSize: 11, color: "var(--text3)" }}>Choose where this extension responds. Each Slack conversation can route to only one extension in this Space.</div>
      <button type="button" className="btn-ghost" style={{ marginTop: 4, fontSize: 10.5 }} disabled={busy} onClick={() => void onLoadRoutes()}>{busy ? "Loading…" : availableRoutes.length ? "Refresh Slack conversations" : "Load Slack conversations"}</button>
      {availableRoutes.length > 0 && <><select multiple aria-label={`Slack conversation routing for ${connectionId}`} value={routingKeys} onChange={change => onRoutingKeysChange(Array.from(change.target.selectedOptions, option => option.value))} style={{ display: "block", width: "100%", maxWidth: 360, minHeight: 84, marginTop: 5, background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 5, padding: 5 }}>
        {availableRoutes.map(item => <option key={item.id} value={item.id}>{item.name}{item.private ? " · private" : ""}</option>)}
      </select><button type="button" className="btn-ghost" style={{ marginTop: 5, fontSize: 10.5 }} disabled={busy || !routingKeys.length} onClick={() => void onSaveRoutes()}>{busy ? "Saving…" : `Route ${routingKeys.length} conversation${routingKeys.length === 1 ? "" : "s"}`}</button></>}
      {availableRoutes.length === 0 && !busy && <span style={{ display: "block", marginTop: 3 }}>Select a conversation the bot has joined before routing messages to this extension.</span>}
    </div>}
    </>
  );
}
