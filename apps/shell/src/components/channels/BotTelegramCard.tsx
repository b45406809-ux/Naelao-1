"use client";

import * as React from "react";
import { botTelegram, type BotTelegram, type SessionCredentials } from "@/lib/api";

/** The error codes the connect route returns, in words. */
const REASONS: Record<string, string> = {
  telegram_bot_token_invalid: "That does not look like a BotFather token.",
  telegram_bot_token_rejected: "Telegram did not accept that token.",
  platform_bot_token_not_allowed: "Use a bot of your own, not Naelao's.",
  telegram_already_connected: "This bot already has a Telegram bot.",
  telegram_bot_already_connected: "That Telegram bot is already used by another bot.",
  telegram_webhook_already_configured: "That Telegram bot is already in use by another service. Make a new one with BotFather.",
  air_gap_egress_denied: "This Space blocks outside connections.",
};
const reason = (error: unknown) => {
  const text = error instanceof Error ? error.message : String(error);
  return REASONS[Object.keys(REASONS).find((code) => text.includes(code)) ?? ""] ?? "That did not work. Try again shortly.";
};

export function BotTelegramView({ state, token, busy, error, onTokenChange, onAction }: {
  state: BotTelegram | null; token: string; busy: boolean; error: string | null;
  onTokenChange: (value: string) => void; onAction: (action: "connect" | "link" | "disconnect") => void;
}) {
  return (
    <section className="settings-block" style={{ marginTop: 16, padding: 16 }}>
      <div className="section-label" style={{ marginTop: 0 }}>This bot’s own Telegram</div>
      <p style={{ color: "var(--text3)", fontSize: 13, margin: "0 0 10px" }}>
        Chat with this bot from its own Telegram bot. Only your linked chat can use it.
      </p>
      {!state && !error && <p style={{ fontSize: 13 }}>Loading…</p>}
      {state && !state.connected && (
        <form onSubmit={(event) => { event.preventDefault(); onAction("connect"); }} style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <input type="password" autoComplete="new-password" aria-label="Telegram bot token from BotFather" placeholder="Paste the token from BotFather"
            value={token} onChange={(event) => onTokenChange(event.target.value)}
            style={{ flex: 1, minWidth: 220, background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 5, padding: 6 }} />
          <button type="submit" className="btn-ghost" disabled={busy || !token.trim()}>{busy ? "Connecting…" : "Connect"}</button>
        </form>
      )}
      {state?.connected && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", fontSize: 13 }}>
          <span>@{state.username} · {state.linked_chats ? "your chat is linked" : "no chat linked yet"}</span>
          {state.link_url
            ? <a className="btn-ghost" href={state.link_url} target="_blank" rel="noreferrer">Open in Telegram and press Start</a>
            : <button type="button" className="btn-ghost" disabled={busy} onClick={() => onAction("link")}>Link my chat</button>}
          <button type="button" className="btn-ghost" disabled={busy} onClick={() => onAction("disconnect")}>Disconnect</button>
        </div>
      )}
      {error && <p role="alert" style={{ color: "var(--danger)", fontSize: 13, marginBottom: 0 }}>{error}</p>}
    </section>
  );
}

export function BotTelegramCard({ spaceId, projectId, session }: { spaceId: string; projectId: string; session: SessionCredentials }) {
  const [state, setState] = React.useState<BotTelegram | null>(null);
  const [token, setToken] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [hidden, setHidden] = React.useState(false);
  const { sessionToken, endUserId } = session;

  React.useEffect(() => {
    let current = true;
    botTelegram(spaceId, projectId, "status", { sessionToken, endUserId })
      .then((next) => { if (current) setState(next); })
      // Members who may not manage the bot get no card.
      .catch(() => { if (current) setHidden(true); });
    return () => { current = false; };
  }, [spaceId, projectId, sessionToken, endUserId]);

  async function act(action: "connect" | "link" | "disconnect") {
    setBusy(true); setError(null);
    try {
      const next = await botTelegram(spaceId, projectId, action, session, action === "connect" ? token.trim() : undefined);
      setState((previous) => (action === "link" ? { ...previous!, link_url: next.link_url! } : next));
      setToken("");
    } catch (failure) { setError(reason(failure)); }
    finally { setBusy(false); }
  }

  if (hidden) return null;
  return <BotTelegramView state={state} token={token} busy={busy} error={error} onTokenChange={setToken} onAction={(action) => void act(action)} />;
}
