import * as React from "react";
import type { CHANNELS } from "./channel-catalog";

/** A channel card's name, state line and its on/off and connect buttons. */
export function ChannelCardHeader({ channel, status, connected, on, open, busy, canManage, onToggle, onOpen }: {
  channel: (typeof CHANNELS)[number];
  status: string;
  connected: boolean;
  on: boolean;
  open: boolean;
  busy: boolean;
  canManage: boolean;
  onToggle: () => void;
  onOpen: () => void;
}) {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
      <div>
        <div style={{ fontSize: 13, color: "var(--text)" }}>{channel.name}</div>
        <div style={{ fontSize: 11.5, color: "var(--text3)", marginTop: 2 }}>{status}</div>
      </div>
      {canManage ? (
        <div style={{ display: "flex", gap: 8 }}>
          {connected && (
            <button type="button" className="btn-ghost" disabled={busy} onClick={onToggle}>{on ? "Turn off" : "Turn on"}</button>
          )}
          {channel.pairable ? (
            <button type="button" className="btn-ghost" disabled={busy} onClick={onOpen}>{open ? "Close" : connected ? "Add another" : "Connect"}</button>
          ) : channel.id === "website" ? null : (
            <span style={{ fontSize: 12, color: "var(--text3)" }}>Automatic</span>
          )}
        </div>
      ) : (
        <span style={{ fontSize: 12, color: "var(--text3)" }}>{on ? "On" : connected ? "Off" : "—"}</span>
      )}
    </div>
  );
}
