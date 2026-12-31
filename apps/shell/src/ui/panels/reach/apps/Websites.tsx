"use client";

import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { createWebsiteConnection, disconnectWebsite, listWebsiteConnections, websiteBrowser, type WebsiteConnection } from "@/lib/api";
import type { BrowserObservation, BrowserScopedAction } from "@naelao/agent-sdk";
import { Button, Dialog, Failed, Field, IconButton, Input, Loading, Menu, More, Note, Row, Rows, Select, useFeedback, useLoad } from "../../../kit";
import { Letter, Problem, useAct, useCall, type Where } from "../common";
import type { AccessBot } from "./Access";
import { fullAddress, hostOf, splitList } from "./apps";
import { actionFor, addStep, type Step } from "./record";

/** Websites without an app: the person signs in once in a safe browser and bots reuse it. */
export function Websites({ spaceId, session, projectId, bots, small }: Where & { bots: AccessBot[]; small: boolean }) {
  const { confirm, say } = useFeedback();
  const { data, error, reload } = useLoad(() => listWebsiteConnections(spaceId, session), [spaceId, session]);
  const [adding, setAdding] = React.useState(false);
  const [open, setOpen] = React.useState<{ site: WebsiteConnection; visit: string } | null>(null);
  if (error) return <Failed onRetry={() => void reload()}>{error}</Failed>;
  if (!data) return <Loading />;
  const sites = data.filter((site) => !projectId || !site.project_id || site.project_id === projectId);
  const signIn = (site: WebsiteConnection) => setOpen({ site, visit: crypto.randomUUID() });
  return (
    <>
      {open && <SafeBrowser key={open.visit} spaceId={spaceId} session={session} site={open.site} visit={open.visit} onClose={() => setOpen(null)} />}
      <p className="n-lead">You sign in once. Bots use it and never see the password.</p>
      <Rows>
        {(small ? sites.slice(0, 4) : sites).map((site) => (
          <Row key={site.id} lead={<Letter name={hostOf(site.start_url)} size={30} />} title={site.name} sub={`${hostOf(site.start_url)}, used by ${site.project_id ? bots.find((bot) => bot.id === site.project_id)?.name ?? "one bot" : "Space bot"}`}>
            <Button tone="line" disabled={Boolean(open)} onClick={() => signIn(site)}>Sign in</Button>
            {!small && <Menu label={`More for ${site.name}`} items={[{ label: "Copy its ID", icon: "copy", onSelect: () => void navigator.clipboard.writeText(site.id).then(() => say(t("t.copied")), () => say(site.id)) },
              { label: "Remove", icon: "trash", bad: true, onSelect: () => confirm({ title: `Remove ${site.name}?`, text: "The saved sign-in is deleted. Bots can no longer use this website for you.", yes: "Remove", red: true, run: async () => { await disconnectWebsite(spaceId, session, site.id); await reload(); say(t("t.isRemoved", { name: site.name })); } }) }]} />}
          </Row>
        ))}
        <Row title="Add a website" sub="You sign in on a safe screen"><Button tone="line" onClick={() => setAdding(true)}>Add</Button></Row>
      </Rows>
      {adding && <AddWebsite spaceId={spaceId} session={session} projectId={projectId} bots={bots} onClose={() => setAdding(false)} onAdded={async (id) => { setAdding(false); const next = await listWebsiteConnections(spaceId, session); await reload(); const site = next.find((item) => item.id === id); if (site) signIn(site); }} />}
    </>
  );
}

function AddWebsite({ spaceId, session, projectId, bots, onClose, onAdded }: Where & { bots: AccessBot[]; onClose: () => void; onAdded: (id: string) => Promise<void> }) {
  const [form, setForm] = React.useState({ address: "", name: "", bot: projectId ?? "", origins: "", paths: "/", only: [] as string[] });
  const { busy, error, act } = useAct();
  const set = (patch: Partial<typeof form>) => setForm((now) => ({ ...now, ...patch }));
  const address = fullAddress(form.address);
  const add = () => act("add", async () => {
    const { id } = await createWebsiteConnection(spaceId, session, { name: form.name.trim() || hostOf(address), start_url: address, ...(form.bot ? { project_id: form.bot } : {}), origins: splitList(form.origins).map(fullAddress), knowledge_path_prefixes: splitList(form.paths), agent_ids: form.only });
    await onAdded(id);
  });
  return (
    <Dialog title="Add a website" onClose={onClose}>
      <form className="n-stack" onSubmit={(event) => { event.preventDefault(); if (address) void add(); }}>
        <Field label="Address of its sign-in page"><Input inputMode="url" placeholder="website.com/login" value={form.address} onChange={(event) => set({ address: event.target.value })} /></Field>
        <Field label="Name"><Input maxLength={100} placeholder={address ? hostOf(address) : "Cleaning supplies"} value={form.name} onChange={(event) => set({ name: event.target.value })} /></Field>
        <Field label="Which bot uses it"><Select value={form.bot} onChange={(event) => set({ bot: event.target.value })}><option value="">Space bot</option>{bots.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}</Select></Field>
        <More title="Limits">
          <Field label="Other addresses it may open" hint="Only ones you trust, for example where the sign-in sends you. Separate them with commas."><Input placeholder="accounts.website.com" value={form.origins} onChange={(event) => set({ origins: event.target.value })} /></Field>
          <Field label="Parts it may read to learn from" hint="/ means the whole website. Or name parts, such as /help, /docs."><Input value={form.paths} onChange={(event) => set({ paths: event.target.value })} /></Field>
          <Field label="Only for these worker IDs" hint="Leave empty for every bot working for you."><Input value={form.only.join(", ")} onChange={(event) => set({ only: event.target.value ? event.target.value.split(",").map((item) => item.trimStart()) : [] })} onBlur={() => set({ only: form.only.map((item) => item.trim()).filter(Boolean) })} /></Field>
        </More>
        <Problem>{error}</Problem>
        <div className="n-dialog-end"><Button size="big" onClick={onClose}>Not now</Button><Button size="big" tone="dark" type="submit" busy={busy !== null} disabled={!form.address.trim()}>Add and sign in</Button></div>
      </form>
    </Dialog>
  );
}

function SafeBrowser({ spaceId, session, site, visit, onClose }: Where & { site: WebsiteConnection; visit: string; onClose: () => void }) {
  const call = useCall({ spaceId, session, projectId: site.project_id ?? undefined });
  const { say } = useFeedback();
  const { busy, error, setError, act } = useAct();
  const [page, setPage] = React.useState<BrowserObservation | null>(null);
  const [image, setImage] = React.useState("");
  const [handle, setHandle] = React.useState("");
  const [value, setValue] = React.useState("");
  const [steps, setSteps] = React.useState<Step[]>([]);
  const [recording, setRecording] = React.useState(false);
  const [jobName, setJobName] = React.useState("");
  const live = React.useRef(true);
  React.useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const picked = page?.elements.find((item) => item.handle === handle);
  const run = (operation: string, action?: BrowserScopedAction) => act(operation, async () => {
    const at = { id: site.id, session_id: visit };
    const { result } = await websiteBrowser(spaceId, session, { ...at, operation, ...(action ? { action } : {}) });
    if (!live.current) return;
    if (recording && action) {
      const next = addStep(steps, action, page?.elements.find((item) => item.handle === action.handle));
      setSteps(next.steps);
      if (next.stop) { setRecording(false); setError("Recording paused. Passwords and codes are never kept as steps."); }
    }
    if (!result) return;
    setPage(result); setHandle(""); setValue("");
    const shot = await websiteBrowser(spaceId, session, { ...at, operation: "see" });
    if (live.current) setImage(shot.image_base64 ? `data:image/png;base64,${shot.image_base64}` : "");
  });
  const runRef = React.useRef(run);
  runRef.current = run;
  React.useEffect(() => { void runRef.current("navigate"); }, []);
  const doThis = (type: BrowserScopedAction["type"], extra: Partial<BrowserScopedAction>) => page && void run("act", { actionId: crypto.randomUUID(), observationRevision: page.revision, type, ...extra });
  const kind = picked && actionFor(picked);
  // Closing saves the sign-in, so a failed close keeps the screen open.
  const done = () => act("close", async () => { await websiteBrowser(spaceId, session, { id: site.id, session_id: visit, operation: "close" }); say(t("t.websiteSignIn", { name: site.name })); onClose(); });
  const save = () => act("save", async () => {
    if (!picked) return;
    await call("learning-draft", { name: jobName.trim(), description: `A job shown on ${hostOf(site.start_url)}`, steps: [...steps, { type: "assert", target: { role: picked.role, name: picked.name } }] }, true);
    setRecording(false); setSteps([]); setJobName(""); say(t("t.draftSkill"));
  });
  return (
    <section className="n-stack" aria-label={`Signing in to ${site.name}`} style={{ marginBottom: 16 }}>
      <div className="n-line"><span className="n-row-text"><strong>{page?.title || site.name}</strong><span className="n-row-sub">{page?.url ?? site.start_url}</span></span>
        <IconButton icon="refresh" label="Refresh the page" disabled={busy !== null} onClick={() => void run("observe")} />
        <Button disabled={busy !== null || !page} onClick={() => doThis("scroll", { y: -600 })}>Up</Button><Button disabled={busy !== null || !page} onClick={() => doThis("scroll", { y: 600 })}>Down</Button>
        <Button tone="dark" busy={busy === "close"} disabled={busy !== null} onClick={() => void done()}>Done</Button></div>
      {image ? <img src={image} alt={`${site.name} right now`} style={{ width: "100%", maxHeight: 460, objectFit: "contain", borderRadius: 18, border: "1px solid var(--line)", opacity: busy ? 0.6 : 1 }} /> : busy ? <Loading rows={2} /> : null}
      {page && (
        <form className="n-line" onSubmit={(event) => { event.preventDefault(); if (picked && kind) { doThis(kind, { handle: picked.handle, ...(kind === "type" ? { text: value } : kind === "select" ? { value } : {}) }); setValue(""); } }}>
          <Select aria-label="Field or button on the page" value={handle} onChange={(event) => { setHandle(event.target.value); setValue(""); }} style={{ flex: "1 1 180px", width: "auto" }}>
            <option value="">Choose a field or button</option>
            {page.elements.filter((item) => item.enabled).map((item) => <option key={item.handle} value={item.handle}>{item.name || "No name"} ({item.role})</option>)}
          </Select>
          {kind && kind !== "click" && <Input type="password" autoComplete="off" aria-label={`What to enter in ${picked!.name || "this field"}`} placeholder="What to enter" value={value} onChange={(event) => setValue(event.target.value)} style={{ flex: "1 1 160px", width: "auto" }} />}
          <Button tone="line" type="submit" busy={busy === "act"} disabled={busy !== null || !picked}>{kind === "click" || !kind ? "Press it" : "Enter it"}</Button>
        </form>
      )}
      <Problem>{error}</Problem>
      <p className="n-small n-grey">Sign in here, then press Done. Enter passwords and codes only on this screen.</p>
      <More title="Teach a job on this website">
        <p className="n-grey">Sign in first. Then record the steps with test details. What you type becomes a blank to fill in later.</p>
        {steps.length === 0 ? <Button tone="line" disabled={!page} onClick={() => { setSteps([{ type: "navigate" }]); setRecording(true); }} style={{ alignSelf: "flex-start" }}>Start recording</Button>
          : <>
            <div className="n-line"><strong>{steps.length === 1 ? "1 step" : `${steps.length} steps`}</strong><Button size="small" tone="line" onClick={() => setRecording(!recording)}>{recording ? "Pause" : "Go on"}</Button><Button size="small" onClick={() => { setRecording(false); setSteps([]); }}>Throw away</Button></div>
            <Note>To finish, choose the field or button above that shows the job is done, name the job and save it.</Note>
            <Field label="Name of the job"><Input placeholder="reorder-supplies" value={jobName} onChange={(event) => setJobName(event.target.value)} /></Field>
            <Button tone="line" busy={busy === "save"} disabled={!picked || !jobName.trim() || busy !== null} onClick={() => void save()} style={{ alignSelf: "flex-start" }}>Save as a draft skill</Button>
          </>}
      </More>
    </section>
  );
}
