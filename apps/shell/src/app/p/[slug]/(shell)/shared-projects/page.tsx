"use client";

import * as React from "react";
import { useActiveSpace } from "@/lib/active-space-context";
import { useSessionCredentials } from "@/lib/auth-provider";
import { listBotGroupCandidates, listSpaceMembers, type BotGroupCandidate, type SpaceMember } from "@/lib/api";
import { actOnSharedMembership, createSharedProject, inviteToSharedProject, listSharedMembers, listSharedProjects, setSharedProjectArchived,
  type SharedInvitation, type SharedMember, type SharedPreset, type SharedProject } from "@/lib/api/shared-projects";
import { SharedChat } from "./SharedChat";
import "@/app/live-pages.css";
import "@/app/live-bots.css";

const PRESETS: Array<[SharedPreset, string]> = [["read_only", "Read only"], ["shared_files", "Shared files"], ["full", "Full access"]];
const presetName = (preset: SharedPreset | null) => PRESETS.find(([value]) => value === preset)?.[1] ?? "No access yet";

export default function SharedProjectsPage() {
  const { activeSpaceId } = useActiveSpace();
  const session = useSessionCredentials();
  const [chatId, setChatId] = React.useState<string | null>(null);
  const [projects, setProjects] = React.useState<SharedProject[]>([]);
  const [invitations, setInvitations] = React.useState<SharedInvitation[]>([]);
  const [people, setPeople] = React.useState<SpaceMember[]>([]);
  const [bots, setBots] = React.useState<BotGroupCandidate[]>([]);
  const [openId, setOpenId] = React.useState<string | null>(null);
  const [members, setMembers] = React.useState<SharedMember[]>([]);
  const [title, setTitle] = React.useState("");
  const [invitee, setInvitee] = React.useState("");
  const [preset, setPreset] = React.useState<SharedPreset>("read_only");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const createKey = React.useRef(crypto.randomUUID());

  const load = React.useCallback(async () => {
    if (!session || !activeSpaceId) return;
    try {
      const listed = await listSharedProjects(activeSpaceId, session);
      setProjects(listed.data);
      setInvitations(listed.invitations ?? []);
      setMembers(openId && listed.data.some((project) => project.id === openId) ? (await listSharedMembers(activeSpaceId, session, openId)).data : []);
    } catch {
      setError("Shared projects couldn't be loaded. Try again.");
    }
  }, [activeSpaceId, session, openId]);
  React.useEffect(() => { void load(); }, [load]);
  React.useEffect(() => {
    if (!session || !activeSpaceId) return;
    // Names only: the page still works if either list is refused.
    listSpaceMembers(activeSpaceId, session).then(setPeople).catch(() => setPeople([]));
    listBotGroupCandidates(activeSpaceId, session).then(setBots).catch(() => setBots([]));
  }, [activeSpaceId, session]);

  async function act(work: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try { await work(); } catch { setError("That didn't go through. The list has been refreshed; try again."); }
    finally { await load(); setBusy(false); }
  }

  if (!session) return null;
  const me = session.endUserId;
  const personName = (id: string) => {
    if (id === me) return "You";
    const person = people.find((entry) => entry.end_user_id === id);
    return person?.display_name || person?.email || id;
  };
  const botName = (id: string) => bots.find((bot) => bot.id === id)?.name ?? "A bot";
  const ownsBot = (id: string) => bots.some((bot) => bot.id === id && bot.owned_by_viewer);
  const mine = members.find((member) => member.principal_type === "human" && member.principal_id === me);
  const manages = mine?.role === "owner" || mine?.role === "admin";
  const live = (type: "human" | "bot", id: string) => members.some((member) => member.principal_type === type && member.principal_id === id);
  const button = (label: string, onClick: () => void) =>
    <button type="button" className="lp-bx-btn lp-bx-btn-sm" disabled={busy} onClick={onClick}>{label}</button>;

  return (
    <div className="page-view lp-page lp-bx">
      <div className="lp-bx-inner">
      <header className="lp-bx-head"><h1>Shared projects</h1><span className="lp-bx-tagline">People and bots working on the same thing. Bots can&apos;t run inside one yet.</span></header>
      {error && <p role="alert" className="lp-bx-muted">{error}</p>}

      {invitations.length > 0 && <section aria-label="Invitations" className="lp-bx-card lp-bx-sub" style={{ padding: "4px 16px" }}>
        <h3>Waiting for you</h3>
        {invitations.map((invitation) => <div key={invitation.id} className="lp-bx-line">
          <span><strong>{invitation.title}</strong> · {invitation.principal_type === "bot"
            ? `${invitation.bot_name ?? "your bot"} is asked for ${presetName(invitation.requested_preset)}` : "you are invited"}</span>
          <span>
            {button("Accept", () => void act(() => actOnSharedMembership(activeSpaceId, session, invitation.project_id, invitation.id, "accept", { revision: invitation.revision })))}
            {invitation.status === "pending" && button("Decline", () => void act(() => actOnSharedMembership(activeSpaceId, session, invitation.project_id, invitation.id, "decline", { revision: invitation.revision })))}
          </span>
        </div>)}
      </section>}

      <form className="lp-bx-line" onSubmit={(event) => {
        event.preventDefault();
        if (!title.trim()) return;
        void act(async () => {
          await createSharedProject(activeSpaceId, session, title.trim(), createKey.current);
          createKey.current = crypto.randomUUID();
          setTitle("");
        });
      }}>
        <input aria-label="New project name" style={{ flex: 1, padding: "8px 14px", borderRadius: 999, border: "1px solid rgba(0,0,0,.15)", font: "inherit" }} placeholder="New project name" maxLength={80} value={title} onChange={(event) => setTitle(event.target.value)} />
        <button type="submit" className="lp-bx-btn lp-bx-btn-sm" disabled={busy || !title.trim()}>New project</button>
      </form>

      {projects.length === 0 && <p className="lp-bx-muted">No shared projects yet.</p>}
      {projects.map((project) => <section key={project.id} aria-label={project.title} className="lp-bx-card lp-bx-sub" style={{ padding: "4px 16px" }}>
        <div className="lp-bx-line">
          <strong>{project.title}{project.status === "archived" && " · archived"}</strong>
          {project.status === "archived"
            ? button("Restore", () => void act(() => setSharedProjectArchived(activeSpaceId, session, project.id, false)))
            : project.created_by === me && openId === project.id && button("Archive", () => void act(() => setSharedProjectArchived(activeSpaceId, session, project.id, true)))}
          <button type="button" className="lp-bx-btn lp-bx-btn-sm" aria-expanded={openId === project.id}
            onClick={() => { setMembers([]); setInvitee(""); setOpenId(openId === project.id ? null : project.id); }}>Members</button>
        </div>
        {project.status !== "archived" && <details onToggle={(event) => setChatId(event.currentTarget.open ? project.id : null)}>
          <summary>Chat</summary>
          {chatId === project.id && <SharedChat spaceId={activeSpaceId} session={session} project={project}
            bots={(project.bot_ids ?? []).map((id) => ({ id, name: botName(id) }))} />}
        </details>}
        {openId === project.id && <>
          {members.map((member) => {
            const change = (action: "remove" | "preset" | "offer-ownership" | "accept-ownership", next?: SharedPreset) =>
              void act(() => actOnSharedMembership(activeSpaceId, session, project.id, member.id, action, { revision: member.revision, ...(next ? { preset: next } : {}) }));
            const isBot = member.principal_type === "bot", self = !isBot && member.principal_id === me;
            return <div key={member.id} className="lp-bx-line">
              <span><strong>{isBot ? botName(member.principal_id) : personName(member.principal_id)}</strong> · {isBot ? presetName(member.accepted_preset) : member.role}
                {member.status === "pending" && " · invited"}{member.owner_offered_at && " · offered ownership"}</span>
              <span>
                {isBot && manages && <select aria-label={`Access for ${botName(member.principal_id)}`} disabled={busy}
                  value={member.requested_preset ?? "read_only"} onChange={(event) => change("preset", event.target.value as SharedPreset)}>
                  {PRESETS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>}
                {!isBot && mine?.role === "owner" && member.role !== "owner" && member.status === "active" && !member.owner_offered_at && button("Offer ownership", () => change("offer-ownership"))}
                {self && member.owner_offered_at && button("Accept ownership", () => change("accept-ownership"))}
                {member.role !== "owner" && (manages || self || (isBot && ownsBot(member.principal_id))) && button(self ? "Leave" : "Remove", () => change("remove"))}
              </span>
            </div>;
          })}
          {manages && <form className="lp-bx-line" onSubmit={(event) => {
            event.preventDefault();
            const [type, id] = [invitee.slice(0, invitee.indexOf(":")) as "human" | "bot", invitee.slice(invitee.indexOf(":") + 1)];
            if (!id) return;
            void act(async () => {
              await inviteToSharedProject(activeSpaceId, session, project.id, { principal_type: type, principal_id: id, ...(type === "bot" ? { preset } : {}) });
              setInvitee("");
            });
          }}>
            <select aria-label="Who to invite" value={invitee} onChange={(event) => setInvitee(event.target.value)}>
              <option value="">Invite…</option>
              <optgroup label="People">{people.filter((person) => !live("human", person.end_user_id)).map((person) =>
                <option key={person.end_user_id} value={`human:${person.end_user_id}`}>{personName(person.end_user_id)}</option>)}</optgroup>
              <optgroup label="Bots">{bots.filter((bot) => !live("bot", bot.id)).map((bot) =>
                <option key={bot.id} value={`bot:${bot.id}`}>{bot.name}</option>)}</optgroup>
            </select>
            {invitee.startsWith("bot:") && <select aria-label="Bot access" value={preset} onChange={(event) => setPreset(event.target.value as SharedPreset)}>
              {PRESETS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>}
            <button type="submit" className="lp-bx-btn lp-bx-btn-sm" disabled={busy || !invitee}>Invite</button>
          </form>}
        </>}
      </section>)}
      </div>
    </div>
  );
}
