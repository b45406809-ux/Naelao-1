"use client";

// The chat's Live plan input bar (LPChat / MChat pill): attach, auto-growing message field,
// optional trailing control (voice call) and the round dark send / stop button. Enter sends,
// Shift+Enter adds a line. Styles: app/live-chat.css (`lpc-pill`).

import * as React from "react";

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
}) {
  const ownRef = React.useRef<HTMLTextAreaElement>(null);
  const ref = inputRef ?? ownRef;
  React.useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.style.height = "0px";
    element.style.height = `${Math.min(element.scrollHeight, 6 * 21 + 4)}px`;
  }, [value, ref]);
  const showStop = Boolean(busy && !value.trim() && onStop);
  return (
    <div className="lpc-pill">
      {onAttach && (
        <button type="button" className="lpc-pill-icon" aria-label="Attach files" title="Attach files" onClick={onAttach}>
          <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M15 8.5l-6 6a3.5 3.5 0 0 1-5-5l6.5-6.5a2.3 2.3 0 0 1 3.3 3.3L7.4 12.7a1.2 1.2 0 0 1-1.7-1.7L11.5 5.2" />
          </svg>
        </button>
      )}
      <label className="lpc-sr" htmlFor="lpc-message">{placeholder}</label>
      <textarea
        id="lpc-message"
        ref={ref}
        value={value}
        rows={1}
        placeholder={busy ? "Type your next message. It sends when this finishes." : placeholder}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            onSubmit();
          }
        }}
      />
      {trailing && <span className="lpc-pill-trailing">{trailing}</span>}
      {showStop ? (
        <button type="button" className="lpc-send" aria-label="Stop" title="Stop. It finishes the current step and reports what it did." disabled={stopping} onClick={onStop}>
          <span className="lpc-stop" aria-hidden="true" />
        </button>
      ) : (
        <button type="button" className="lpc-send" aria-label="Send" disabled={!(canSend ?? Boolean(value.trim()))} onClick={onSubmit}>
          <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M9 14.5V3.5M4.5 8L9 3.5 13.5 8" />
          </svg>
        </button>
      )}
    </div>
  );
}
