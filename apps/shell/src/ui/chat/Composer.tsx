"use client";

import * as React from "react";
import type { SessionCredentials } from "@/lib/api";
import { LetterAvatar } from "../avatar";
import { Icon } from "../icons";
import { IconButton, Menu, type MenuItem } from "../kit";
import { findMentions, type MentionTarget } from "./mentions";
import { useDictation } from "./voice";
import type { ChatEngine } from "./useChatEngine";

export function Composer({ engine, spaceId, session, projectId, placeholder, mentions, menu = [] }: { engine: ChatEngine; spaceId: string; session: SessionCredentials; projectId?: string | undefined; placeholder: string; mentions: MentionTarget[]; menu?: Array<MenuItem | false> }) {
  const { input, setInput, isLoading, stopping, pendingUploads, inspectedElement, selfHealStatus } = engine;
  const field = React.useRef<HTMLTextAreaElement>(null);
  const files = React.useRef<HTMLInputElement>(null);
  const [caret, setCaret] = React.useState(0);
  const [focused, setFocused] = React.useState(false);
  const inputRef = React.useRef(input);
  inputRef.current = input;
  const dictation = useDictation({ spaceId, session, projectId, sessionId: engine.chatSessionId, onNotice: engine.setUploadNotice, onText: (text) => { setInput(`${inputRef.current.trim()}${inputRef.current.trim() ? " " : ""}${text}`); field.current?.focus(); } });

  React.useLayoutEffect(() => { const box = field.current; if (!box) return; box.style.height = "auto"; if (box.scrollHeight) box.style.height = `${Math.min(180, box.scrollHeight)}px`; }, [input]);

  // "@Ma" just before the caret offers the bots whose name starts that way.
  const typed = /(?:^|\s)@([^@\n]{0,40})$/.exec(input.slice(0, caret))?.[1];
  const open = focused && typed !== undefined && !findMentions(`@${typed.trimEnd()}`, mentions).some((hit) => hit.end >= typed.trimEnd().length + 1 && typed.endsWith(" "));
  const offers = open ? mentions.filter((item) => item.name.toLowerCase().startsWith(typed!.toLowerCase())).slice(0, 6) : [];
  const [pick, setPick] = React.useState(0);
  React.useEffect(() => setPick(0), [typed]);
  const insert = (name: string) => {
    const start = caret - (typed?.length ?? 0) - 1;
    const next = `${input.slice(0, start)}@${name} ${input.slice(caret)}`;
    const at = start + name.length + 2;
    setInput(next); setCaret(at);
    requestAnimationFrame(() => { field.current?.focus(); field.current?.setSelectionRange(at, at); });
  };
  const busy = isLoading || selfHealStatus?.mode === "waiting";
  const canSend = Boolean(input.trim()) || pendingUploads.length > 0 || Boolean(inspectedElement);
  const chips = pendingUploads.length > 0 || engine.uploading || inspectedElement;
  return (
    <>
      {offers.length > 0 && <div className="n-menu" role="listbox" aria-label="Mention a bot" style={{ bottom: "calc(100% + 6px)", left: 0 }}>
        {offers.map((item, index) => <button key={item.name} type="button" role="option" aria-selected={index === pick} style={index === pick ? { background: "var(--soft)" } : undefined} onPointerDown={(event) => event.preventDefault()} onClick={() => insert(item.name)}><LetterAvatar name={item.name} color={item.color.hex} size={22} />{item.name}</button>)}
      </div>}
      {chips && <div className="n-line">
        {pendingUploads.map((upload) => <span key={upload.key} className="n-chip"><Icon name="file" size={14} />{upload.name}<IconButton small icon="close" iconSize={12} label={`Remove ${upload.name}`} onClick={() => engine.setPendingUploads((now) => now.filter((item) => item.key !== upload.key))} /></span>)}
        {engine.uploading && <span className="n-chip">Uploading…</span>}
        {inspectedElement && <span className="n-chip" title={inspectedElement.text || inspectedElement.selector}>Pointing at {inspectedElement.tag}<IconButton small icon="close" iconSize={12} label="Stop pointing" onClick={() => engine.setInspectedElement(null)} /></span>}
      </div>}
      <form className="n-compose" onSubmit={(event) => { event.preventDefault(); if (canSend) engine.submit(); }}>
        <input ref={files} type="file" multiple hidden onChange={(event) => { const chosen = Array.from(event.target.files ?? []); event.target.value = ""; if (chosen.length) void engine.attachFiles(chosen); }} />
        <span className="n-compose-add"><Menu label="Add to your message" icon="plus" align="left" items={[{ label: "Attach files", icon: "file", onSelect: () => files.current?.click() }, ...menu]} /></span>
        <textarea ref={field} className="msg-input" rows={1} value={input} placeholder={dictation.state === "recording" ? "Listening…" : dictation.state === "writing" ? "Writing it down…" : placeholder} aria-label={placeholder}
          onChange={(event) => { setInput(event.target.value); setCaret(event.target.selectionStart); }} onSelect={(event) => setCaret(event.currentTarget.selectionStart)} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          onPaste={(event) => { const pasted = Array.from(event.clipboardData.files); if (pasted.length) { event.preventDefault(); void engine.attachFiles(pasted); } }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (offers.length > 0) {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); setPick((now) => (now + (event.key === "ArrowDown" ? 1 : offers.length - 1)) % offers.length); return; }
              if (event.key === "Enter" || event.key === "Tab") { event.preventDefault(); insert(offers[pick]!.name); return; }
              if (event.key === "Escape") { setFocused(false); return; }
            }
            if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); if (canSend) engine.submit(); }
          }} />
        <IconButton icon={dictation.state === "recording" ? "stop" : "mic"} label={dictation.state === "recording" ? "Stop and write it down" : "Speak instead"} aria-pressed={dictation.state === "recording"} disabled={dictation.state === "writing"} onClick={dictation.toggle} />
        {busy && !canSend ? <IconButton dark icon="stop" label="Stop" disabled={stopping} onClick={() => engine.stop()} /> : <button type="submit" className="n-icon dark send-btn" aria-label={busy ? "Send next" : "Send"} title={busy ? "Send next" : "Send"} disabled={!canSend}><Icon name="send" size={17} /></button>}
      </form>
    </>
  );
}
