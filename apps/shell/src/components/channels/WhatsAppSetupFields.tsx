import * as React from "react";

// D12.8.13: the WhatsApp-only fields in the channel setup form: the optional direct-send Meta credentials and the
// voice-note media token. State stays in ChannelConnect; this only lays the inputs out.
export function WhatsAppSetupFields({ phoneNumberId, accessToken, mediaAccessToken, onPhoneNumberIdChange, onAccessTokenChange, onMediaAccessTokenChange }: {
  phoneNumberId: string;
  accessToken: string;
  mediaAccessToken: string;
  onPhoneNumberIdChange: (next: string) => void;
  onAccessTokenChange: (next: string) => void;
  onMediaAccessTokenChange: (next: string) => void;
}) {
  return (
    <>
      <div style={{ padding: "10px 0", marginBottom: 8, borderTop: "1px solid var(--border)", borderBottom: "1px solid var(--border)" }}>
        <strong style={{ fontSize: 12 }}>Optional: send directly through Meta</strong>
        <p style={{ fontSize: 11, color: "var(--text3)", margin: "5px 0 8px", lineHeight: 1.5 }}>
          The simple paired setup uses Naelao’s configured Twilio sender when available. To send from your own WhatsApp Business number without Twilio, add the Meta phone-number ID and a token with WhatsApp messaging access. Meta may charge message fees; this is an advanced setup.
        </p>
        <label style={{ fontSize: 11.5, color: "var(--text2)", display: "block", marginBottom: 4 }}>Meta WhatsApp Business phone-number ID</label>
        <input className="search-bar" style={{ width: "100%" }} value={phoneNumberId} placeholder="Numeric phone-number ID" onChange={(e) => onPhoneNumberIdChange(e.target.value)} autoComplete="off" />
        <label style={{ fontSize: 11.5, color: "var(--text2)", display: "block", margin: "8px 0 4px" }}>Meta WhatsApp Cloud API access token</label>
        <input type="password" className="search-bar" style={{ width: "100%" }} value={accessToken} placeholder="System-user or other supported access token" onChange={(e) => onAccessTokenChange(e.target.value)} autoComplete="new-password" />
      </div>
      <label style={{ fontSize: 11.5, color: "var(--text2)", display: "block", marginBottom: 4 }}>
        WhatsApp Cloud API Access Token (for voice notes)
      </label>
      <input
        type="password"
        className="search-bar"
        style={{ width: "100%" }}
        value={mediaAccessToken}
        placeholder="Optional bearer token from Meta"
        onChange={(e) => onMediaAccessTokenChange(e.target.value)}
        autoComplete="off"
      />
      <p style={{ fontSize: 11, color: "var(--text3)", margin: "6px 0 10px", lineHeight: 1.5 }}>
        Needed only to download voice-note media. It is stored encrypted and never sent to the agent.
      </p>
    </>
  );
}
