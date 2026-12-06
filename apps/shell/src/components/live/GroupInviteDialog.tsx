"use client";

/**
 * Invite more bots into an existing group (host owner only) and the "Group created" welcome that
 * the create flow lands on. Both use the Live sheet look on phones and a centred card on desktop.
 */
import * as React from "react";
import { inviteBotToGroup, listBotGroupCandidates, type BotGroupAccessPreset, type BotGroupCandidate, type SessionCredentials } from "@/lib/api";
import { botColor, initialOf } from "@/lib/bot-color";
import "@/app/live-group.css";

export const GROUP_MAX_BOTS = 5;

const PRESETS: Array<{ key: Exclude<BotGroupAccessPreset, "edit_named_target">; label: string; hint: string }> = [
  { key: "read_only", label: "Read only", hint: "Sees the chat and board" },
  { key: "shared_files", label: "Shared files", hint: "Can also work on group files" },
  { key: "full", label: "Full", hint: "Can do everything the group allows" },
];

function Layer({ label, onClose, children }: { label: string; onClose: () => void; children: React.ReactNode }) {
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="lpgr-layer">
      <button type="button" className="lpgr-backdrop" aria-label="Close" tabIndex={-1} onClick={onClose} />
      <div className="lpgr-card" role="dialog" aria-modal="true" aria-label={label}>
        {children}
      </div>
    </div>
  );
}

export function GroupInviteDialog({ spaceId, threadId, session, memberIds, onClose, onInvited }: {
  spaceId: string;
  threadId: string;
  session: SessionCredentials;
  /** Bots already in the group or invited. */
  memberIds: string[];
  onClose: () => void;
  onInvited?: (names: string[]) => void;
}) {
  const [candidates, setCandidates] = React.useState<BotGroupCandidate[] | null>(null);
  const [loadError, setLoadError] = React.useState(false);
  const [picked, setPicked] = React.useState<string[]>([]);
  const [preset, setPreset] = React.useState<(typeof PRESETS)[number]["key"]>("read_only");
  const [sending, setSending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<string[] | null>(null);
  const room = Math.max(0, GROUP_MAX_BOTS - memberIds.length);

  React.useEffect(() => {
    let live = true;
    listBotGroupCandidates(spaceId, session)
      .then((rows) => { if (live) setCandidates(rows.filter((row) => row.role !== "space" && !memberIds.includes(row.id))); })
      .catch(() => { if (live) setLoadError(true); });
    return () => { live = false; };
    // memberIds is read once when the dialog opens.
    // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  }, [spaceId, session]);

  const toggle = (id: string) => setPicked((current) => current.includes(id) ? current.filter((item) => item !== id) : current.length >= room ? current : [...current, id]);

  async function invite() {
    if (!picked.length || sending) return;
    setSending(true);
    setError(null);
    const sent: string[] = [];
    try {
      for (const id of picked) {
        await inviteBotToGroup(spaceId, threadId, session, { memberBotId: id, requestedPreset: preset });
        sent.push(candidates?.find((row) => row.id === id)?.name ?? "Bot");
      }
      setDone(sent);
      onInvited?.(sent);
    } catch (cause) {
      const message = cause instanceof Error && cause.message ? cause.message : "Try again.";
      setError(sent.length ? `Invited ${sent.join(", ")}, then one failed: ${message}` : `Couldn’t send the invite: ${message}`);
    } finally {
      setSending(false);
    }
  }

  return (
    <Layer label="Invite bots" onClose={onClose}>
      <div className="lpgr-head">
        <strong>{done ? "Invites sent" : "Invite bots"}</strong>
        <button type="button" className="lpgr-done" onClick={onClose}>{done ? "Done" : "Cancel"}</button>
      </div>
      {done ? (
        <p className="lpgr-text">
          Invited {done.join(", ")}. Each bot joins once its owner accepts on their Bots page.
        </p>
      ) : (
        <>
          <p className="lpgr-text">A group holds up to {GROUP_MAX_BOTS} bots, including the host and pending invites. {room === 0 ? "This group is full." : `${room} place${room === 1 ? "" : "s"} left.`}</p>
          {loadError ? <p className="lpgr-error">Couldn’t load bots. Close this and try again.</p>
            : candidates === null ? <p className="lpgr-text">Loading bots…</p>
            : candidates.length === 0 ? <p className="lpgr-text">No other bot in this Space can be invited yet. Hire another bot first.</p>
            : (
              <div className="lpgr-list" role="group" aria-label="Bots to invite">
                {candidates.map((row) => {
                  const on = picked.includes(row.id);
                  return (
                    <button key={row.id} type="button" aria-pressed={on} className={["lpgr-bot", on ? "on" : ""].filter(Boolean).join(" ")}
                      disabled={!on && picked.length >= room} onClick={() => toggle(row.id)}>
                      <span className="lpgr-avatar" style={{ background: botColor(row.id).hex }} aria-hidden="true">{initialOf(row.name)}</span>
                      <span className="lpgr-name">{row.name}<small>{row.owned_by_viewer ? "Yours" : "Another member’s bot"}</small></span>
                      <span className="lpgr-check" aria-hidden="true">{on ? "✓" : ""}</span>
                    </button>
                  );
                })}
              </div>
            )}
          <div className="lpgr-presets" role="radiogroup" aria-label="Access to ask for">
            {PRESETS.map((option) => (
              <button key={option.key} type="button" role="radio" aria-checked={preset === option.key} onClick={() => setPreset(option.key)}>
                <strong>{option.label}</strong><span>{option.hint}</span>
              </button>
            ))}
          </div>
          {error && <p className="lpgr-error" role="alert">{error}</p>}
          <button type="button" className="lpgr-primary" disabled={!picked.length || sending} onClick={() => void invite()}>
            {sending ? "Inviting…" : picked.length ? `Invite ${picked.length} bot${picked.length === 1 ? "" : "s"}` : "Pick a bot to invite"}
          </button>
        </>
      )}
    </Layer>
  );
}

export function GroupCreatedDialog({ title, invited, onInvite, onClose }: { title: string; invited: number; onInvite?: (() => void) | undefined; onClose: () => void }) {
  return (
    <Layer label="Group created" onClose={onClose}>
      <div className="lpgr-hero" aria-hidden="true">🎉</div>
      <strong className="lpgr-title">{title} is ready</strong>
      <p className="lpgr-text">
        {invited > 0
          ? `${invited} invite${invited === 1 ? " is" : "s are"} on the way. Each bot joins once its owner accepts. Until then you can chat with your host bot and add tasks.`
          : "Invite a bot so the group has someone to work with."}
      </p>
      <div className="lpgr-row">
        {onInvite && <button type="button" className="lpgr-secondary" onClick={onInvite}>Invite more bots</button>}
        <button type="button" className="lpgr-primary" onClick={onClose}>Start chatting</button>
      </div>
    </Layer>
  );
}
