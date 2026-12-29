"use client";

import * as React from "react";
import { createDepartment, createSpace, forkSpaceTemplate, listDepartmentProjects, listDepartments, listSpaceMembers, listSpaceTemplates, retrySpaceProvisioning, setDepartmentLead, type SpaceSummary, type SpaceTemplateListing } from "@/lib/api";
import { useActiveSpace } from "@/lib/active-space-context";
import { roleAtLeast } from "@/lib/roles";
import { Button, Empty, Failed, Field, Input, Loading, Menu, More, Note, PanelHead, Pill, Row, Rows, Segment, Select, radioKeys, useFeedback, useLoad } from "../kit";
import { useShell } from "../shell/ShellData";
import { Decisions } from "./people/Decisions";
import { Notes } from "./people/Notes";
import { Part } from "./people/Part";
import { Problem, SpaceFace, useAct } from "./people/parts";
import { TemplateSetup } from "./people/TemplateSetup";
import { TemplateStatus } from "./people/TemplateStatus";
import type { PanelProps } from "./registry";
import { count, names } from "./work/format";

const ROLE = { owner: "Yours", admin: "You are an admin", member: "You are a member" } as const;
const stateOf = (space: SpaceSummary) => space.space_status === "active" ? "" : space.space_status === "error" ? "Setting it up went wrong" : space.space_status === "suspended" ? "On hold" : "Being set up";
const price = (template: SpaceTemplateListing) => template.price_cents === 0 ? "Free" : `$${(template.price_cents / 100).toFixed(2)}${template.pricing_model && template.pricing_model !== "one_time" ? `, ${template.pricing_model.replace(/_/g, " ")}` : ""}`;

function Map({ spaceId, session }: Pick<PanelProps, "spaceId" | "session">) {
  const { space, bots, go } = useShell();
  const { say } = useFeedback();
  const { busy, error, act } = useAct();
  const [name, setName] = React.useState<string | null>(null);
  const manage = roleAtLeast(space?.role, "admin");
  const { data, error: failed, reload, setData } = useLoad(async () => {
    const [all, people] = await Promise.all([listDepartments(spaceId, session), listSpaceMembers(spaceId, session).catch(() => [])]);
    const live = all.filter((item) => item.status !== "archived" && item.status !== "deleted");
    const parts = await Promise.all(live.filter((item) => item.parent_id === spaceId).map(async (part) => ({ part, bots: await listDepartmentProjects(spaceId, part.id, session).catch(() => null), inside: live.filter((item) => item.parent_id === part.id).length })));
    return { parts, people: people.filter((person) => !person.status || person.status === "active") };
  }, [spaceId]);
  if (failed) return <Failed onRetry={() => void reload()}>The parts of this Space did not load.</Failed>;
  if (!data) return <Loading rows={2} />;
  const nameOf = (id: string | null | undefined) => { const found = data.people.find((person) => person.end_user_id === id); return found ? found.display_name?.trim() || found.email?.trim() || (found.end_user_id === session.endUserId ? "You" : "A member") : null; };
  const lead = async (id: string, next: string | null, undo = true) => {
    const before = data.parts.find((item) => item.part.id === id)?.part.lead_end_user_id ?? null;
    const show = (who: string | null) => setData((now) => now && { ...now, parts: now.parts.map((item) => item.part.id === id ? { ...item, part: { ...item.part, lead_end_user_id: who } } : item) });
    show(next);
    if (await act(id, () => setDepartmentLead(spaceId, id, next, session))) say(next ? "Lead set" : "No lead now", undo ? () => void lead(id, before, false) : undefined); else show(before);
  };
  const box: React.CSSProperties = { display: "flex", alignItems: "center", gap: 10, minWidth: 0 };
  return (
    <div className="n-stack" style={{ gap: 0 }}>
      <div className="n-tilebtn" style={{ ...box, flexDirection: "row", alignSelf: "center", maxWidth: "100%" }}><SpaceFace name={space?.name ?? "S"} /><span style={{ minWidth: 0 }}><strong style={{ overflowWrap: "anywhere" }}>{space?.name}</strong><br /><span className="n-grey n-small">{count(data.people.length, "person", "people")}, {count(bots.filter((bot) => bot.status === "active").length, "bot")}</span></span></div>
      {data.parts.length || manage ? <span aria-hidden="true" style={{ alignSelf: "center", width: 1, height: 18, background: "var(--rule)" }} /> : null}
      {data.parts.length ? <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(190px, 100%), 1fr))", gap: 10, padding: 12, border: "1px dashed var(--rule-2)", borderRadius: 20 }}>{data.parts.map(({ part, bots: here, inside }) => (
        <div key={part.id} className="n-tilebtn" style={{ ...box, flexDirection: "row", position: "relative" }}><SpaceFace name={part.name} size={30} />
          <span style={{ flex: 1, minWidth: 0 }}><button type="button" className="n-row-title" onClick={() => go(`spaces/${spaceId}/departments/${part.id}`)}>{part.name}<span aria-hidden="true" style={{ position: "absolute", inset: 0 }} /></button><br />
            <span className="n-grey n-small">{[nameOf(part.lead_end_user_id) ? `Led by ${nameOf(part.lead_end_user_id)}` : null, here ? count(here.filter((bot) => bot.status === "active").length, "bot") : null, inside ? `${count(inside, "part")} inside` : null].filter(Boolean).join(", ")}</span></span>
          {manage ? <span style={{ position: "relative", zIndex: 1 }}><Menu label={`Lead for ${part.name}`} icon="people" items={[...data.people.filter((person) => person.end_user_id !== part.lead_end_user_id).slice(0, 12).map((person) => ({ label: `${nameOf(person.end_user_id)} leads`, onSelect: () => void lead(part.id, person.end_user_id) })), Boolean(part.lead_end_user_id) && { label: "No lead", onSelect: () => void lead(part.id, null) }]} /></span> : null}</div>))}</div> : null}
      {manage ? name === null ? <Button tone="line" style={{ alignSelf: "center", marginTop: data.parts.length ? 10 : 0 }} onClick={() => setName("")}>Add a part</Button>
        : <form className="n-line" style={{ marginTop: 12 }} onSubmit={(event) => { event.preventDefault(); if (name.trim()) void act("add", async () => { await createDepartment(spaceId, name.trim(), session); setName(null); await reload(); }, `${name.trim()} added`); }}>
          <Input autoFocus aria-label="Name of the part" placeholder="Front office" value={name} onChange={(event) => setName(event.target.value)} style={{ flex: "1 1 160px", width: "auto" }} /><Button type="submit" size="big" tone="dark" busy={busy === "add"} disabled={!name.trim()}>Add</Button><Button size="big" onClick={() => setName(null)}>Cancel</Button></form> : null}
      {manage && !data.parts.length ? <p className="n-grey n-small" style={{ alignSelf: "center", marginTop: 8 }}>Parts split the work, like a front office and field crews.</p> : null}
      <Problem>{error}</Problem>
    </div>
  );
}

function NewSpace({ session, first, onMade }: Pick<PanelProps, "session"> & { first: boolean; onMade: (made: { id: string; name: string; active: boolean }, blueprint: string | null) => void }) {
  const { rootId } = useShell();
  const { busy, error, act } = useAct();
  const asked = React.useRef(typeof window === "undefined" ? "" : new URLSearchParams(window.location.search).get("template") ?? "");
  const [name, setName] = React.useState(""), [pick, setPick] = React.useState(asked.current), [mail, setMail] = React.useState<"" | "none" | "naelao_managed" | "user_connected">(""), [all, setAll] = React.useState(false);
  const { data: templates } = useLoad(() => listSpaceTemplates(session).catch(() => []), []);
  const chosen = templates?.find((item) => item.id === pick), shown = templates?.filter((item, index) => all || index < 4 || item === chosen) ?? [];
  const create = (event: React.FormEvent) => {
    event.preventDefault();
    void act("create", async () => {
      // A template that ships with Naelao needs no licence of its own.
      const blueprint = !chosen ? null : chosen.builtin ? chosen.id : (await forkSpaceTemplate(rootId, chosen.id, session)).space_type_id;
      const made = await createSpace(rootId, session, { name: name.trim(), ...(chosen && !chosen.builtin ? { template_listing_id: chosen.id } : {}), ...(blueprint ? { blueprint_id: blueprint } : {}), ...(blueprint && mail ? { assistant_email_mode: mail } : {}) });
      setName(""); setPick("");
      onMade({ id: made.id, name: made.name, active: made.status === "active" }, blueprint);
    });
  };
  return (
    <form onSubmit={create} className="n-stack">
      <Field label={first ? "What is your business called?" : "Name"}><Input required maxLength={80} placeholder="Harbour Office Cleaning" value={name} onChange={(event) => setName(event.target.value)} /></Field>
      {templates?.length ? <div className="n-line" role="radiogroup" aria-label="Start with" onKeyDown={radioKeys}>{[null, ...shown].map((item) => <button key={item?.id ?? "empty"} type="button" role="radio" aria-checked={(chosen ?? null) === item} tabIndex={(chosen ?? null) === item ? 0 : -1} className="n-chip" onClick={() => setPick(item?.id ?? "")}>{item?.name ?? "Empty"}</button>)}{!all && templates.length > shown.length ? <Button size="small" onClick={() => setAll(true)}>{templates.length - shown.length} more</Button> : null}</div> : null}
      <p className="n-grey">{chosen ? `${chosen.description ? `${chosen.description.replace(/\.?$/, ".")} ` : ""}${price(chosen)}${chosen.author_name ? `, by ${chosen.author_name}` : ""}. You see everything before it is added.` : "Just the Space bot. It asks what you need."}</p>
      {chosen?.requirements?.credentials.length ? <p className="n-grey n-small">You will need: {names(chosen.requirements.credentials.map((item) => item.name))}.</p> : null}
      {chosen?.planGatedFeatures?.length ? <p className="n-grey n-small">Some of it depends on your plan: {names(chosen.planGatedFeatures)}.</p> : null}
      {chosen ? <More title="Email for its bots"><Select aria-label="Email for its bots" value={mail} onChange={(event) => setMail(event.target.value as typeof mail)}><option value="">As the template suggests</option><option value="none">No email address</option><option value="naelao_managed">An address from Naelao</option><option value="user_connected">My own AgentMail account</option></Select><p className="n-grey n-small">Nothing is bought now. For an address from Naelao you see the price first.</p></More> : null}
      <Problem>{error}</Problem>
      <div><Button type="submit" tone="dark" size="big" busy={busy === "create"} disabled={!name.trim()}>Create Space</Button></div>
    </form>
  );
}

export default function Spaces({ spaceId, session, small, rest }: PanelProps) {
  const { spaces, space, switchSpace, reloadSpaces, go, href } = useShell();
  const { setActiveSpace } = useActiveSpace();
  const { say } = useFeedback();
  const { busy, error, act } = useAct();
  const [tab, setTab] = React.useState<"map" | "notes" | "decisions">("map");
  const [setup, setSetup] = React.useState<{ space: { id: string; name: string }; blueprint: string } | null>(null);
  const [wanted, section, partId] = rest, target = wanted ? spaces.find((item) => item.id === wanted) : undefined;
  const others = spaces.filter((item) => item.id !== spaceId && item.membership_status !== "removed"), manage = roleAtLeast(space?.role, "admin");
  const mine = (item: SpaceSummary) => roleAtLeast(item.role, "admin");

  // Links to a Space open it, and may ask for its settings or add-ons next.
  React.useEffect(() => {
    if (small || !target) return;
    if (section === "departments") { if (target.id !== spaceId) setActiveSpace(target.id, target.name); return; }
    const query = new URLSearchParams(window.location.search), next = query.get("next"), addon = query.get("installationId");
    if (target.id !== spaceId) setActiveSpace(target.id, target.name);
    go(next === "settings" ? "settings" : next === "extensions" ? `extensions${addon ? `?installationId=${encodeURIComponent(addon)}` : ""}` : "new");
  }, [small, target, section, spaceId, setActiveSpace, go]);
  const pending = spaces.some((item) => item.space_status !== "active" && item.space_status !== "error" && item.space_status !== "suspended");
  React.useEffect(() => { if (!pending || small) return; const timer = window.setInterval(reloadSpaces, 8000); return () => window.clearInterval(timer); }, [pending, small, reloadSpaces]);

  const spaceRow = (item: SpaceSummary) => {
    const state = stateOf(item);
    return (
      <Row key={item.id} lead={<SpaceFace name={item.name} />} title={item.name} sub={[state, ROLE[item.role]].filter(Boolean).join(". ")}>
        {item.space_status === "error" && mine(item) ? <Button size="small" tone="line" busy={busy === item.id} onClick={() => void act(item.id, async () => { await retrySpaceProvisioning(item.id, session); reloadSpaces(); }, "Trying again. This takes a minute.")}>Try again</Button> : null}
        {item.space_status === "active" && item.pending_blueprint_id && mine(item) && !small ? <Button size="small" tone="dark" onClick={() => setSetup({ space: item, blueprint: item.pending_blueprint_id! })}>Finish setting up</Button> : null}
        {item.id === spaceId ? <Pill tone="green">You are here</Pill> : item.space_status === "active" ? <Button size="small" tone="line" onClick={() => switchSpace(item.id)}>Open</Button> : null}
      </Row>);
  };
  if (small) return <><PanelHead title="Spaces" /><div style={{ marginTop: 8 }}><Rows>{[...spaces].sort((a, b) => Number(b.id === spaceId) - Number(a.id === spaceId)).slice(0, 5).map(spaceRow)}</Rows></div></>;
  if (setup) return <TemplateSetup space={setup.space} blueprintId={setup.blueprint} spaces={spaces} session={session} onBack={() => { setSetup(null); reloadSpaces(); }} onReady={() => { reloadSpaces(); window.location.assign(href(`spaces/${setup.space.id}?next=settings`)); }} />;
  if (target && section === "departments" && partId) return target.id === spaceId ? <Part key={partId} spaceId={spaceId} session={session} partId={partId} /> : <Loading />;

  const made = (next: { id: string; name: string; active: boolean }, blueprint: string | null) => {
    if (next.active && blueprint) { reloadSpaces(); setSetup({ space: next, blueprint }); }
    // A full load, so that every part of the app starts in the new Space.
    else if (next.active) window.location.assign(href(`spaces/${next.id}`));
    else { reloadSpaces(); say(`${next.name} is being set up. This takes a minute.`); }
  };
  return (
    <>
      <PanelHead title="Spaces">{space ? <Segment label="What to see" value={tab} onChange={setTab} options={[{ value: "map", label: "Spaces" }, { value: "notes", label: "Shared notes" }, { value: "decisions", label: "Decisions" }]} /> : null}</PanelHead>
      <div className="n-stack" style={{ marginTop: 14 }}>
        <Problem>{error}</Problem>
        {tab === "notes" && space ? <Notes spaceId={spaceId} session={session} manage={manage} /> : tab === "decisions" && space ? <Decisions spaceId={spaceId} session={session} /> : <>
          {wanted && !target && wanted !== "new" ? <Note tone="warn">That Space isn&apos;t open to you. Ask its owner for an invite.</Note> : null}
          {space?.space_status === "active" ? <Map spaceId={spaceId} session={session} /> : null}
          {space && (space.space_status !== "active" || (space.pending_blueprint_id && manage)) ? <Rows>{spaceRow(space)}</Rows> : null}
          {others.length ? <Rows label={space ? "Your other Spaces" : "Your Spaces"}>{others.map(spaceRow)}</Rows> : null}
          {spaces.length ? <More title="New Space" open={wanted === "new"}><p className="n-grey">A Space is one business. Bots, files and people never cross from one to another by themselves.</p><NewSpace session={session} first={false} onMade={made} /></More>
            : <><Empty title="Make your first Space"><span>A Space holds the bots, files and people of one business.</span></Empty><NewSpace session={session} first onMade={made} /></>}
          {space && manage && space.space_status === "active" ? <LazyMore title="Templates used here"><TemplateStatus spaceId={spaceId} session={session} /></LazyMore> : null}
        </>}
      </div>
    </>
  );
}

/** Loads what is inside only when someone opens it. */
function LazyMore({ title, children }: { title: string; children: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  return <details className="n-details" onToggle={(event) => { if (event.currentTarget.open) setOpen(true); }}><summary>{title}</summary>{open ? <div style={{ paddingBottom: 12 }}>{children}</div> : null}</details>;
}
