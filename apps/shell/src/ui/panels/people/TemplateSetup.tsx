"use client";

// The last step of making a Space from a template: what it adds, the questions it asks, then one yes.

import * as React from "react";
import {
  activateSpaceTemplate, getProjectMainRuntimeProfile, getSpaceTemplateSetupDraft, importSpaceSharedExtension, installSpaceSharedExtension, previewSpaceSharedExtensionImport, previewSpaceSharedExtensionInstall,
  previewSpaceTemplateActivation, saveProjectMainRuntimeProfile, saveSpaceTemplateSetupDraft, type SessionCredentials, type SpaceSharedExtensionImportReview, type SpaceSharedExtensionInstallReview, type SpaceSummary, type SpaceTemplateActivationPreview, type SpaceTemplateActivationResult, type SpaceTemplateSetupValues,
} from "@/lib/api";
import { recoverTemplateRuntimeProfile } from "@/lib/template-runtime-recovery";
import { safeTemplateProjectIds } from "@/lib/template-installation-review";
import { Button, Failed, IconButton, Loading, More, Note, PanelHead, Pill, Row, Rows, Select, Switch, useLoad } from "../../kit";
import { count, names } from "../work/format";
import { TemplateFields } from "./TemplateFields";
import { Problem, useAct } from "./parts";
import { folderGrants, missing, startValues } from "./template-logic";
import { plainName, said } from "./words";

type Need = SpaceTemplateActivationPreview["dependencies"][number];
const label = (id: string) => plainName(id);

export function TemplateSetup({ space, blueprintId, spaces, session, onBack, onReady }: { space: { id: string; name: string }; blueprintId: string; spaces: SpaceSummary[]; session: SessionCredentials; onBack: () => void; onReady: (projectIds: string[]) => void }) {
  const { busy, error, act } = useAct();
  const view = useLoad(async () => {
    const [preview, draft] = await Promise.all([previewSpaceTemplateActivation(space.id, blueprintId, session), getSpaceTemplateSetupDraft(space.id, blueprintId, session).catch(() => null)]);
    return { preview, draft };
  }, [space.id, blueprintId]);
  const [values, setValues] = React.useState<SpaceTemplateSetupValues | null>(null), [parts, setParts] = React.useState<Record<string, string>>({}), [folders, setFolders] = React.useState<Record<string, Record<string, string>>>({});
  const [knowledge, setKnowledge] = React.useState<Record<string, Record<string, string[]>>>({}), [seen, setSeen] = React.useState(false), [notes, setNotes] = React.useState({ everyone: false, single: false });
  const [done, setDone] = React.useState<{ projects: string[]; computers: NonNullable<SpaceTemplateActivationResult["runtimeProfiles"]>["applied"]; ruleKept: boolean } | null>(null);
  const preview = view.data?.preview, draft = view.data?.draft, groups = preview?.setup_fields ?? [];
  React.useEffect(() => { if (preview) setValues((now) => startValues(preview.setup_fields, now ?? (draft?.binding_matches ? draft.values : undefined))); }, [preview, draft]);
  const head = <PanelHead title={<span className="n-line" style={{ marginInlineStart: -8, flexWrap: "nowrap" }}><IconButton icon="back" label="Back to Spaces" onClick={onBack} />{done ? `${space.name} is ready` : `Set up ${space.name}`}</span>} />;
  if (view.error && !preview) return <>{head}<Failed onRetry={() => void view.reload()}>The template did not load. {view.error}</Failed></>;
  if (!preview || !values) return <>{head}<Loading /></>;

  if (done) return (
    <>{head}
      <div className="n-stack" style={{ marginTop: 12 }}>
        <p className="n-lead">The bots are in place. Next, connect the apps they need.</p>
        {done.ruleKept ? <Note tone="warn">One suggestion of the template was not used: the rule for shared notes. You can set it under Shared notes.</Note> : null}
        {done.computers.length ? <Rows label="Their computers">{done.computers.map((item) => <Row key={item.project_id} title={item.project_label} sub={item.status === "applied" ? "Ready" : "The size could not be set"}>{item.status === "applied" ? <Pill tone="green">Ready</Pill>
          : <Button size="small" tone="line" busy={busy === item.project_id} onClick={() => void act(item.project_id, async () => {
            const fixed = await recoverTemplateRuntimeProfile(item, async (id) => { const now = await getProjectMainRuntimeProfile(space.id, id, session); return { profile: now.profile, imageProfileId: now.imageProfileId, version: now.version }; }, (id, input) => saveProjectMainRuntimeProfile(space.id, id, session, input));
            if (fixed.status === "retry_required") throw new Error("It still could not be set. Wait a minute, then try again.");
            setDone((now) => now && { ...now, computers: now.computers.map((other) => other === item ? { ...other, status: "applied" } : other) });
          })}>Try again</Button>}</Row>)}</Rows> : null}
        <Problem>{error}</Problem>
        <div><Button tone="dark" size="big" onClick={() => onReady(done.projects)}>Open {space.name}</Button></div>
      </div></>);

  const needs = preview.dependencies, asks = preview.extension_requirements, mustSee = asks.knowledge.length + asks.actions.length > 0;
  const external = asks.knowledge.filter((item) => item.access === "owner_published_external"), open = missing(groups, values), roles = preview.subspace_roles ?? [], options = preview.subspace_mapping_options ?? [];
  const noteDefaults = preview.coordination_defaults, canEveryone = noteDefaults?.memberFactsEnabled !== undefined && preview.coordination_policy_current?.revision === 0 && !(noteDefaults.memberFactsEnabled === false && preview.coordination_policy_current.active_member_facts > 0);
  const single = noteDefaults?.singletonCapabilityKeys, canSingle = Boolean(single?.length) && preview.coordination_singleton_policy_current?.revision === 0;
  const later = [...preview.setup_credentials.map((item) => ({ key: item.name, title: plainName(item.name), sub: item.description, must: item.required })), ...preview.extension_connections.map((item) => ({ key: item.extension_id + item.connection_id, title: plainName(item.provider), sub: item.purpose, must: item.required }))];
  const paid = preview.cost_estimate.known_one_time_costs.filter((item) => item.amount_cents > 0);
  const usage = preview.cost_estimate.expected_monthly_usage;
  const save = () => act("save", async () => { await saveSpaceTemplateSetupDraft(space.id, blueprintId, session, values, draft?.revision ?? 0, Boolean(draft?.exists && !draft.binding_matches)); await view.reload(); }, "Saved. You can finish later.");
  const activate = () => act("activate", async () => {
    const result = await activateSpaceTemplate(space.id, blueprintId, session, folderGrants(needs, folders), values, notes.everyone, mustSee && seen, notes.single, knowledge, parts);
    const projects = safeTemplateProjectIds(result.projectIds), rule = result.coordinationSingletonPolicyApplication?.status;
    setDone({ projects, computers: result.runtimeProfiles?.applied ?? [], ruleKept: rule === "active_duplicates" || rule === "retry_in_settings" });
  });
  const pickKnowledge = (project: string, extension: string, id: string, on: boolean) => setKnowledge((now) => {
    const list = new Set(now[project]?.[extension] ?? []);
    if (on) list.add(id); else list.delete(id);
    const own = { ...now[project], [extension]: [...list].sort() };
    if (!list.size) delete own[extension];
    const next = { ...now, [project]: own };
    if (!Object.keys(own).length) delete next[project];
    return next;
  });

  return (
    <>{head}
      <form className="n-stack" style={{ marginTop: 12 }} onSubmit={(event) => { event.preventDefault(); if (preview.ready && !open.length && (!mustSee || seen)) void activate(); }}>
        <p className="n-lead">{preview.projects.length ? `You get ${names(preview.projects.map((item) => item.project_name))}.` : "Nothing is added until you say so."} {paid.length ? `The template costs $${(paid.reduce((sum, item) => sum + item.amount_cents, 0) / 100).toFixed(2)}${paid.every((item) => item.already_paid) ? ", already paid" : ""}.` : ""}</p>
        {usage ? <p className="n-grey">{usage.basis === "template_author_assumption" ? "Its maker expects" : "You expect"} about {count(usage.conversations, "conversation")} a month, with {count(usage.interactions_per_conversation, "message")} each. That is a guess, so the cost isn&apos;t known yet. Your plan and its model stay as they are.</p> : null}
        {draft?.exists && !draft.binding_matches ? <Note>The template changed since you saved your answers, so please check them again.</Note> : null}
        <TemplateFields groups={groups} values={values} onChange={setValues} />
        {roles.length ? <Rows label="Parts of the Space it works with">{roles.map((role) => <Row key={role.key} title={role.name} sub={role.description}><Select aria-label={`Part for ${role.name}`} value={parts[role.key] ?? ""} onChange={(event) => setParts((now) => { const next = { ...now }; if (event.target.value) next[role.key] = event.target.value; else delete next[role.key]; return next; })}><option value="">Leave this out</option>{options.map((option) => <option key={option.id} value={option.id} disabled={Object.entries(parts).some(([key, id]) => id === option.id && key !== role.key)}>{option.name}</option>)}</Select></Row>)}</Rows> : null}
        {needs.length ? <Rows label="Add-ons it needs">{needs.map((need) => <Addon key={need.extension_id} need={need} spaceId={space.id} spaces={spaces} session={session} picked={folders[need.extension_id] ?? {}} onPick={(path, access) => setFolders((now) => ({ ...now, [need.extension_id]: { ...now[need.extension_id], [path]: access } }))} onChanged={view.reload} />)}</Rows> : null}
        {later.length ? <Rows label="To connect afterwards">{later.map((item) => <Row key={item.key} title={item.title} sub={item.sub}>{item.must ? <Pill>Needed</Pill> : null}</Row>)}</Rows> : null}
        {preview.runtime_requirements.some((item) => item.status === "unavailable") || preview.runtime_profiles?.some((item) => item.status !== "selected") ? <Note tone="warn">Some bots can&apos;t get the computer this template asks for on your plan. They still work, with a smaller one or none.</Note> : null}
        {canEveryone || canSingle ? <Rows label="Suggested by the template">
          {canEveryone ? <Row title={noteDefaults?.memberFactsEnabled ? "Let admins write notes everyone can see" : "Keep shared notes for admins only"} sub="You can change this later under Shared notes"><Switch label="Use the suggestion for shared notes" on={notes.everyone} onChange={(everyone) => setNotes((now) => ({ ...now, everyone }))} /></Row> : null}
          {canSingle ? <Row title="Only one shared note of each of these kinds" sub={names(single!.map(plainName))}><Switch label="Use the rule for single notes" on={notes.single} onChange={(on) => setNotes((now) => ({ ...now, single: on }))} /></Row> : null}</Rows> : null}
        {preview.business_roles.length || preview.assistant_channel_defaults ? <More title="Good to know">
          {preview.business_roles.length ? <p className="n-grey">It describes these jobs: {names(preview.business_roles.map((role) => said(role.name, plainName(role.id))))}. You can give people one under Members. A job gives nobody extra access.</p> : null}
          {preview.assistant_channel_defaults ? <p className="n-grey">It also has its own idea of which channels bots use. No number, address or account is set up or paid for by this step.</p> : null}</More> : null}
        {mustSee ? <Rows label="What its add-ons want to use">
          {asks.actions.map((item) => <Row key={`${item.extension_id}${item.primitive_id}${item.resource}${item.action}`} title={item.purpose} sub={`${label(item.extension_id)}: ${plainName(item.action).toLowerCase()} ${plainName(item.resource).toLowerCase()}`}>{item.status === "unavailable" ? <Pill tone="orange">Not available</Pill> : null}</Row>)}
          {asks.knowledge.filter((item) => item.access !== "owner_published_external").map((item) => <Row key={item.extension_id + item.knowledge_id} title={item.purpose} sub={`${label(item.extension_id)}, for people in this Space`} />)}
          {external.map((item) => preview.projects.map((project) => <Row key={item.extension_id + item.knowledge_id + project.project_id} title={item.purpose} sub={`Let ${project.project_name} use this knowledge. You publish it afterwards.`}><Switch label={`${item.purpose} for ${project.project_name}`} on={knowledge[project.project_id]?.[item.extension_id]?.includes(item.knowledge_id) ?? false} onChange={(on) => pickKnowledge(project.project_id, item.extension_id, item.knowledge_id, on)} /></Row>))}
          <Row title="I have read this list"><Switch label="I have read this list" on={seen} onChange={setSeen} /></Row></Rows> : null}
        {!preview.ready ? <Note tone="warn"><strong>Not ready yet.</strong> {needs.some((need) => need.status !== "installed" && need.status !== "installable") ? "Some add-ons are missing. Get them above, then check again." : "Something this template needs is missing. Check again in a minute, or ask its maker."}</Note> : null}
        <Problem>{error}</Problem>
        <div className="n-line"><Button type="submit" tone="dark" size="big" busy={busy === "activate"} disabled={!preview.ready || open.length > 0 || (mustSee && !seen)}>Set it up</Button>
          {groups.length ? <Button size="big" busy={busy === "save"} onClick={() => void save()}>Finish later</Button> : null}<Button size="big" busy={view.loading} onClick={() => void view.reload()}>Check again</Button></div>
      </form></>);
}

const STATE: Record<Need["status"], string> = { installed: "Ready", installable: "Added with the template", unavailable: "Not in this Space yet", version_unpinned: "Its version is not fixed", disabled: "Switched off", not_active: "Not switched on", version_mismatch: "Another version is here. Update it in its own settings first" };
const FOLDER: Record<string, string> = { KEEP: "As it is now", NONE: "Can't open it", READ: "Can read it", READ_WRITE: "Can read and change it" };

function Addon({ need, spaceId, spaces, session, picked, onPick, onChanged }: { need: Need; spaceId: string; spaces: SpaceSummary[]; session: SessionCredentials; picked: Record<string, string>; onPick: (path: string, access: string) => void; onChanged: () => Promise<void> }) {
  const { busy, error, act } = useAct();
  const [from, setFrom] = React.useState(""), [copy, setCopy] = React.useState<SpaceSharedExtensionImportReview | null>(null), [add, setAdd] = React.useState<SpaceSharedExtensionInstallReview | null>(null);
  const id = need.extension_id, version = need.required_version, sources = spaces.filter((space) => space.id !== spaceId && space.membership_status === "active" && space.space_status === "active" && space.role !== "member");
  const reviewCopy = () => act("copy", async () => {
    const review = await previewSpaceSharedExtensionImport(spaceId, from, id, version!, session, need.required_digest), root = review.packages.find((item) => item.extension_id === id);
    // The copy must be the very release the template names, signed by its maker.
    if (review.source_space_id !== from || review.destination_space_id !== spaceId || review.version !== version || root?.version !== version || root?.publisher_signature_verified !== true || (need.required_digest && root.manifest_sha256 !== need.required_digest)) throw new Error("That Space doesn't have the exact version this template needs.");
    setCopy(review);
  });
  const reviewAdd = async () => {
    const review = await previewSpaceSharedExtensionInstall(spaceId, id, session, version!, []);
    if (review.space_id !== spaceId || review.extension_id !== id || review.version !== version || (need.required_digest && review.requested_package.manifest_sha256 !== need.required_digest)) throw new Error("The copy here is not the version this template needs.");
    setAdd(review);
  };
  return (
    <div style={{ paddingBottom: need.status === "unavailable" || need.summary?.shared_filesystem.length ? 12 : 0 }}>
      <Row title={label(id)} sub={version ? `Version ${version}. ${STATE[need.status]}` : STATE[need.status]}>{need.status === "installed" ? <Pill tone="green">Ready</Pill> : need.status === "installable" ? null : <Pill tone="orange">Missing</Pill>}</Row>
      {need.summary ? <More title={<span className="n-grey n-small" style={{ fontWeight: 400 }}>What it can do</span>}>
        <p className="n-grey">{[need.summary.primitives.length ? `Brings ${names(need.summary.primitives.map((item) => plainName(item.id).toLowerCase()))}` : "", need.summary.permissions.length ? `Asks for ${names(need.summary.permissions.map((item) => plainName(item).toLowerCase()))}` : "", need.summary.background_jobs.length ? `Works by itself: ${names(need.summary.background_jobs.map((job) => plainName(job.id).toLowerCase()))}` : "", need.summary.commands.length ? `Commands: ${names(need.summary.commands)}` : ""].filter(Boolean).join(". ") || "It asks for nothing special"}.</p></More> : null}
      {need.summary?.shared_filesystem.map((folder) => <Row key={folder.path} title={folder.path} sub="Folder it would like to use"><Select aria-label={`Access to ${folder.path} for ${label(id)}`} value={picked[folder.path] ?? (need.status === "installed" ? "KEEP" : "NONE")} onChange={(event) => onPick(folder.path, event.target.value)}>
        {["KEEP", "NONE", "READ", "READ_WRITE"].filter((access) => (access !== "KEEP" || need.status === "installed") && (access !== "READ_WRITE" || folder.access === "READ_WRITE")).map((access) => <option key={access} value={access}>{FOLDER[access]}</option>)}</Select></Row>)}
      {need.status === "unavailable" && version ? <div className="n-stack" style={{ gap: 8 }}>
        {add ? <><p>{add.ready_to_install ? `It asks for: ${[...add.requested_package.permissions, ...add.dependency_packages.flatMap((item) => item.permissions)].map((item) => plainName(item).toLowerCase()).join(", ") || "nothing special"}. It gets no folders now.` : `It can't be added yet. ${add.unavailable_dependencies.length ? `It needs ${names(add.unavailable_dependencies.map((item) => label(item.extension_id)))} first.` : ""}`}</p>
          {add.ready_to_install && add.review_token ? <div><Button size="small" tone="dark" busy={busy === "add"} onClick={() => void act("add", async () => {
            // The preview tells whether it worked, even when the answer to the request got lost.
            try { await installSpaceSharedExtension(spaceId, id, session, [], version, add.review_token!); } finally { setAdd(null); await onChanged(); }
          }, `${label(id)} was added`)}>Add it here</Button></div> : null}</>
          : copy ? <><p>From {spaces.find((space) => space.id === copy.source_space_id)?.name ?? "your other Space"}: {names(copy.packages.map((item) => `${label(item.extension_id)} ${item.version}`))}. Checked and signed by the maker.</p><div><Button size="small" tone="dark" busy={busy === "import"} onClick={() => void act("import", async () => { if (copy.expires_at <= Date.now()) { setCopy(null); throw new Error("This took a while, so please check it again."); } await importSpaceSharedExtension(spaceId, copy, session); setCopy(null); await reviewAdd(); })}>Copy it here</Button></div></>
            : <div className="n-line">{sources.length ? <><Select aria-label={`Space to copy ${label(id)} from`} value={from} onChange={(event) => setFrom(event.target.value)} style={{ flex: "1 1 160px", width: "auto" }}><option value="">Copy from another Space</option>{sources.map((space) => <option key={space.id} value={space.id}>{space.name}</option>)}</Select><Button size="small" tone="line" busy={busy === "copy"} disabled={!from} onClick={() => void reviewCopy()}>Look</Button></> : null}<Button size="small" busy={busy === "look"} onClick={() => void act("look", reviewAdd)}>It is already here</Button></div>}
        <Problem>{error}</Problem></div> : null}
    </div>
  );
}
