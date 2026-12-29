"use client";

// Sessions where several bots work together: start one, take a bot out, and what a Space admin may see of them.

import * as React from "react";
import {
  convertLegacyBotSharing, createBotGroup, inviteBotToGroup, leaveBotGroup, listBotGroupCandidates, listSpaceManagedBotGroupMemberships, previewLegacyBotSharing, removeBotFromGroup, retireLegacyBotSharing,
  type BotGroupAccessPreset, type ThreadSummary,
} from "@/lib/api";
import { Button, Dialog, Failed, Field, Input, Loading, More, Note, Row, Rows, Select, Switch, plainError, useFeedback, useLoad } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { PRESET_LABEL, sharedSessions } from "./logic";
import { useAct, type Scope } from "./parts";

export function SharedSessions({ spaceId, session, admin }: Scope & { admin: boolean }) {
  const { threads, botById, go, reloadThreads } = useShell();
  const { confirm } = useFeedback();
  const { busy, error, act } = useAct();
  const [open, setOpen] = React.useState(false);
  const { data: old, error: oldError, reload: reloadOld } = useLoad(async () => admin ? await previewLegacyBotSharing(spaceId, session) : null, [spaceId, admin]);
  const { data: guests, error: guestError, reload: reloadGuests } = useLoad(async () => admin ? await listSpaceManagedBotGroupMemberships(spaceId, session) : [], [spaceId, admin]);
  const items = sharedSessions(threads, Boolean(old?.legacy_sharing_retired));
  const nameOf = (id: string, name?: string) => botById(id)?.name ?? name ?? "A bot";
  const openThread = (thread: ThreadSummary) => { const owner = thread.viewer_group_bot_ids?.[0] ?? thread.group_host_bot_id ?? thread.project_id; go(owner ? `bots/${owner}/chats/${thread.id}` : `threads/${thread.id}`); };
  const left = old ? old.candidate_projects + old.candidate_legacy_group_chats : 0;
  return (
    <div>
      <More title="Bots working together">
        <p className="n-lead">Put up to five bots in one session. A bot of someone else joins only when they say yes.</p>
        {items.length > 0 && <Rows>{items.map((thread) => {
          const members = thread.bot_group_members ?? (thread.group_project_ids ?? []).map((id) => ({ bot_id: id, bot_name: undefined, role: "guest" as const, status: "accepted" as const }));
          const mine = thread.viewer_group_bot_ids ?? [], host = mine.includes(thread.group_host_bot_id ?? "");
          return (
            <Row key={thread.id} title={thread.title ?? "Shared session"} onOpen={() => openThread(thread)} sub={members.map((one) => `${nameOf(one.bot_id, one.bot_name)}${one.status === "pending" ? " (invited)" : ""}`).join(", ")}>
              {members.filter((one) => one.role === "guest" && (host || mine.includes(one.bot_id))).map((one) => <Button key={one.bot_id} size="small" busy={busy === `${thread.id}:${one.bot_id}`} onClick={() => confirm({
                title: host ? `Take ${nameOf(one.bot_id, one.bot_name)} out?` : `Leave with ${nameOf(one.bot_id, one.bot_name)}?`, yes: host ? "Take it out" : "Leave", text: "It can no longer read or work in this session. To come back it needs a new invite.",
                run: async () => { await (host ? removeBotFromGroup : leaveBotGroup)(spaceId, thread.id, one.bot_id, session); reloadThreads(); },
              })}>{host ? `Take ${nameOf(one.bot_id, one.bot_name)} out` : "Leave"}</Button>)}
            </Row>
          );
        })}</Rows>}
        <span><Button tone="line" icon="plus" onClick={() => setOpen(true)}>Bring bots together</Button></span>
      </More>
      {admin && <More title="Guest bots in this Space">
        {guestError ? <Failed onRetry={() => void reloadGuests()}>{guestError}</Failed> : !guests ? <Loading rows={1} /> : guests.length === 0 ? <p className="n-lead">No bot works as a guest in someone else&apos;s session. You see names here, never what is said.</p>
          : <Rows>{guests.map((one) => <Row key={`${one.thread_id}:${one.bot_id}`} title={`${one.bot_name} with ${one.host_bot_name}`} sub={`${one.status === "pending" ? "Invited" : "Joined"}${one.accepted_preset ? ` · ${PRESET_LABEL[one.accepted_preset]}` : ""}`}>
            <Button size="small" onClick={() => confirm({ title: `Take ${one.bot_name} out?`, yes: "Take it out", text: `It can no longer work in the session of ${one.host_bot_name}.`, run: async () => { await removeBotFromGroup(spaceId, one.thread_id, one.bot_id, session); await reloadGuests(); } })}>Take out</Button>
          </Row>)}</Rows>}
      </More>}
      {admin && (oldError || (old && (!old.legacy_sharing_retired || old.open_quarantine_records > 0))) && <More title="Old way of sharing bots">
        {oldError ? <Failed onRetry={() => void reloadOld()}>{oldError}</Failed> : old && <>
          <p className="n-lead">{old.legacy_sharing_retired ? "Turned off." : left ? `${old.candidate_projects} bots and ${old.candidate_legacy_group_chats} sessions still use it. Moving them turns each into an invite the bot's owner says yes to, read only.` : "Nothing uses it any more. You can turn it off for good."}{old.open_quarantine_records > 0 ? ` ${old.open_quarantine_records} could not be moved and stay private.` : ""}</p>
          {!old.legacy_sharing_retired && <span>{left > 0
            ? <Button tone="line" busy={busy === "move"} onClick={() => void act("move", async () => { try { await convertLegacyBotSharing(spaceId, session, 20); } finally { await reloadOld(); reloadThreads(); } }, "Moved")}>Move the next 20</Button>
            : <Button tone="line" onClick={() => confirm({ title: "Turn off the old way of sharing?", yes: "Turn it off", text: "Bots stay with their owners. You can't turn this back on.", run: async () => { await retireLegacyBotSharing(spaceId, session); await reloadOld(); } })}>Turn it off</Button>}</span>}
        </>}
      </More>}
      {error && <Note tone="bad">{error}</Note>}
      {open && <Together spaceId={spaceId} session={session} onClose={() => setOpen(false)} />}
    </div>
  );
}

function Together({ spaceId, session, onClose }: Scope & { onClose: () => void }) {
  const { botById, go, reloadThreads } = useShell();
  const { data, error, reload } = useLoad(() => listBotGroupCandidates(spaceId, session), [spaceId]);
  const [title, setTitle] = React.useState("");
  const [host, setHost] = React.useState("");
  const [guests, setGuests] = React.useState<string[]>([]);
  const [access, setAccess] = React.useState<BotGroupAccessPreset>("read_only");
  const [target, setTarget] = React.useState("");
  const [pool, setPool] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [failed, setFailed] = React.useState("");
  const mine = (data ?? []).filter((one) => one.owned_by_viewer);
  const lead = host || mine[0]?.id || "", chosen = guests.filter((id) => id !== lead);
  const capped = (botById(lead)?.daily_spend_cap_credits ?? 0) > 0;
  const make = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy(true); setFailed("");
    let id = "";
    try {
      id = (await createBotGroup(spaceId, session, { hostBotId: lead, title: title.trim() || "Working together", poolEnabled: pool && capped })).thread.id;
      for (const memberBotId of chosen) await inviteBotToGroup(spaceId, id, session, { memberBotId, requestedPreset: access, ...(access === "edit_named_target" ? { requestedTarget: target.trim() } : {}) });
      reloadThreads(); onClose(); go(`bots/${lead}/chats/${id}`);
    } catch (cause) { if (id) reloadThreads(); setFailed(id ? "The session is there, but not every bot was invited. Close this and check it in the list." : plainError(cause)); setBusy(false); }
  };
  return (
    <Dialog title="Bring bots together" onClose={onClose}>
      {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading /> : mine.length === 0 ? <p className="n-lead">You need a bot of your own to lead the session. Hire one first.</p> : (
        <form className="n-stack" onSubmit={(event) => void make(event)}>
          <Field label="What is it about?"><Input value={title} maxLength={80} onChange={(event) => setTitle(event.target.value)} placeholder="Spring clean offers" /></Field>
          <Field label="Which bot leads?"><Select value={lead} onChange={(event) => { setHost(event.target.value); setPool(false); }}>{mine.map((one) => <option key={one.id} value={one.id}>{one.name}</option>)}</Select></Field>
          <div className="n-stack" style={{ gap: 8 }}><span className="n-small n-grey">Who joins? Up to four.</span>
            <span className="n-line">{data.filter((one) => one.id !== lead).map((one) => { const on = chosen.includes(one.id); return <button key={one.id} type="button" className="n-chip" aria-pressed={on} disabled={!on && chosen.length >= 4} onClick={() => setGuests(on ? chosen.filter((id) => id !== one.id) : [...chosen, one.id])}>{one.name}</button>; })}{data.length < 2 && <span className="n-grey">No other bot here yet.</span>}</span>
          </div>
          <Field label="What may they do?" hint="Each bot's owner can say yes to this, or to less."><Select value={access} onChange={(event) => setAccess(event.target.value as BotGroupAccessPreset)}>{(Object.keys(PRESET_LABEL) as BotGroupAccessPreset[]).map((key) => <option key={key} value={key}>{PRESET_LABEL[key]}</option>)}</Select></Field>
          {access === "edit_named_target" && <Field label="Which file?"><Input value={target} maxLength={200} required onChange={(event) => setTarget(event.target.value)} placeholder="price-list" /></Field>}
          <div className="n-line" style={{ flexWrap: "nowrap" }}><span className="n-small" style={{ flex: 1 }}>Count this work in the leading bot&apos;s daily credits<br /><span className="n-grey">{capped ? "Once they are gone, each person's own plan is used" : "First give that bot a daily limit in its settings"}</span></span><Switch label="Count this work in the leading bot's daily credits" on={pool && capped} disabled={!capped} onChange={setPool} /></div>
          {failed && <Note tone="bad">{failed}</Note>}
          <div className="n-dialog-end"><Button size="big" onClick={onClose}>Not now</Button><Button size="big" type="submit" tone="dark" busy={busy} disabled={!lead || chosen.length === 0 || (access === "edit_named_target" && !target.trim())}>Start</Button></div>
        </form>
      )}
    </Dialog>
  );
}
