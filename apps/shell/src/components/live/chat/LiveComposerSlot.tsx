"use client";

// The chat's Live plan input bar: the shared LiveComposer (pill variant, LPChat / MChat) with the
// chat's own wording. Enter sends, Shift+Enter adds a line; while a reply runs, a typed message
// queues and the empty field shows the round stop button.

import * as React from "react";
import { LiveComposer } from "../LiveComposer";
import type { MentionTarget } from "./mention-highlight";

export function LiveComposerSlot({
  value,
  onChange,
  onSubmit,
  placeholder,
  inputRef,
  busy,
  stopping,
  onStop,
  onAttach,
  trailing,
  canSend,
  mentionTargets,
  onSelectionChange,
  onBlur,
  onFocus,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  placeholder: string;
  inputRef?: React.RefObject<HTMLTextAreaElement>;
  busy?: boolean;
  stopping?: boolean;
  onStop?: () => void;
  onAttach?: () => void;
  trailing?: React.ReactNode;
  /** Overrides the default "has text" rule (e.g. files alone can be sent). */
  canSend?: boolean;
  mentionTargets?: MentionTarget[];
  onSelectionChange?: (start: number) => void;
  onBlur?: () => void;
  onFocus?: () => void;
}) {
  return (
    <LiveComposer
      variant="pill"
      className="lpc-composer"
      value={value}
      onChange={onChange}
      onSubmit={onSubmit}
      label={placeholder}
      placeholder={busy ? "Type your next message. It sends when this finishes." : placeholder}
      inputRef={inputRef}
      busy={busy}
      stopping={stopping}
      onStop={onStop}
      onAttach={onAttach}
      attachLabel="Attach files"
      trailing={trailing}
      canSend={canSend}
      mentionTargets={mentionTargets}
      onSelectionChange={onSelectionChange}
      onBlur={onBlur}
      onFocus={onFocus}
    />
  );
}
