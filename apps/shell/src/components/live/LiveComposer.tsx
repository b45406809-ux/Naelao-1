"use client";

// Live plan composer (LPNew/MNew "card" and LPChat "pill" boards). Replaces the old input bar.
// Presentational only: the caller owns the text, sending, uploads and any model/voice controls,
// which it can drop into the `leading`, `trailing`, `chips`, `above` and `attachments` slots.
// The textarea keeps the legacy `msg-input` class and the send button `send-btn`, because browser
// specs and infra/scripts/shell-interact.mjs find the composer by those selectors.

import "@/app/live-composer.css";
import * as React from "react";
import { splitMentionText, type MentionTarget } from "./chat/mention-highlight";

export type LiveComposerVariant = "card" | "pill";

export interface LiveComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  variant?: LiveComposerVariant | undefined;
  placeholder?: string | undefined;
  /** Card variant heading, e.g. "Ask the crew". Rendered visually-hidden for the pill. */
  label?: string | undefined;
  ariaLabel?: string | undefined;
  inputRef?: React.Ref<HTMLTextAreaElement> | undefined;
  inputId?: string | undefined;
  /** When given, the caller handles keys (including Enter). Otherwise Enter sends, Shift+Enter breaks. */
  onKeyDown?: ((event: React.KeyboardEvent<HTMLTextAreaElement>) => void) | undefined;
  busy?: boolean | undefined;
  stopping?: boolean | undefined;
  onStop?: (() => void) | undefined;
  sendDisabled?: boolean | undefined;
  /** Alias kept for the chat slot: false disables sending. */
  canSend?: boolean | undefined;
  /** Let people send (queue) a message while a reply is running. Defaults to true when onStop is given. */
  allowSendWhileBusy?: boolean | undefined;
  disabled?: boolean | undefined;
  autoFocus?: boolean | undefined;
  onAttach?: (() => void) | undefined;
  attachLabel?: string | undefined;
  attachments?: React.ReactNode | undefined;
  leading?: React.ReactNode | undefined;
  trailing?: React.ReactNode | undefined;
  above?: React.ReactNode | undefined;
  /** Card variant: bot chips and toggle chips row under the input. */
  chips?: React.ReactNode | undefined;
  /** Card variant: content under the controls (e.g. a plan preview). */
  footer?: React.ReactNode | undefined;
  className?: string | undefined;
  maxRows?: number | undefined;
  mentionTargets?: MentionTarget[] | undefined;
  onSelectionChange?: ((start: number) => void) | undefined;
  onBlur?: (() => void) | undefined;
  onFocus?: (() => void) | undefined;
}

export type ComposerKeyAction = "submit" | "none";

/** What a keydown does when the caller didn't take over key handling. Pure for testing. */
export function composerKeyAction(event: { key: string; shiftKey?: boolean | undefined; isComposing?: boolean | undefined; nativeEvent?: { isComposing?: boolean | undefined } | undefined }): ComposerKeyAction {
  if (event.key !== "Enter") return "none";
  if (event.shiftKey) return "none";
  if (event.isComposing || event.nativeEvent?.isComposing) return "none";
  return "submit";
}

/** Whether the round button is a stop button (busy with nothing typed) or a send button. */
export function composerButtonMode(props: { busy?: boolean | undefined; value: string; onStop?: (() => void) | undefined }): "stop" | "send" {
  return props.busy && props.onStop && !props.value.trim() ? "stop" : "send";
}

const useIsoLayoutEffect = typeof window === "undefined" ? React.useEffect : React.useLayoutEffect;

function assignRef<T>(ref: React.Ref<T> | undefined, value: T | null) {
  if (!ref) return;
  if (typeof ref === "function") ref(value);
  else (ref as React.MutableRefObject<T | null>).current = value;
}

export function LiveComposer(props: LiveComposerProps) {
  const {
    value,
    onChange,
    onSubmit,
    variant = "pill",
    placeholder,
    label,
    ariaLabel,
    inputRef,
    inputId,
    onKeyDown,
    busy,
    stopping,
    onStop,
    sendDisabled,
    canSend,
    allowSendWhileBusy,
    disabled,
    autoFocus,
    onAttach,
    attachLabel = "Attach a file",
    attachments,
    leading,
    trailing,
    above,
    chips,
    footer,
    className,
    maxRows = 6,
    mentionTargets = [],
    onSelectionChange,
    onBlur,
    onFocus,
  } = props;
  const localRef = React.useRef<HTMLTextAreaElement | null>(null);
  const highlightRef = React.useRef<HTMLDivElement | null>(null);
  const fallbackId = React.useId();
  const id = inputId ?? `lcz-${fallbackId.replace(/[:]/g, "")}`;
  const mode = composerButtonMode({ busy, value, onStop });
  // canSend, when given, replaces the "has text" rule (e.g. files alone can be sent).
  const blocked = Boolean(disabled || sendDisabled || (canSend === undefined ? !value.trim() : !canSend));
  const busyBlocks = Boolean(busy) && !(allowSendWhileBusy ?? Boolean(onStop));

  // Auto-grow up to maxRows lines.
  useIsoLayoutEffect(() => {
    const el = localRef.current;
    if (!el) return;
    el.style.height = "auto";
    const style = window.getComputedStyle(el);
    const line = Number.parseFloat(style.lineHeight) || 22;
    const pad = (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0);
    el.style.height = `${Math.min(el.scrollHeight, line * maxRows + pad)}px`;
    el.style.overflowY = el.scrollHeight > line * maxRows + pad ? "auto" : "hidden";
  }, [value, maxRows]);

  const submit = () => {
    if (mode === "stop") return;
    if (blocked || busyBlocks) return;
    onSubmit();
  };

  const button =
    mode === "stop" ? (
      <button type="button" className="lcz-send lcz-stop send-btn" aria-label={stopping ? "Stopping" : "Stop"} disabled={stopping} onClick={() => onStop?.()}>
        <span aria-hidden="true" className="lcz-stop-square" />
      </button>
    ) : (
      <button type="button" className="lcz-send send-btn" aria-label="Send" disabled={blocked || busyBlocks} onClick={submit}>
        <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true">
          <g fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
            <path d="M9 14.5V3.5M4.5 8L9 3.5 13.5 8" />
          </g>
        </svg>
      </button>
    );

  const attach = onAttach ? (
    <button type="button" className="lcz-icon" aria-label={attachLabel} title={attachLabel} onClick={onAttach} disabled={disabled}>
      <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true">
        <g fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
          <path d="M14.5 8.5l-5.6 5.6a3.4 3.4 0 0 1-4.8-4.8l6-6a2.3 2.3 0 0 1 3.2 3.2l-5.9 5.9a1.1 1.1 0 0 1-1.6-1.6l5.3-5.3" />
        </g>
      </svg>
    </button>
  ) : null;

  const mentionSegments = splitMentionText(value, mentionTargets);
  const showMentionLayer = mentionSegments.some((segment) => segment.target);
  const textarea = (
    <div className="lcz-editable-wrap">
      {showMentionLayer && (
        <div ref={highlightRef} className="lcz-highlight" aria-hidden="true">
          {mentionSegments.map((segment, index) => segment.target
            ? <span key={index} style={{ color: segment.target.color.hex, backgroundColor: `rgba(${segment.target.color.rgb}, .12)` }}>{segment.text}</span>
            : segment.text)}
          {value.endsWith("\n") ? "\n" : ""}
        </div>
      )}
    <textarea
      id={id}
      ref={(el) => {
        localRef.current = el;
        assignRef(inputRef, el);
      }}
      className={showMentionLayer ? "lcz-input msg-input lcz-highlight-input" : "lcz-input msg-input"}
      rows={1}
      value={value}
      placeholder={placeholder}
      disabled={disabled}
      // biome-ignore lint/a11y/noAutofocus: the composer is the page's primary action when asked for.
      autoFocus={autoFocus}
      aria-label={ariaLabel ?? label ?? placeholder ?? "Message"}
      onChange={(event) => { onChange(event.target.value); onSelectionChange?.(event.currentTarget.selectionStart); }}
      onSelect={(event) => onSelectionChange?.(event.currentTarget.selectionStart)}
      onBlur={onBlur}
      onFocus={onFocus}
      onScroll={(event) => { if (highlightRef.current) highlightRef.current.scrollTop = event.currentTarget.scrollTop; }}
      onKeyDown={(event) => {
        if (onKeyDown) {
          onKeyDown(event);
          return;
        }
        if (composerKeyAction(event) === "submit") {
          event.preventDefault();
          submit();
        }
      }}
    />
    </div>
  );

  if (variant === "card") {
    return (
      <div className={["lcz", "lcz-card", className].filter(Boolean).join(" ")} data-busy={busy ? "true" : undefined}>
        {label ? (
          <label htmlFor={id} className="lcz-sr">
            {label}
          </label>
        ) : null}
        {above ? <div className="lcz-above">{above}</div> : null}
        {attachments ? <div className="lcz-attachments">{attachments}</div> : null}
        <div className="lcz-card-input">
          {leading}
          {textarea}
        </div>
        <div className="lcz-controls">
          {attach}
          {chips ? <div className="lcz-chips">{chips}</div> : null}
          <div className="lcz-end">
            {trailing}
            {button}
          </div>
        </div>
        {footer}
      </div>
    );
  }

  return (
    <div className={["lcz", "lcz-pill-wrap", className].filter(Boolean).join(" ")} data-busy={busy ? "true" : undefined}>
      {above ? <div className="lcz-above">{above}</div> : null}
      {attachments ? <div className="lcz-attachments">{attachments}</div> : null}
      <div className="lcz-pill">
        {label ? (
          <label htmlFor={id} className="lcz-sr">
            {label}
          </label>
        ) : null}
        {attach}
        {leading}
        {textarea}
        {trailing}
        {button}
      </div>
    </div>
  );
}

/** A chip for the card composer's chips row: bot, toggle or action. */
export function LiveComposerChip({
  children,
  color,
  pressed,
  onClick,
  title,
  ariaLabel,
}: {
  children: React.ReactNode;
  /** "r,g,b" bot colour; tints the chip like the board's selected bot chip. */
  color?: string | undefined;
  pressed?: boolean | undefined;
  onClick?: (() => void) | undefined;
  title?: string | undefined;
  ariaLabel?: string | undefined;
}) {
  const style = color ? ({ "--lcz-chip-rgb": color } as React.CSSProperties) : undefined;
  const cls = ["lcz-chip", color ? "lcz-chip-bot" : "", pressed ? "is-on" : ""].filter(Boolean).join(" ");
  if (!onClick) {
    return (
      <span className={cls} style={style} title={title}>
        {children}
      </span>
    );
  }
  return (
    <button type="button" className={cls} style={style} title={title} aria-label={ariaLabel} aria-pressed={pressed} onClick={onClick}>
      {children}
    </button>
  );
}
