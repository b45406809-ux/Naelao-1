"use client";

// 11.G14 / D22.M2.2: the engine's hold on this chat's draft and outbox (lib/drafts, lib/outbox).

import * as React from "react";
import { chatDraftKey, loadDraft, saveDraft, stableChatKey } from "@/lib/drafts";
import { addEntry, autoResends, entriesFor, getEntry, removeEntry, updateEntry, type OutboxEntry } from "@/lib/outbox";

export function useOutbox({ spaceId, endUserId, sessionKey, sessionId }: { spaceId: string; endUserId: string; sessionKey: string; sessionId: string | null }) {
  const owner = `${endUserId}:${spaceId}`;
  const chat = stableChatKey(sessionKey);
  const draftKey = chatDraftKey(endUserId, spaceId, sessionId, sessionKey);
  const at = React.useRef({ owner, chat, sessionId, draftKey });
  const previousKey = React.useRef(draftKey);
  at.current = { owner, chat, sessionId, draftKey };

  const [input, setText] = React.useState("");
  const inputRef = React.useRef(input);
  inputRef.current = input;
  const setInput = React.useCallback((text: string) => { inputRef.current = text; setText(text); saveDraft(at.current.draftKey, text); }, []);
  // Read after mounting (the server render has no storage). A new chat gets its session with the
  // first message or upload: the words move to the new key.
  React.useEffect(() => {
    const before = previousKey.current;
    previousKey.current = draftKey;
    const stored = inputRef.current || loadDraft(draftKey) || (before === draftKey ? "" : loadDraft(before));
    if (before !== draftKey) saveDraft(before, "");
    if (stored) setInput(stored);
  }, [draftKey, setInput]);

  // The person is told about what failed, and about what is too old to go out by itself.
  const [unsent, setUnsent] = React.useState<OutboxEntry[]>([]);
  const all = React.useCallback(() => entriesFor(at.current.owner, at.current.chat, at.current.sessionId), []);
  const refresh = React.useCallback(() => setUnsent(all().filter((entry) => entry.error || !autoResends(entry))), [all]);
  React.useEffect(refresh, [refresh, owner, chat, sessionId]);

  const create = React.useCallback((text: string, more: Partial<OutboxEntry> = {}) => {
    const { owner, chat, sessionId } = at.current;
    const entry: OutboxEntry = { ...more, id: crypto.randomUUID(), owner, chat, ...(sessionId ? { sessionId } : {}), text, createdAt: Date.now() };
    addEntry(entry);
    return entry;
  }, []);
  const get = React.useCallback((id: string) => getEntry(at.current.owner, id), []);
  const patch = React.useCallback((id: string, more: Partial<OutboxEntry>) => { updateEntry(at.current.owner, id, more); refresh(); }, [refresh]);
  const remove = React.useCallback((id: string) => { removeEntry(at.current.owner, id); refresh(); }, [refresh]);

  return { input, setInput, unsent, all, refresh, create, get, patch, remove };
}
