"use client";

// Settings › Privacy and data › "Keep chat history". Owners/admins pick 30 days, 90 days, 1 year
// or Forever (the default). Older chat messages are removed by the daily retention sweep.

import * as React from "react";
import { ApiError, getChatRetention, setChatRetention, type ChatRetentionDays, type SessionCredentials } from "@/lib/api";
import { CHAT_RETENTION_OPTIONS, chatRetentionLabel } from "@/lib/member-roles";

export function ChatRetentionRow({ spaceId, session, canManage }: { spaceId: string; session: SessionCredentials | null; canManage: boolean }) {
  const [value, setValue] = React.useState<ChatRetentionDays | undefined>(undefined);
  const [loadFailed, setLoadFailed] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!session || !canManage) return;
    let cancelled = false;
    setLoadFailed(false);
    getChatRetention(spaceId, session)
      .then((result) => { if (!cancelled) setValue(result.retention_days); })
      .catch(() => { if (!cancelled) setLoadFailed(true); });
    return () => { cancelled = true; };
  }, [spaceId, session, canManage]);

  async function change(next: ChatRetentionDays) {
    if (!session || value === undefined || next === value) return;
    const previous = value;
    setValue(next);
    setBusy(true);
    setError(null);
    try {
      await setChatRetention(spaceId, next, session);
    } catch (caught) {
      setValue(previous);
      setError(caught instanceof ApiError && caught.status === 403 ? "Only owners and admins can change this." : "Couldn't save. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="lpa-set-row">
      <div>
        <div className="lpa-set-label">Keep chat history</div>
        <div className="lpa-set-sub">
          {canManage
            ? "Chat messages older than this are deleted for everyone in this Space. Chats you put on hold are kept."
            : "Owners and admins choose how long chats in this Space are kept."}
        </div>
        {error && <div className="lpa-set-sub" role="alert">{error}</div>}
        {loadFailed && <div className="lpa-set-sub" role="alert">Couldn't load this setting.</div>}
      </div>
      {canManage && value !== undefined ? (
        <select
          className="lst-pill lst-pill-select"
          aria-label="Keep chat history"
          value={value === null ? "forever" : String(value)}
          disabled={busy}
          onChange={(event) => void change(event.target.value === "forever" ? null : Number(event.target.value) as ChatRetentionDays)}
        >
          {CHAT_RETENTION_OPTIONS.map((option) => (
            <option key={option.label} value={option.value === null ? "forever" : String(option.value)}>{option.label}</option>
          ))}
        </select>
      ) : canManage && !loadFailed ? (
        <span className="lst-pill" aria-busy="true">…</span>
      ) : value !== undefined ? (
        <span className="lst-pill">{chatRetentionLabel(value)}</span>
      ) : null}
    </div>
  );
}
