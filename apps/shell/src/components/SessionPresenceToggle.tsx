import React from "react";

/** D07.P15.d.1: owner switch for whether other members see that a private chat is working. Off by default. */
export function SessionPresenceToggle({ botName, checked, saving, onChange }: {
  botName: string; checked: boolean; saving: boolean; onChange: (next: boolean) => void;
}) {
  return <div className="lp-bs-gap">
    <label className="lp-bs-toggle">
      <input type="checkbox" checked={checked} disabled={saving} onChange={(event) => onChange(event.target.checked)} />
      <span className="lp-bs-switch" aria-hidden="true" />
      Show when a private chat is working
    </label>
    <p className="lp-bx-muted">
      {checked ? "On" : "Off"}: {checked
        ? `other members can see that a private chat with ${botName} is active and which files it changed. They never see what was asked or whose chat it is.`
        : `other members see nothing about private chats with ${botName}.`}
    </p>
    {saving && <p role="status" className="lp-bx-muted">Saving…</p>}
  </div>;
}
