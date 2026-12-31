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
import { t } from "@/lib/i18n/screens/panels-a";

type Tab = "you" | "bots" | "addons" | "workflows" | "skills" | "spaces";
const TABS = [{ value: "you", label: "panelsA.discover.forYou" }, { value: "bots", label: "panelsA.bots" }, { value: "addons", label: "panelsA.discover.addons" }, { value: "workflows", label: "panelsA.discover.workflows" }, { value: "skills", label: "panelsA.discover.skills" }, { value: "spaces", label: "panelsA.discover.spaces" }] as const;
const OLD: Record<string, Tab> = { agents: "bots", workers: "bots", bots: "bots", extensions: "addons", addons: "addons", workflows: "workflows", skills: "skills", spaces: "spaces", templates: "spaces" };
interface Shelf { apps: SpaceSharedExtensionApp[]; addons: SpaceSharedExtensionCatalogEntry[]; workflows: WorkflowTemplate[]; skills: DirectorySkill[] | null; templates: SpaceTemplateListing[]; lost: string[] }

const perRun = ({ credits, max_run_credits: most }: WorkflowTemplate) =>
  credits.per_run === null ? most > 0 ? t("panelsA.discover.upTo", { count: most }) : "" : credits.measured ? t("panelsA.discover.here", { count: credits.per_run }) : most > 0 ? t("panelsA.discover.aboutMost", { count: credits.per_run, most }) : t("panelsA.discover.about", { count: credits.per_run });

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
      or(t("panelsA.discover.yourAddons"), listSpaceSharedExtensionApps(spaceId, session).then((answer) => answer.apps), []), or(t("panelsA.discover.addons"), listSpaceSharedExtensionCatalog(spaceId, session).then((answer) => answer.extensions), []),
      or(t("panelsA.discover.workflows"), listWorkflowTemplates(spaceId, session), []), or(t("panelsA.discover.skills"), getSkillsDirectory(spaceId, session), null), or(t("panelsA.discover.templates"), listSpaceTemplates(session), []),
    ]);
    if (lost.length === 5) throw new Error(t("panelsA.discover.notLoaded"));
    return { apps, addons, workflows, skills: library?.skills ?? null, templates, lost };
  }, [spaceId, session]);
  const [adding, setAdding] = React.useState<WorkflowTemplate | null>(null);
  const install = useInstall({ spaceId, session, known: data?.addons ?? [], onDone: reload });

  const app = data?.apps.find((item) => item.app_id === openId) ?? data?.apps.find((item) => item.installation_id === openId);
  if (small) return <><PanelHead title={t("panelsA.discover.title")} />{error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading /> : <SoftLines>
    {interleave(data.workflows.filter((item) => !item.added_job_ids.length).map((item) => item.name), data.templates.map((item) => item.name), data.addons.filter((item) => !data.apps.some((one) => one.extension_id === item.id)).map((item) => item.name)).slice(0, 4).map((name) => <SoftLine key={name} onOpen={() => openPanel("discover")}>{name}</SoftLine>)}
  </SoftLines>}</>;
  if (app) return <Addon key={`${app.installation_id}${app.status}${app.release_version}`} app={app} spaceId={spaceId} session={session} onChange={reload} onBack={() => setOpenId(null)} />;

  const q = query.trim();
  const flow = (item: WorkflowTemplate) => <WorkflowCard key={item.id} item={item} onAdd={() => setAdding(item)} />;
  const addon = (item: SpaceSharedExtensionCatalogEntry) => {
    const ask: AddonAsk = { id: item.id, name: item.name, version: item.version, folders: item.requested_shared_filesystem };
    return <Card key={item.id} title={item.name} text={item.requested_shared_filesystem.length ? t("panelsA.discover.wants", { list: item.requested_shared_filesystem.map(folderWord).join(", ") }) : t("panelsA.discover.noFolders")} note={item.version ? t("panelsA.discover.version", { version: item.version, maker: item.publisher_id ?? t("panelsA.discover.checkedMaker") }) : t("panelsA.discover.byNaelao")}>
      {admin && <Button tone="line" busy={install.busy === item.id} aria-label={t("panelsA.discover.addNamed", { name: item.name })} onClick={() => install.start(ask)}>{t("panelsA.add")}</Button>}</Card>;
  };
  const skill = (item: DirectorySkill) => <Card key={item.name} title={skillName(item.name)} text={item.description} note={t("panelsA.discover.skill")}>
    {item.installed ? <span className="n-small n-grey">{t("panelsA.discover.added")}</span> : admin && <Button tone="line" busy={busy === item.name} aria-label={t("panelsA.discover.addNamed", { name: skillName(item.name) })} onClick={() => void act(item.name, async () => { await inheritSkills(spaceId, session, [item.name]); await reload(); }, t("panelsA.discover.skillAdded"))}>{t("panelsA.add")}</Button>}</Card>;
  const template = (item: SpaceTemplateListing) => <Card key={item.id} title={item.name} text={item.description} note={item.price_cents ? t("panelsA.discover.templateNotSold", { author: item.author_name, price: templatePrice(item) }) : t("panelsA.discover.templateFree", { author: item.author_name })}>
    {item.price_cents === 0 && <Button tone="line" aria-label={t("panelsA.discover.useNamed", { name: item.name })} onClick={() => go(`spaces?template=${encodeURIComponent(item.id)}`)}>{t("panelsA.discover.useIt")}</Button>}</Card>;

  const list = () => {
    if (!data) return null;
    const fit = (item: WorkflowTemplate) => fitBotFor(item.suits_roles, bots) ? 0 : 1;
    const flows = data.workflows.filter((item) => found(q, item.name, item.description, ...item.suits_roles)).sort((a, b) => fit(a) - fit(b));
    const have = new Set(data.apps.map((item) => item.extension_id));
    const addons = data.addons.filter((item) => !have.has(item.id) && found(q, item.name, item.id)), skills = (data.skills ?? []).filter((item) => found(q, skillName(item.name), item.description, item.domain));
    const templates = data.templates.filter((item) => found(q, item.name, item.description, item.author_name)), apps = data.apps.filter((item) => found(q, item.name, item.extension_id));
    const none = (title: string, text: string) => <Empty title={q ? t("panelsA.discover.nothingFor", { query: q }) : title}>{q ? <Button onClick={() => { draft(`I'm looking for ${q}. `); showChat(); }}>{t("panelsA.discover.askFor")}</Button> : <span>{text}</span>}</Empty>;
    if (tab === "you") {
      const fresh = flows.filter((item) => !item.added_job_ids.length), lead = q ? undefined : fresh[0];
      const cards = interleave(fresh.filter((item) => item !== lead).map(flow), templates.map(template), addons.map(addon), skills.filter((item) => !item.installed).map(skill));
      return <>
        {lead && <Lead item={lead} onAdd={() => setAdding(lead)} />}
        {cards.length ? <Cards>{cards}</Cards> : !lead && none(t("panelsA.discover.allTitle"), t("panelsA.discover.allText"))}
        {!q && <Installed apps={apps} onOpen={setOpenId} />}
      </>;
    }
    if (tab === "bots") {
      const mine = bots.filter((bot) => found(q, bot.name, bot.description));
      return <>
        <div className="n-line"><Button tone="dark" onClick={() => go("agents/new")}>{t("panelsA.discover.hireBot")}</Button><Button tone="line" onClick={() => openPanel("skills")}>{t("panelsA.discover.seeHelpers")}</Button></div>
        {!q && <Starters more />}
        {mine.length ? <Rows label={t("panelsA.discover.yourBots")}>{mine.map((bot) => <Row key={bot.id} lead={<Face bot={bot} />} title={bot.name} sub={bot.description ?? undefined} onOpen={() => go(`bots/${bot.id}`)} />)}</Rows> : none(t("panelsA.discover.noBots"), t("panelsA.discover.noBotsText"))}
      </>;
    }
    if (tab === "addons") return <>
      <Installed apps={apps} onOpen={setOpenId} />
      {addons.length ? <Cards>{addons.map(addon)}</Cards> : !apps.length && none(t("panelsA.discover.noAddons"), t("panelsA.discover.noAddonsText"))}
      {!admin && <p className="n-small n-grey">{t("panelsA.discover.adminAdds")}</p>}
      {!q && <div>
        <Later title={t("panelsA.discover.oneBotAddons")}><BotAddons spaceId={spaceId} session={session} /></Later>
        {admin && <More title={t("panelsA.discover.bringOver")} open={asked.has("import")}><p className="n-grey">{t("panelsA.discover.bringText")}</p><BringOver spaceId={spaceId} session={session} known={data.addons} onDone={reload} /></More>}
        {admin && <Later title={t("panelsA.discover.makers")}><Makers spaceId={spaceId} session={session} /></Later>}
      </div>}
    </>;
    if (tab === "workflows") return <>
      {flows.length ? <Cards>{flows.map(flow)}</Cards> : none(t("panelsA.discover.noFlows"), t("panelsA.discover.noFlowsText"))}
      <Rows><Row title={t("panelsA.discover.makeOwn")} sub={t("panelsA.discover.makeOwnSub")}><Button tone="line" onClick={() => openPanel("workflows")}>{t("panelsA.discover.openWorkflows")}</Button></Row></Rows>
    </>;
    if (tab === "skills") return skills.length ? <Cards>{skills.map(skill)}</Cards> : none(t("panelsA.discover.noSkills"), t("panelsA.discover.noSkillsText"));
    return <>{templates.length ? <Cards>{templates.map(template)}</Cards> : none(t("panelsA.discover.noTemplates"), t("panelsA.discover.noTemplatesText"))}<Rows><Row title={space?.name ?? t("panelsA.discover.yourSpaces")} sub={t("panelsA.discover.spacesSub")}><Button tone="line" onClick={() => openPanel("spaces")}>{t("panelsA.discover.openSpaces")}</Button></Row></Rows></>;
  };
  return (
    <div className="n-stack">
      <PanelHead title={t("panelsA.discover.title")}><Segment<Tab> label={t("panelsA.show")} value={tab} options={TABS.map((item) => ({ value: item.value, label: t(item.label) }))} onChange={setTab} /></PanelHead>
      <SearchField value={query} onChange={setQuery} placeholder={t("panelsA.discover.search")} />
      {(problem || install.error) && <Note tone="bad">{problem || install.error}</Note>}
      {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading rows={5} /> : <>
        {data.lost.length > 0 && <Failed onRetry={() => void reload()}>{t("panelsA.discover.lost", { names: data.lost.join(t("panelsA.and")) })}</Failed>}
        {list()}
      </>}
      {install.dialog}
      {adding && <AddWorkflow item={adding} spaceId={spaceId} session={session} onClose={() => setAdding(null)} onDone={reload} />}
    </div>
  );
}

function Installed({ apps, onOpen }: { apps: readonly SpaceSharedExtensionApp[]; onOpen: (id: string) => void }) {
  if (!apps.length) return null;
  return <Rows label={t("panelsA.discover.addedHere")}>{apps.map((app) => { const state = addonState(app); return <Row key={`${app.installation_id}${app.app_id}`} title={app.name} sub={t("panelsA.discover.addedOn", { date: shortDate(app.installed_at) })} onOpen={() => onOpen(app.app_id)}><span className="n-small n-grey">{state === "on" ? t("panelsA.on") : state === "paused" ? t("panelsA.discover.paused") : t("panelsA.discover.stoppedState")}</span></Row>; })}</Rows>;
}

type FlowProps = { item: WorkflowTemplate; onAdd: () => void };
const needs = (item: WorkflowTemplate) => item.required_apps.filter((app) => !app.connected).map((app) => skillName(app.key));
const flowNote = (item: WorkflowTemplate) => {
  const missing = needs(item);
  return [cap(whenWords(item.cron_expression)), perRun(item), missing.length > 0 && t("panelsA.discover.connectFirst", { apps: missing.join(t("panelsA.and")) })].filter(Boolean).join(", ");
};

function WorkflowCard({ item, onAdd }: FlowProps) {
  const { bots, go } = useShell();
  const added = item.added_job_ids[0];
  return <Card title={item.name} text={item.description} note={flowNote(item)}>
    {added ? <Button onClick={() => go(`workflows/${added}`)}>{t("panelsA.open")}</Button> : <Button tone="line" aria-label={t("panelsA.discover.addNamed", { name: item.name })} onClick={() => bots.length ? onAdd() : go("agents/new")}>{bots.length ? t("panelsA.add") : t("panelsA.discover.hireFirst")}</Button>}
  </Card>;
}

/** The one thing worth a look now: the ready workflow that suits the crew best. */
function Lead({ item, onAdd }: FlowProps) {
  const { bots, go } = useShell();
  return (
    <section aria-label={t("panelsA.discover.picked")} className="n-stack" style={{ gap: 12, padding: 24, borderRadius: 22, background: "rgba(var(--c-orange), .1)" }}>
      <h2 style={{ margin: 0, fontSize: 24 }}>{item.name}</h2>
      <p style={{ maxWidth: 460 }}>{item.description}</p>
      <span className="n-small n-grey">{flowNote(item)}</span>
      <span><Button tone="dark" onClick={() => bots.length ? onAdd() : go("agents/new")}>{bots.length ? t("panelsA.discover.addThis") : t("panelsA.discover.hireFirst")}</Button></span>
    </section>
  );
}

/** It runs by itself and uses credits from then on, so the person picks the bot and says yes. */
function AddWorkflow({ item, spaceId, session, onClose, onDone }: Pick<PanelProps, "spaceId" | "session"> & { item: WorkflowTemplate; onClose: () => void; onDone: () => Promise<void> }) {
  const { bots, go } = useShell();
  const { busy, error, act } = useAct();
  const [botId, setBotId] = React.useState(() => fitBotFor(item.suits_roles, bots)?.bot.id ?? bots[0]?.id ?? "");
  const missing = needs(item);
  const add = () => act("add", async () => { await addWorkflowTemplate(spaceId, session, { workflow_template_id: item.id, project_id: botId }); onClose(); await onDone(); }, t("panelsA.discover.isAdded", { name: item.name }));
  return (
    <Dialog title={t("panelsA.discover.addQ", { name: item.name })} onClose={onClose}>
      <div className="n-stack">
        <Field label={t("panelsA.discover.whichBot")}><Select value={botId} onChange={(event) => setBotId(event.target.value)}>{bots.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}</Select></Field>
        <p>{t("panelsA.discover.runs", { when: whenWords(item.cron_expression), cost: perRun(item) || t("panelsA.discover.eachTime") })} {item.approved_actions.includes("notify.owner") ? t("panelsA.discover.mayMessage") : ""}</p>
        {missing.length > 0 && <Note tone="warn"><span className="n-line">{t("panelsA.discover.needsApps", { apps: missing.join(t("panelsA.and")) })}<Button size="small" tone="line" onClick={() => go("connectors")}>{t("panelsA.connect")}</Button></span></Note>}
        {error && <Note tone="bad">{error}</Note>}
        <div className="n-dialog-end"><Button onClick={onClose}>{t("panelsA.notNow")}</Button><Button tone="dark" busy={Boolean(busy)} disabled={!botId} onClick={() => void add()}>{t("panelsA.discover.addIt")}</Button></div>
      </div>
    </Dialog>
  );
}
