"use client";

// "Ask before running shell commands (Bash)" — off by default (Bash is trusted unless listed in
// the policy's ask_before_actions). Read-modify-write of the list so other entries are kept.

import * as React from "react";

export const BASH_ACTION = "Bash";

export function AskBeforeBashToggle({
  askBefore,
  canEdit,
  busy,
  onChange,
}: {
  askBefore: string[];
  canEdit: boolean;
  busy: boolean;
  /** Receives the full new ask_before_actions list. */
  onChange: (next: string[]) => void;
}) {
  const on = askBefore.includes(BASH_ACTION);
  return (
    <label style={{ display: "flex", gap: 8, alignItems: "flex-start", cursor: canEdit ? "pointer" : "default" }}>
      <input
        type="checkbox"
        checked={on}
        disabled={!canEdit || busy}
        style={{ marginTop: 3 }}
        onChange={() => onChange(on ? askBefore.filter((a) => a !== BASH_ACTION) : [...askBefore, BASH_ACTION])}
      />
      <span>
        <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text)", display: "block" }}>
          Ask before running shell commands (Bash)
        </span>
        <span style={{ fontSize: 11.5, color: "var(--text3)", display: "block", lineHeight: 1.5 }}>
          Shell commands run in Naelao&apos;s sandbox. Commands that send messages or change outside systems still ask.
        </span>
      </span>
    </label>
  );
}
