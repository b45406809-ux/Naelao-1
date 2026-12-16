import * as React from "react";
import type { ExtensionProviderConnection } from "@/lib/api";

// D12.8.13: the Telegram connection controls of a channel extension, moved out of ChannelConnect.tsx. The markup and
// its guards are unchanged; the parent owns the token, the request handlers and the connection status.
export function TelegramConnectControls({ canManage, provider, connectionId, status, busy, loading, token, onTokenChange, onConnect, onDisconnect }: {
  canManage: boolean; provider: string; connectionId: string; status: ExtensionProviderConnection | null; busy: boolean; loading: boolean;
  token: string; onTokenChange: (value: string) => void; onConnect: () => void; onDisconnect: () => void;
}) {
  return (
    <>
    {canManage && provider === "telegram" && <>
      {status?.status === "active" ? <button type="button" className="btn-ghost" style={{ marginLeft: 8, fontSize: 11 }} disabled={busy || loading} onClick={() => void onDisconnect()}>{busy ? "Disconnecting…" : "Disconnect Telegram bot"}</button>
        : <form onSubmit={event => { event.preventDefault(); void onConnect(); }} style={{ display: "flex", gap: 5, marginTop: 5 }}>
          <input type="password" autoComplete="new-password" aria-label={`Telegram bot token for ${connectionId}`} placeholder="Paste the token from BotFather" value={token} onChange={change => onTokenChange(change.target.value)} style={{ minWidth: 220, flex: 1, background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 5, padding: 5 }} />
          <button type="submit" className="btn-ghost" disabled={busy || !token.trim()}>{busy ? "Connecting…" : "Connect Telegram bot"}</button>
        </form>}
      {status?.status !== "active" && <div style={{ marginTop: 3, fontSize: 10.5, color: "var(--text3)" }}>Create a bot with BotFather. The token is sent directly to Naelao’s credential vault and is not shown again.</div>}
    </>}
    </>
  );
}
