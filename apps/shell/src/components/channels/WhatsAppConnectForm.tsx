import * as React from "react";

// D12.8.13: the inline "Connect WhatsApp" form on an extension connection row (Meta system-user token and phone-number
// ID). The Connect and Disconnect actions, and their error handling, stay in ExtensionConnectionControls.
export function whatsAppPhoneNumberIdValid(value: string): boolean {
  return /^\d{5,32}$/.test(value.trim());
}

export function WhatsAppConnectForm({ connectionId, token, phoneId, busy, onTokenChange, onPhoneIdChange, onSubmit }: {
  connectionId: string;
  token: string;
  phoneId: string;
  busy: boolean;
  onTokenChange: (next: string) => void;
  onPhoneIdChange: (next: string) => void;
  onSubmit: () => void;
}) {
  return (
    <form onSubmit={event => { event.preventDefault(); onSubmit(); }} style={{ display: "flex", flexWrap: "wrap", gap: 5, marginTop: 5 }}>
      <input type="password" autoComplete="new-password" aria-label={`Meta system-user token for ${connectionId}`} placeholder="Meta system-user access token" value={token} onChange={change => onTokenChange(change.target.value)} style={{ minWidth: 220, flex: 1, background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 5, padding: 5 }} />
      <input inputMode="numeric" autoComplete="off" aria-label={`WhatsApp phone-number ID for ${connectionId}`} placeholder="WhatsApp phone-number ID" value={phoneId} onChange={change => onPhoneIdChange(change.target.value)} style={{ minWidth: 180, background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 5, padding: 5 }} />
      <button type="submit" className="btn-ghost" disabled={busy || !token.trim() || !whatsAppPhoneNumberIdValid(phoneId)}>{busy ? "Connecting…" : "Connect WhatsApp"}</button>
    </form>
  );
}
