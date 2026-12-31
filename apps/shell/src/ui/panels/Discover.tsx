"use client";

import * as React from "react";
import {
  addWorkflowTemplate, getSkillsDirectory, inheritSkills, listSpaceSharedExtensionApps, listSpaceSharedExtensionCatalog, listSpaceTemplates, listWorkflowTemplates,
  type DirectorySkill, type SpaceSharedExtensionApp, type SpaceSharedExtensionCatalogEntry, type SpaceTemplateListing, type WorkflowTemplate,
} from "@/lib/api";
import { fitBotFor } from "@/lib/workflow-fit";
import { Button, Dialog, Empty, Failed, Field, Loading, More, Note, PanelHead, Row, Rows, SearchField, Segment, Select, useLoad } from "../kit";
import { useSession } from "../shell/SessionContext";
import { useShell } from "../shell/ShellData";
import type { PanelProps } from "./registry";
import { Addon } from "./content/Addon";
import { BringOver, useInstall, type AddonAsk } from "./content/AddonInstall";
import { BotAddons } from "./content/BotAddons";
import { Makers } from "./content/Makers";
import { addonState, folderWord, found, interleave, templatePrice } from "./content/addons";
import { whenWords } from "./content/jobs";
import { useAct, useRights } from "./bots/parts";
import { Later } from "./machines/shared";
import { skillName } from "./bots/logic";
import { Face, SoftLine, SoftLines } from "./work/parts";
import { Starters } from "./work/setup";
import { cap, shortDate } from "./work/format";

type Tab = "you" | "bots" | "addons" | "workflows" | "skills" | "spaces";
const TABS: ReadonlyArray<{ value: Tab; label: string }> = [{ value: "you", label: "For you" }, { value: "bots", label: "Bots" }, { value: "addons", label: "Add-ons" }, { value: "workflows", label: "Workflows" }, { value: "skills", label: "Skills" }, { value: "spaces", label: "Spaces" }];
const OLD: Record<string, Tab> = { agents: "bots", workers: "bots", bots: "bots", extensions: "addons", addons: "addons", workflows: "workflows", skills: "skills", spaces: "spaces", templates: "spaces" };
interface Shelf { apps: SpaceSharedExtensionApp[]; addons: SpaceSharedExtensionCatalogEntry[]; workflows: WorkflowTemplate[]; skills: DirectorySkill[] | null; templates: SpaceTemplateListing[]; lost: string[] }

const perRun = ({ credits, max_run_credits: most }: WorkflowTemplate) =>
  credits.per_run === null ? most > 0 ? `up to ${most} credits a run` : "" : credits.measured ? `${credits.per_run} credits a run here` : `about ${credits.per_run} credits a run${most > 0 ? `, ${most} at most` : ""}`;

function Card({ title, text, note, children }: { title: string; text: string; note?: React.ReactNode; children?: React.ReactNode }) {
  return <article className="n-tilebtn"><span className="n-line" style={{ flexWrap: "nowrap" }}><strong style={{ flex: 1, minWidth: 0 }}>{title}</strong>{children}</span><span>{text}</span>{note && <span className="n-small n-grey">{note}</span>}</article>;
}
const Cards = ({ children }: { children: React.ReactNode }) => <div className="n-grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(260px, 100%), 1fr))" }}>{children}</div>;

export default function Discover({ spaceId, session, small, rest }: PanelProps) {
  const { bots, space, go } = useShell();
  const { openPanel, draft, showChat } = useSession();
  const { admin } = useRights();
  const { busy, error: problem, act } = useAct();
  const [asked] = React.useState(() => new URLSearchParams(window.location.search));
  const [tab, setTab] = React.useState<Tab>(() => asked.has("import") || asked.has("installationId") ? "addons" : OLD[asked.get("tab") ?? rest[0] ?? ""] ?? "you");
  const [openId, setOpenId] = React.useState(asked.get("installationId"));
  const [query, setQuery] = React.useState("");
  const { data, error, reload } = useLoad<Shelf>(async () => {
    const lost: string[] = [];
    // Each list stands alone: one that fails leaves the others on the screen.
    const or = <T,>(name: string, load: Promise<T>, empty: T) => load.catch(() => { lost.push(name); return empty; });
    const [apps, addons, workflows, library, templates] = await Promise.all([
      or("Your add-ons", listSpaceSharedExtensionApps(spaceId, session).then((answer) => answer.apps), []), or("Add-ons", listSpaceSharedExtensionCatalog(spaceId, session).then((answer) => answer.extensions), []),
      or("Workflows", listWorkflowTemplates(spaceId, session), []), or("Skills", getSkillsDirectory(spaceId, session), null), or("Space templates", listSpaceTemplates(session), []),
    ]);
    if (lost.length === 5) throw new Error("Discover did not load. Check your connection and try again.");
    return { apps, addons, workflows, skills: library?.skills ?? null, templates, lost };
  }, [spaceId, session]);
  const [adding, setAdding] = React.useState<WorkflowTemplate | null>(null);
  const install = useInstall({ spaceId, session, known: data?.addons ?? [], onDone: reload });

  const app = data?.apps.find((item) => item.app_id === openId) ?? data?.apps.find((item) => item.installation_id === openId);
  if (small) return <><PanelHead title="Discover" />{error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading /> : <SoftLines>
    {interleave(data.workflows.filter((item) => !item.added_job_ids.length).map((item) => item.name), data.templates.map((item) => item.name), data.addons.filter((item) => !data.apps.some((one) => one.extension_id === item.id)).map((item) => item.name)).slice(0, 4).map((name) => <SoftLine key={name} onOpen={() => openPanel("discover")}>{name}</SoftLine>)}
  </SoftLines>}</>;
  if (app) return <Addon key={`${app.installation_id}${app.status}${app.release_version}`} app={app} spaceId={spaceId} session={session} onChange={reload} onBack={() => setOpenId(null)} />;

  const q = query.trim();
  const flow = (item: WorkflowTemplate) => <WorkflowCard key={item.id} item={item} onAdd={() => setAdding(item)} />;
  const addon = (item: SpaceSharedExtensionCatalogEntry) => {
    const ask: AddonAsk = { id: item.id, name: item.name, version: item.version, folders: item.requested_shared_filesystem };
    return <Card key={item.id} title={item.name} text={item.requested_shared_filesystem.length ? `Wants to ${item.requested_shared_filesystem.map(folderWord).join(", ")}.` : "Asks for no shared folders. Keeps its own data apart."} note={item.version ? `Version ${item.version}, by ${item.publisher_id ?? "a checked maker"}` : "By Naelao"}>
      {admin && <Button tone="line" busy={install.busy === item.id} aria-label={`Add ${item.name}`} onClick={() => install.start(ask)}>Add</Button>}</Card>;
  };
  const skill = (item: DirectorySkill) => <Card key={item.name} title={skillName(item.name)} text={item.description} note="Skill">
    {item.installed ? <span className="n-small n-grey">Added</span> : admin && <Button tone="line" busy={busy === item.name} aria-label={`Add ${skillName(item.name)}`} onClick={() => void act(item.name, async () => { await inheritSkills(spaceId, session, [item.name]); await reload(); }, "Skill added")}>Add</Button>}</Card>;
  const template = (item: SpaceTemplateListing) => <Card key={item.id} title={item.name} text={item.description} note={`Space template by ${item.author_name}. ${item.price_cents ? `${templatePrice(item)}, not sold here yet` : "Free"}`}>
    {item.price_cents === 0 && <Button tone="line" aria-label={`Use ${item.name}`} onClick={() => go(`spaces?template=${encodeURIComponent(item.id)}`)}>Use it</Button>}</Card>;

  const list = () => {
    if (!data) return null;
    const fit = (item: WorkflowTemplate) => fitBotFor(item.suits_roles, bots) ? 0 : 1;
    const flows = data.workflows.filter((item) => found(q, item.name, item.description, ...item.suits_roles)).sort((a, b) => fit(a) - fit(b));
    const have = new Set(data.apps.map((item) => item.extension_id));
    const addons = data.addons.filter((item) => !have.has(item.id) && found(q, item.name, item.id)), skills = (data.skills ?? []).filter((item) => found(q, skillName(item.name), item.description, item.domain));
    const templates = data.templates.filter((item) => found(q, item.name, item.description, item.author_name)), apps = data.apps.filter((item) => found(q, item.name, item.extension_id));
    const none = (title: string, text: string) => <Empty title={q ? `Nothing found for ${q}` : title}>{q ? <Button onClick={() => { draft(`I'm looking for ${q}. `); showChat(); }}>Ask for it</Button> : <span>{text}</span>}</Empty>;
    if (tab === "you") {
      const fresh = flows.filter((item) => !item.added_job_ids.length), lead = q ? undefined : fresh[0];
      const cards = interleave(fresh.filter((item) => item !== lead).map(flow), templates.map(template), addons.map(addon), skills.filter((item) => !item.installed).map(skill));
      return <>
        {lead && <Lead item={lead} onAdd={() => setAdding(lead)} />}
        {cards.length ? <Cards>{cards}</Cards> : !lead && none("You have it all", "New bots, add-ons and workflows show up here.")}
        {!q && <Installed apps={apps} onOpen={setOpenId} />}
      </>;
    }
    if (tab === "bots") {
      const mine = bots.filter((bot) => found(q, bot.name, bot.description));
      return <>
        <div className="n-line"><Button tone="dark" onClick={() => go("agents/new")}>Hire a bot</Button><Button tone="line" onClick={() => openPanel("skills")}>See helpers and skills</Button></div>
        {!q && <Starters more />}
        {mine.length ? <Rows label="Your bots">{mine.map((bot) => <Row key={bot.id} lead={<Face bot={bot} />} title={bot.name} sub={bot.description ?? undefined} onOpen={() => go(`bots/${bot.id}`)} />)}</Rows> : none("No bots yet", "A bot takes one job off your hands and keeps its own chats, files and memory.")}
      </>;
    }
    if (tab === "addons") return <>
      <Installed apps={apps} onOpen={setOpenId} />
      {addons.length ? <Cards>{addons.map(addon)}</Cards> : !apps.length && none("No add-ons yet", "Add-ons that come with a template show up here.")}
      {!admin && <p className="n-small n-grey">An admin can add these.</p>}
      {!q && <div>
        <Later title="Add-ons of one bot"><BotAddons spaceId={spaceId} session={session} /></Later>
        {admin && <More title="Bring one over from another Space" open={asked.has("import")}><p className="n-grey">It copies a checked version. Nothing is switched on by this.</p><BringOver spaceId={spaceId} session={session} known={data.addons} onDone={reload} /></More>}
        {admin && <Later title="Makers you trust"><Makers spaceId={spaceId} session={session} /></Later>}
      </div>}
    </>;
    if (tab === "workflows") return <>
      {flows.length ? <Cards>{flows.map(flow)}</Cards> : none("No ready workflows yet", "You can still write your own in one sentence.")}
      <Rows><Row title="Make your own" sub="One sentence, on a schedule you pick"><Button tone="line" onClick={() => openPanel("workflows")}>Open Workflows</Button></Row></Rows>
    </>;
    if (tab === "skills") return skills.length ? <Cards>{skills.map(skill)}</Cards> : none("No shared skills here", "Skills come with a Space template. A bot also writes its own when you teach it something.");
    return <>{templates.length ? <Cards>{templates.map(template)}</Cards> : none("No templates yet", "Ready-made Spaces with bots and add-ons show up here.")}<Rows><Row title={space?.name ?? "Your Spaces"} sub="People, parts and the templates it uses"><Button tone="line" onClick={() => openPanel("spaces")}>Open Spaces</Button></Row></Rows></>;
  };
  return (
    <div className="n-stack">
      <PanelHead title="Discover"><Segment label="Show" value={tab} options={TABS} onChange={setTab} /></PanelHead>
      <SearchField value={query} onChange={setQuery} placeholder="Search by name or job" />
      {(problem || install.error) && <Note tone="bad">{problem || install.error}</Note>}
      {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading rows={5} /> : <>
        {data.lost.length > 0 && <Failed onRetry={() => void reload()}>{data.lost.join(" and ")} did not load.</Failed>}
        {list()}
      </>}
      {install.dialog}
      {adding && <AddWorkflow item={adding} spaceId={spaceId} session={session} onClose={() => setAdding(null)} onDone={reload} />}
    </div>
  );
}

function Installed({ apps, onOpen }: { apps: readonly SpaceSharedExtensionApp[]; onOpen: (id: string) => void }) {
  if (!apps.length) return null;
  return <Rows label="Added here">{apps.map((app) => { const state = addonState(app); return <Row key={`${app.installation_id}${app.app_id}`} title={app.name} sub={`Added on ${shortDate(app.installed_at)}`} onOpen={() => onOpen(app.app_id)}><span className="n-small n-grey">{state === "on" ? "On" : state === "paused" ? "Paused" : "Stopped"}</span></Row>; })}</Rows>;
}

type FlowProps = { item: WorkflowTemplate; onAdd: () => void };
const needs = (item: WorkflowTemplate) => item.required_apps.filter((app) => !app.connected).map((app) => skillName(app.key));
const flowNote = (item: WorkflowTemplate) => {
  const missing = needs(item);
  return [cap(whenWords(item.cron_expression)), perRun(item), missing.length > 0 && `connect ${missing.join(" and ")} first`].filter(Boolean).join(", ");
};

function WorkflowCard({ item, onAdd }: FlowProps) {
  const { bots, go } = useShell();
  const added = item.added_job_ids[0];
  return <Card title={item.name} text={item.description} note={flowNote(item)}>
    {added ? <Button onClick={() => go(`workflows/${added}`)}>Open</Button> : <Button tone="line" aria-label={`Add ${item.name}`} onClick={() => bots.length ? onAdd() : go("agents/new")}>{bots.length ? "Add" : "Hire a bot first"}</Button>}
  </Card>;
}

/** The one thing worth a look now: the ready workflow that suits the crew best. */
function Lead({ item, onAdd }: FlowProps) {
  const { bots, go } = useShell();
  return (
    <section aria-label="Picked for you" className="n-stack" style={{ gap: 12, padding: 24, borderRadius: 22, background: "rgba(var(--c-orange), .1)" }}>
      <h2 style={{ margin: 0, fontSize: 24 }}>{item.name}</h2>
      <p style={{ maxWidth: 460 }}>{item.description}</p>
      <span className="n-small n-grey">{flowNote(item)}</span>
      <span><Button tone="dark" onClick={() => bots.length ? onAdd() : go("agents/new")}>{bots.length ? "Add this workflow" : "Hire a bot first"}</Button></span>
    </section>
  );
}

/** It runs by itself and uses credits from then on, so the person picks the bot and says yes. */
function AddWorkflow({ item, spaceId, session, onClose, onDone }: Pick<PanelProps, "spaceId" | "session"> & { item: WorkflowTemplate; onClose: () => void; onDone: () => Promise<void> }) {
  const { bots, go } = useShell();
  const { busy, error, act } = useAct();
  const [botId, setBotId] = React.useState(() => fitBotFor(item.suits_roles, bots)?.bot.id ?? bots[0]?.id ?? "");
  const missing = needs(item);
  const add = () => act("add", async () => { await addWorkflowTemplate(spaceId, session, { workflow_template_id: item.id, project_id: botId }); onClose(); await onDone(); }, `${item.name} is added`);
  return (
    <Dialog title={`Add ${item.name}?`} onClose={onClose}>
      <div className="n-stack">
        <Field label="Which bot does it"><Select value={botId} onChange={(event) => setBotId(event.target.value)}>{bots.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}</Select></Field>
        <p>It runs {whenWords(item.cron_expression)} and uses {perRun(item) || "credits each time"}. {item.approved_actions.includes("notify.owner") ? "It may send you a message without asking." : ""}</p>
        {missing.length > 0 && <Note tone="warn"><span className="n-line">It needs {missing.join(" and ")}, which isn&apos;t connected yet.<Button size="small" tone="line" onClick={() => go("connectors")}>Connect</Button></span></Note>}
        {error && <Note tone="bad">{error}</Note>}
        <div className="n-dialog-end"><Button onClick={onClose}>Not now</Button><Button tone="dark" busy={Boolean(busy)} disabled={!botId} onClick={() => void add()}>Add it</Button></div>
      </div>
    </Dialog>
  );
}
