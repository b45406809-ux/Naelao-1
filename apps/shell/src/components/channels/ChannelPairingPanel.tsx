import * as React from "react";
import { QrCode } from "@naelao/ui";
import type { ChannelPairing } from "@/lib/api";
import type { CHANNELS } from "./channel-catalog";

/** The open part of a channel card: the one-time link and QR, and the own-provider-app path. */
export function ChannelPairingPanel({ channel, busy, pairing, advanced, onAdvanced, secret, onSecretChange, onConnect, children }: {
  channel: (typeof CHANNELS)[number];
  busy: boolean;
  pairing: ChannelPairing | null;
  advanced: boolean;
  onAdvanced: () => void;
  secret: string;
  onSecretChange: (value: string) => void;
  onConnect: () => void;
  /** Extra fields the channel needs beside its secret. */
  children?: React.ReactNode;
}) {
  return (
    <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--border)" }}>
      {busy && !pairing && (
        <p style={{ fontSize: 12, color: "var(--text3)" }}>Getting your link ready…</p>
      )}

      {pairing && pairing.mode === "scan" && (
        <div style={{ display: "flex", gap: 20, flexWrap: "wrap", alignItems: "flex-start" }}>
          <QrCode value={pairing.pair_url} size={168} label={`Connect ${channel.name}`} />
          <div style={{ flex: 1, minWidth: 200 }}>
            <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, color: "var(--text2)", lineHeight: 1.7 }}>
              {pairing.steps.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ol>
            <a
              href={pairing.pair_url}
              target="_blank"
              rel="noreferrer"
              style={{ display: "inline-block", marginTop: 10, fontSize: 12, color: "var(--accent)" }}
            >
              Open on this device instead →
            </a>
            <p style={{ fontSize: 11, color: "var(--text3)", marginTop: 8 }}>
              This code works once, and expires in{" "}
              {Math.round(pairing.expires_in_seconds / 60)} minutes.
            </p>
          </div>
        </div>
      )}

      {pairing && pairing.mode === "redirect" && (
        <p style={{ fontSize: 12, color: "var(--text2)" }}>
          Taking you to {channel.name} to choose where the assistant should live…
        </p>
      )}

      {/* Keep custom provider app setup available for workspaces where the Naelao app
          cannot be installed. */}
      <div style={{ marginTop: 14 }}>
        {!advanced ? (
          <button
            type="button"
            className="btn-ghost"
            style={{ fontSize: 11.5, padding: 0 }}
            onClick={onAdvanced}
          >
            Set up your own {channel.name} app instead
          </button>
        ) : (
          <div style={{ paddingTop: 10, borderTop: "1px solid var(--border)" }}>
            <label style={{ fontSize: 11.5, color: "var(--text2)", display: "block", marginBottom: 4 }}>
              {channel.secretLabel}
            </label>
            <input
              type="password"
              className="search-bar"
              style={{ width: "100%" }}
              value={secret}
              placeholder={`Paste your ${channel.secretLabel.toLowerCase()}`}
              onChange={(e) => onSecretChange(e.target.value)}
              autoComplete="off"
            />
            <p style={{ fontSize: 11, color: "var(--text3)", margin: "6px 0 10px", lineHeight: 1.5 }}>
              Find it in {channel.where}. It is encrypted and stored in the credential vault — the assistant
              never sees it.
            </p>
            {children}
            <button
              type="button"
              className="btn-primary"
              disabled={busy || secret.trim().length === 0}
              onClick={onConnect}
            >
              {busy ? "Connecting…" : "Connect"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
