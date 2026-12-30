"use client";

// Things about the bots that wait for a person: quiet or failing bots, invites, ownership offers, and bots to get back.

import * as React from "react";
import {
  acceptBotGroupInvitation, actOnBotOwnershipTransfer, declineBotGroupInvitation, listBotGroupInvitations, listBotOwnershipTransfers, listDeletedBots, listProjectStewardReviews, listSpaceMembers, recordProjectStewardDecision, restoreDeletedBot, setBotPaused,
  type BotGroupAccessPreset, type BotGroupInvitation, type ProjectStewardReview,
} from "@/lib/api";
import { notifyBotListChanged } from "@/lib/bot-list-events";
import { BotTile } from "../../avatar";
import { Button, Dialog, Field, Input, Menu, Note, Row, Rows, Select, useFeedback, useLoad } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { PRESET_LABEL, presetChoices, reviewText } from "./logic";
import { useAct, type Scope } from "./parts";

/** One of these failing must not hide the others. */
const or = <T,>(load: Promise<T>, empty: T) => load.catch(() => empty);

export function WorthALook({ spaceId, session, admin, open }: Scope & { admin: boolean; open: (botId: string) => void }) {
  const { botById, reloadThreads } = useShell();
  const { confirm } = useFeedback();
  const { busy, error, act } = useAct();
  const [asked, setAsked] = React.useState<Record<string, BotGroupAccessPreset>>({});
  const [noting, setNoting] = React.useState<ProjectStewardReview | null>(null);
  const { data, reload } = useLoad(async () => {
    const [reviews, invites, offers, members, deleted] = await Promise.all([
      or(listProjectStewardReviews(spaceId, session), []), or(listBotGroupInvitations(spaceId, session), []), or(listBotOwnershipTransfers(spaceId, session), []), or(listSpaceMembers(spaceId, session), []), or(listDeletedBots(spaceId, session), []),
    ]);
    return { reviews, invites: invites.filter((one) => one.space_id === spaceId), offers, members, deleted };
  }, [spaceId]);
  if (!data || (data.reviews.length + data.invites.length + data.offers.length + data.deleted.length === 0)) return null;
  const person = (id: string) => { const one = data.members.find((member) => member.end_user_id === id); return one?.display_name?.trim() || one?.email || "Someone"; };
  const changed = () => { notifyBotListChanged({ spaceId, viewerId: session.endUserId }); return reload(); };
  const answer = (invite: BotGroupInvitation, yes: boolean) => act(`${invite.id}:${yes}`, async () => {
    if (yes) await acceptBotGroupInvitation(spaceId, invite.id, session, { acceptedPreset: asked[invite.id] ?? invite.requested_preset }); else await declineBotGroupInvitation(spaceId, invite.id, session);
    reloadThreads(); await reload();
  }, yes ? "Joined" : "Turned down");
  const decide = (review: ProjectStewardReview, action: "acknowledge" | "snooze" | "dismiss", note = "") => act(review.review_key, async () => { await recordProjectStewardDecision(spaceId, session, { projectId: review.project_id, reviewKey: review.review_key, recommendation: review.recommendation, action, ...(note ? { note } : {}) }); await reload(); }, action === "snooze" ? "We'll ask again in a week" : "Saved");
  return (
    <section>
      <Rows label="Worth a look">
        {data.offers.map((offer) => offer.direction === "incoming"
          ? <Row key={offer.id} lead={<BotTile id={offer.project_id} name={offer.bot_name} size={30} />} title={`${person(offer.from_user_id)} offers you ${offer.bot_name}`} sub="It becomes yours to run. Their chats stay private">
            <Button busy={busy === `${offer.id}:no`} onClick={() => void act(`${offer.id}:no`, async () => { await actOnBotOwnershipTransfer(spaceId, offer.id, "decline", session); await reload(); }, "Turned down")}>No</Button>
            <Button tone="line" onClick={() => confirm({ title: `Take over ${offer.bot_name}?`, yes: `Take ${offer.bot_name}`, text: "You decide what it may do from now on. Projects it works in have to invite it again.", run: async () => { await actOnBotOwnershipTransfer(spaceId, offer.id, "accept", session); await changed(); } })}>Accept</Button>
          </Row>
          : <Row key={offer.id} lead={<BotTile id={offer.project_id} name={offer.bot_name} avatarKey={botById(offer.project_id)?.avatar_key} size={30} />} title={`You offered ${offer.bot_name} to ${person(offer.to_user_id)}`} sub="Waiting for their answer">
            <Button tone="line" busy={busy === offer.id} onClick={() => void act(offer.id, async () => { await actOnBotOwnershipTransfer(spaceId, offer.id, "cancel", session); await reload(); }, "Offer taken back")}>Take back</Button>
          </Row>)}
        {data.invites.map((invite) => { const bot = botById(invite.member_bot_id), name = bot?.name ?? "your bot"; return (
          <Row key={invite.id} lead={<BotTile id={invite.member_bot_id} name={name} avatarKey={bot?.avatar_key} size={30} />} title={`${invite.title ?? "A shared session"} invites ${name}`} sub={invite.requested_target ? `For ${invite.requested_target}` : "You decide how much it may do"}>
            <Select aria-label={`What ${name} may do`} value={asked[invite.id] ?? invite.requested_preset} style={{ width: "auto" }} onChange={(event) => setAsked((now) => ({ ...now, [invite.id]: event.target.value as BotGroupAccessPreset }))}>{presetChoices(invite.requested_preset).map((preset) => <option key={preset} value={preset}>{PRESET_LABEL[preset]}</option>)}</Select>
            <Button busy={busy === `${invite.id}:false`} onClick={() => void answer(invite, false)}>No</Button><Button tone="line" busy={busy === `${invite.id}:true`} onClick={() => void answer(invite, true)}>Join</Button>
          </Row>); })}
        {data.reviews.map((review) => { const bot = botById(review.project_id); return (
          <Row key={review.review_key} lead={<BotTile id={review.project_id} name={review.project_name} avatarKey={bot?.avatar_key} size={30} />} title={review.project_name} sub={`${reviewText(review)}${review.decision ? ` · Seen${review.decision.note ? `: ${review.decision.note}` : ""}` : ""}`} onOpen={bot && bot.role !== "space" ? () => open(review.project_id) : undefined}>
            {admin && <Button busy={busy === review.review_key} onClick={() => void decide(review, "snooze")}>Later</Button>}
            {review.recommendation === "owner_check_in" && bot?.viewer_can_pause && !bot.bot_paused && <Button tone="line" busy={busy === `pause:${bot.id}`} onClick={() => void act(`pause:${bot.id}`, async () => { await setBotPaused(spaceId, bot.id, true, session); await changed(); }, `${bot.name} is paused`, () => void setBotPaused(spaceId, bot.id, false, session).then(changed))}>Pause</Button>}
            {admin && <Menu label={`More for ${review.project_name}`} items={[!review.decision && { label: "Mark as seen", icon: "check", onSelect: () => setNoting(review) }, { label: "Don't show this", icon: "close", onSelect: () => void decide(review, "dismiss") }]} />}
          </Row>); })}
        {data.deleted.map((bot) => { const days = Math.max(0, Math.ceil((Date.parse(bot.restorable_until) - Date.now()) / 86_400_000)); return (
          <Row key={bot.id} lead={<BotTile id={bot.id} name={bot.name} size={30} />} title={`${bot.name} was deleted`} sub={`${days} ${days === 1 ? "day" : "days"} left to get it back`}>
            <Button tone="line" busy={busy === bot.id} onClick={() => void act(bot.id, async () => { await restoreDeletedBot(spaceId, bot.id, session); await changed(); }, `${bot.name} is back`)}>Restore</Button>
          </Row>); })}
      </Rows>
      {error && <Note tone="bad">{error}</Note>}
      {noting && <SeenDialog review={noting} onClose={() => setNoting(null)} onSave={(note) => { setNoting(null); void decide(noting, "acknowledge", note); }} />}
    </section>
  );
}

function SeenDialog({ review, onClose, onSave }: { review: ProjectStewardReview; onClose: () => void; onSave: (note: string) => void }) {
  const [note, setNote] = React.useState("");
  return <Dialog title={`Mark ${review.project_name} as seen`} onClose={onClose}><form className="n-stack" onSubmit={(event) => { event.preventDefault(); onSave(note.trim()); }}>
    <Field label="Note for the others, if you like"><Input value={note} maxLength={240} onChange={(event) => setNote(event.target.value)} /></Field>
    <div className="n-dialog-end"><Button size="big" onClick={onClose}>Not now</Button><Button size="big" type="submit" tone="dark">Mark as seen</Button></div>
  </form></Dialog>;
}
