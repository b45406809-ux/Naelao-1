"use client";

// Brings more bots into a session of several bots that already runs.

import { t as st } from "@/lib/i18n/screens/bots";
import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { inviteBotToGroup, listBotGroupCandidates, type BotGroupAccessPreset, type SessionCredentials, type ThreadSummary } from "@/lib/api";
import { Button, Dialog, Failed, Field, Loading, Note, Select, plainError, useFeedback, useLoad } from "../../kit";
import { names } from "../work/format";
import { useShell } from "../../shell/ShellData";
import { PRESET_LABEL } from "./logic";

const MOST = 5;
const OFFERED = (Object.keys(PRESET_LABEL) as BotGroupAccessPreset[]).filter((key) => key !== "edit_named_target");

export function InviteBots({ spaceId, session, thread, onClose }: { spaceId: string; session: SessionCredentials; thread: ThreadSummary; onClose: () => void }) {
  const { reloadThreads } = useShell();
  const { say } = useFeedback();
  const [here, setHere] = React.useState(() => (thread.bot_group_members ?? []).filter((one) => one.status === "accepted" || one.status === "pending").map((one) => one.bot_id));
  const { data, error, reload } = useLoad(() => listBotGroupCandidates(spaceId, session), [spaceId]);
  const [picked, setPicked] = React.useState<string[]>([]);
  const [access, setAccess] = React.useState<BotGroupAccessPreset>("read_only");
  const [busy, setBusy] = React.useState(false);
  const [failed, setFailed] = React.useState("");
  const free = (data ?? []).filter((one) => one.role !== "space" && !here.includes(one.id)), room = Math.max(0, MOST - here.length);
  const invite = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy(true); setFailed("");
    const sent: string[] = [];
    try {
      for (const id of picked) { await inviteBotToGroup(spaceId, thread.id, session, { memberBotId: id, requestedPreset: access }); sent.push(id); }
      say(t("t.invited", { names: names(free.filter((one) => sent.includes(one.id)).map((one) => one.name)) }));
      onClose();
    } catch (cause) { setFailed(plainError(cause, st("bots.invite.failed"))); }
    finally { if (sent.length) { setHere((now) => [...now, ...sent]); setPicked((now) => now.filter((id) => !sent.includes(id))); reloadThreads(); } setBusy(false); }
  };
  return (
    <Dialog title={st("bots.invite.title")} onClose={onClose}>
      <form className="n-stack" onSubmit={(event) => void invite(event)}>
        <p className="n-lead">{st("bots.invite.upTo", { most: MOST })} {room ? st("bots.invite.room", { count: room }) : st("bots.invite.full")}</p>
        {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading rows={1} /> : free.length === 0 ? <p className="n-grey">{st("bots.invite.noOther")}</p> : <>
          <span className="n-line" role="group" aria-label={st("bots.invite.toInvite")}>{free.map((one) => { const on = picked.includes(one.id); return <button key={one.id} type="button" className="n-chip" aria-pressed={on} disabled={!on && picked.length >= room} onClick={() => setPicked(on ? picked.filter((id) => id !== one.id) : [...picked, one.id])}>{one.owned_by_viewer ? one.name : st("bots.someoneElses", { name: one.name })}</button>; })}</span>
          <Field label={st("bots.mayDo")} hint={st("bots.mayDo.hint")}><Select value={access} onChange={(event) => setAccess(event.target.value as BotGroupAccessPreset)}>{OFFERED.map((key) => <option key={key} value={key}>{PRESET_LABEL[key]}</option>)}</Select></Field></>}
        {failed && <Note tone="bad">{failed}</Note>}
        <div className="n-dialog-end"><Button size="big" onClick={onClose}>{st("bots.notNow")}</Button><Button size="big" type="submit" tone="dark" busy={busy} disabled={!picked.length}>{st("bots.invite")}</Button></div>
      </form>
    </Dialog>
  );
}
