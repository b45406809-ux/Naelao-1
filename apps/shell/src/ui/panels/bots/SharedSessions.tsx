"use client";

// Sessions where several bots work together: start one, take a bot out, and what a Space admin may see of them.

import { t } from "@/lib/i18n/screens/bots";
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
  const nameOf = (id: string, name?: string) => botById(id)?.name ?? name ?? t("bots.aBot");
  const openThread = (thread: ThreadSummary) => { const owner = thread.viewer_group_bot_ids?.[0] ?? thread.group_host_bot_id ?? thread.project_id; go(owner ? `bots/${owner}/chats/${thread.id}` : `threads/${thread.id}`); };
  const left = old ? old.candidate_projects + old.candidate_legacy_group_chats : 0;
  return (
    <div>
      <More title={t("bots.together")}>
        <p className="n-lead">{t("bots.together.lead")}</p>
        {items.length > 0 && <Rows>{items.map((thread) => {
          const members = thread.bot_group_members ?? (thread.group_project_ids ?? []).map((id) => ({ bot_id: id, bot_name: undefined, role: "guest" as const, status: "accepted" as const }));
          const mine = thread.viewer_group_bot_ids ?? [], host = mine.includes(thread.group_host_bot_id ?? "");
          return (
            <Row key={thread.id} title={thread.title ?? t("bots.sharedSession")} onOpen={() => openThread(thread)} sub={members.map((one) => one.status === "pending" ? t("bots.invitedSuffix", { name: nameOf(one.bot_id, one.bot_name) }) : nameOf(one.bot_id, one.bot_name)).join(", ")}>
              {members.filter((one) => one.role === "guest" && (host || mine.includes(one.bot_id))).map((one) => <Button key={one.bot_id} size="small" busy={busy === `${thread.id}:${one.bot_id}`} onClick={() => confirm({
                title: host ? t("bots.takeQ", { name: nameOf(one.bot_id, one.bot_name) }) : t("bots.leaveQ", { name: nameOf(one.bot_id, one.bot_name) }), yes: host ? t("bots.takeItOut") : t("bots.leave"), text: t("bots.takeText"),
                run: async () => { await (host ? removeBotFromGroup : leaveBotGroup)(spaceId, thread.id, one.bot_id, session); reloadThreads(); },
              })}>{host ? t("bots.takeXOut", { name: nameOf(one.bot_id, one.bot_name) }) : t("bots.leave")}</Button>)}
            </Row>
          );
        })}</Rows>}
        <span><Button tone="line" icon="plus" onClick={() => setOpen(true)}>{t("bots.bring")}</Button></span>
      </More>
      {admin && <More title={t("bots.guests")}>
        {guestError ? <Failed onRetry={() => void reloadGuests()}>{guestError}</Failed> : !guests ? <Loading rows={1} /> : guests.length === 0 ? <p className="n-lead">{t("bots.guests.none")}</p>
          : <Rows>{guests.map((one) => <Row key={`${one.thread_id}:${one.bot_id}`} title={t("bots.xWithY", { bot: one.bot_name, host: one.host_bot_name })} sub={`${one.status === "pending" ? t("bots.invited") : t("bots.joined")}${one.accepted_preset ? ` · ${PRESET_LABEL[one.accepted_preset]}` : ""}`}>
            <Button size="small" onClick={() => confirm({ title: t("bots.takeQ", { name: one.bot_name }), yes: t("bots.takeItOut"), text: t("bots.guest.text", { host: one.host_bot_name }), run: async () => { await removeBotFromGroup(spaceId, one.thread_id, one.bot_id, session); await reloadGuests(); } })}>{t("bots.takeOut")}</Button>
          </Row>)}</Rows>}
      </More>}
      {admin && (oldError || (old && (!old.legacy_sharing_retired || old.open_quarantine_records > 0))) && <More title={t("bots.old.title")}>
        {oldError ? <Failed onRetry={() => void reloadOld()}>{oldError}</Failed> : old && <>
          <p className="n-lead">{old.legacy_sharing_retired ? t("bots.old.off") : left ? t("bots.old.left", { bots: old.candidate_projects, sessions: old.candidate_legacy_group_chats }) : t("bots.old.nothing")}{old.open_quarantine_records > 0 ? ` ${t("bots.old.stuck", { count: old.open_quarantine_records })}` : ""}</p>
          {!old.legacy_sharing_retired && <span>{left > 0
            ? <Button tone="line" busy={busy === "move"} onClick={() => void act("move", async () => { try { await convertLegacyBotSharing(spaceId, session, 20); } finally { await reloadOld(); reloadThreads(); } }, t("bots.moved"))}>{t("bots.move20")}</Button>
            : <Button tone="line" onClick={() => confirm({ title: t("bots.offQ"), yes: t("bots.turnOff"), text: t("bots.off.text"), run: async () => { await retireLegacyBotSharing(spaceId, session); await reloadOld(); } })}>{t("bots.turnOff")}</Button>}</span>}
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
    } catch (cause) { if (id) reloadThreads(); setFailed(id ? t("bots.notAll") : plainError(cause)); setBusy(false); }
  };
  return (
    <Dialog title={t("bots.bring")} onClose={onClose}>
      {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading /> : mine.length === 0 ? <p className="n-lead">{t("bots.needOwn")}</p> : (
        <form className="n-stack" onSubmit={(event) => void make(event)}>
          <Field label={t("bots.about")}><Input value={title} maxLength={80} onChange={(event) => setTitle(event.target.value)} placeholder={t("bots.about.ph")} /></Field>
          <Field label={t("bots.leads")}><Select value={lead} onChange={(event) => { setHost(event.target.value); setPool(false); }}>{mine.map((one) => <option key={one.id} value={one.id}>{one.name}</option>)}</Select></Field>
          <div className="n-stack" style={{ gap: 8 }}><span className="n-small n-grey">{t("bots.whoJoins")}</span>
            <span className="n-line">{data.filter((one) => one.id !== lead).map((one) => { const on = chosen.includes(one.id); return <button key={one.id} type="button" className="n-chip" aria-pressed={on} disabled={!on && chosen.length >= 4} onClick={() => setGuests(on ? chosen.filter((id) => id !== one.id) : [...chosen, one.id])}>{one.name}</button>; })}{data.length < 2 && <span className="n-grey">{t("bots.noOtherBot")}</span>}</span>
          </div>
          <Field label={t("bots.mayDo")} hint={t("bots.mayDo.hint")}><Select value={access} onChange={(event) => setAccess(event.target.value as BotGroupAccessPreset)}>{(Object.keys(PRESET_LABEL) as BotGroupAccessPreset[]).map((key) => <option key={key} value={key}>{PRESET_LABEL[key]}</option>)}</Select></Field>
          {access === "edit_named_target" && <Field label={t("bots.whichFile")}><Input value={target} maxLength={200} required onChange={(event) => setTarget(event.target.value)} placeholder="price-list" /></Field>}
          <div className="n-line" style={{ flexWrap: "nowrap" }}><span className="n-small" style={{ flex: 1 }}>{t("bots.pool")}<br /><span className="n-grey">{capped ? t("bots.pool.on") : t("bots.pool.off")}</span></span><Switch label={t("bots.pool")} on={pool && capped} disabled={!capped} onChange={setPool} /></div>
          {failed && <Note tone="bad">{failed}</Note>}
          <div className="n-dialog-end"><Button size="big" onClick={onClose}>{t("bots.notNow")}</Button><Button size="big" type="submit" tone="dark" busy={busy} disabled={!lead || chosen.length === 0 || (access === "edit_named_target" && !target.trim())}>{t("bots.start")}</Button></div>
        </form>
      )}
    </Dialog>
  );
}
