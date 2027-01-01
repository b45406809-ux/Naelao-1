"use client";

// The last step of making a Space from a template: what it adds, the questions it asks, then one yes.

import { t } from "@/lib/i18n/screens/people";
import * as React from "react";
import {
  activateSpaceTemplate, getProjectMainRuntimeProfile, getSpaceTemplateSetupDraft, importSpaceSharedExtension, installSpaceSharedExtension, previewSpaceSharedExtensionImport, previewSpaceSharedExtensionInstall,
  previewSpaceTemplateActivation, saveProjectMainRuntimeProfile, saveSpaceTemplateSetupDraft, type SessionCredentials, type SpaceSharedExtensionImportReview, type SpaceSharedExtensionInstallReview, type SpaceSummary, type SpaceTemplateActivationPreview, type SpaceTemplateActivationResult, type SpaceTemplateSetupValues,
} from "@/lib/api";
import { recoverTemplateRuntimeProfile } from "@/lib/template-runtime-recovery";
import { safeTemplateProjectIds } from "@/lib/template-installation-review";
import { Button, Failed, IconButton, Loading, More, Note, PanelHead, Pill, Row, Rows, Select, Switch, useLoad } from "../../kit";
import { names } from "../work/format";
import { dateLocale } from "@/lib/i18n/translator";
import { TemplateFields } from "./TemplateFields";
import { Problem, useAct } from "./parts";
import { folderGrants, missing, startValues } from "./template-logic";
import { plainName, said } from "./words";

type Need = SpaceTemplateActivationPreview["dependencies"][number];
const label = (id: string) => plainName(id);

export function TemplateSetup({ space, blueprintId, spaces, session, onBack, onReady }: { space: { id: string; name: string }; blueprintId: string; spaces: SpaceSummary[]; session: SessionCredentials; onBack: () => void; onReady: (projectIds: string[]) => void }) {
  const { busy, error, act } = useAct();
  const view = useLoad(async () => {
    const preview = await previewSpaceTemplateActivation(space.id, blueprintId, session);
    // Only a template with questions can have saved answers; asking for a built-in one is refused.
    const draft = preview.setup_fields.length ? await getSpaceTemplateSetupDraft(space.id, blueprintId, session).catch(() => null) : null;
    return { preview, draft };
  }, [space.id, blueprintId]);
  const [values, setValues] = React.useState<SpaceTemplateSetupValues | null>(null), [parts, setParts] = React.useState<Record<string, string>>({}), [folders, setFolders] = React.useState<Record<string, Record<string, string>>>({});
  const [knowledge, setKnowledge] = React.useState<Record<string, Record<string, string[]>>>({}), [seen, setSeen] = React.useState(false), [notes, setNotes] = React.useState({ everyone: false, single: false });
  const [done, setDone] = React.useState<{ projects: string[]; computers: NonNullable<SpaceTemplateActivationResult["runtimeProfiles"]>["applied"]; ruleKept: boolean } | null>(null);
  const preview = view.data?.preview, draft = view.data?.draft, groups = preview?.setup_fields ?? [];
  React.useEffect(() => { if (preview) setValues((now) => startValues(preview.setup_fields, now ?? (draft?.binding_matches ? draft.values : undefined))); }, [preview, draft]);
  const head = <PanelHead title={<span className="n-line" style={{ marginInlineStart: -8, flexWrap: "nowrap" }}><IconButton icon="back" label={t("people.set.backToSpaces")} onClick={onBack} />{done ? t("people.set.isReady", { name: space.name }) : t("people.set.setUp", { name: space.name })}</span>} />;
  if (view.error && !preview) return <>{head}<Failed onRetry={() => void view.reload()}>{t("people.set.failed")} {view.error}</Failed></>;
  if (!preview || !values) return <>{head}<Loading /></>;

  if (done) return (
    <>{head}
      <div className="n-stack" style={{ marginTop: 12 }}>
        <p className="n-lead">{t("people.set.botsIn")}</p>
        {done.ruleKept ? <Note tone="warn">{t("people.set.ruleNotUsed")}</Note> : null}
        {done.computers.length ? <Rows label={t("people.set.computers")}>{done.computers.map((item) => <Row key={item.project_id} title={item.project_label} sub={item.status === "applied" ? t("people.ready") : t("people.set.sizeFailed")}>{item.status === "applied" ? <Pill tone="green">{t("people.ready")}</Pill>
          : <Button size="small" tone="line" busy={busy === item.project_id} onClick={() => void act(item.project_id, async () => {
            const fixed = await recoverTemplateRuntimeProfile(item, async (id) => { const now = await getProjectMainRuntimeProfile(space.id, id, session); return { profile: now.profile, imageProfileId: now.imageProfileId, version: now.version }; }, (id, input) => saveProjectMainRuntimeProfile(space.id, id, session, input));
            if (fixed.status === "retry_required") throw new Error(t("people.set.stillNot"));
            setDone((now) => now && { ...now, computers: now.computers.map((other) => other === item ? { ...other, status: "applied" } : other) });
          })}>{t("people.tryAgain")}</Button>}</Row>)}</Rows> : null}
        <Problem>{error}</Problem>
        <div><Button tone="dark" size="big" onClick={() => onReady(done.projects)}>{t("people.set.openName", { name: space.name })}</Button></div>
      </div></>);

  const needs = preview.dependencies, asks = preview.extension_requirements, mustSee = asks.knowledge.length + asks.actions.length > 0;
  const external = asks.knowledge.filter((item) => item.access === "owner_published_external"), open = missing(groups, values), roles = preview.subspace_roles ?? [], options = preview.subspace_mapping_options ?? [];
  const noteDefaults = preview.coordination_defaults, canEveryone = noteDefaults?.memberFactsEnabled !== undefined && preview.coordination_policy_current?.revision === 0 && !(noteDefaults.memberFactsEnabled === false && preview.coordination_policy_current.active_member_facts > 0);
  const single = noteDefaults?.singletonCapabilityKeys, canSingle = Boolean(single?.length) && preview.coordination_singleton_policy_current?.revision === 0;
  const later = [...preview.setup_credentials.map((item) => ({ key: item.name, title: plainName(item.name), sub: item.description, must: item.required })), ...preview.extension_connections.map((item) => ({ key: item.extension_id + item.connection_id, title: plainName(item.provider), sub: item.purpose, must: item.required }))];
  const paid = preview.cost_estimate.known_one_time_costs.filter((item) => item.amount_cents > 0);
  const usage = preview.cost_estimate.expected_monthly_usage;
  const save = () => act("save", async () => { await saveSpaceTemplateSetupDraft(space.id, blueprintId, session, values, draft?.revision ?? 0, Boolean(draft?.exists && !draft.binding_matches)); await view.reload(); }, t("people.set.saved"));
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
        <p className="n-lead">{preview.projects.length ? t("people.set.youGet", { names: names(preview.projects.map((item) => item.project_name)) }) : t("people.set.nothingAdded")} {paid.length ? t(paid.every((item) => item.already_paid) ? "people.set.costsPaid" : "people.set.costs", { amount: (paid.reduce((sum, item) => sum + item.amount_cents, 0) / 100).toFixed(2) }) : ""}</p>
        {usage ? <p className="n-grey">{t(usage.basis === "template_author_assumption" ? "people.set.usageMaker" : "people.set.usageYou", { conversations: t("people.set.conversations", { count: usage.conversations, n: usage.conversations.toLocaleString(dateLocale()) }), messages: t("people.set.messages", { count: usage.interactions_per_conversation, n: usage.interactions_per_conversation.toLocaleString(dateLocale()) }) })}</p> : null}
        {draft?.exists && !draft.binding_matches ? <Note>{t("people.set.templateChanged")}</Note> : null}
        <TemplateFields groups={groups} values={values} onChange={setValues} />
        {roles.length ? <Rows label={t("people.set.parts")}>{roles.map((role) => <Row key={role.key} title={role.name} sub={role.description}><Select aria-label={t("people.set.partFor", { name: role.name })} value={parts[role.key] ?? ""} onChange={(event) => setParts((now) => { const next = { ...now }; if (event.target.value) next[role.key] = event.target.value; else delete next[role.key]; return next; })}><option value="">{t("people.set.leaveOut")}</option>{options.map((option) => <option key={option.id} value={option.id} disabled={Object.entries(parts).some(([key, id]) => id === option.id && key !== role.key)}>{option.name}</option>)}</Select></Row>)}</Rows> : null}
        {needs.length ? <Rows label={t("people.set.addons")}>{needs.map((need) => <Addon key={need.extension_id} need={need} spaceId={space.id} spaces={spaces} session={session} picked={folders[need.extension_id] ?? {}} onPick={(path, access) => setFolders((now) => ({ ...now, [need.extension_id]: { ...now[need.extension_id], [path]: access } }))} onChanged={view.reload} />)}</Rows> : null}
        {later.length ? <Rows label={t("people.set.afterwards")}>{later.map((item) => <Row key={item.key} title={item.title} sub={item.sub}>{item.must ? <Pill>{t("people.set.needed")}</Pill> : null}</Row>)}</Rows> : null}
        {preview.runtime_requirements.some((item) => item.status === "unavailable") || preview.runtime_profiles?.some((item) => item.status !== "selected") ? <Note tone="warn">{t("people.set.smallerComputer")}</Note> : null}
        {canEveryone || canSingle ? <Rows label={t("people.set.suggested")}>
          {canEveryone ? <Row title={noteDefaults?.memberFactsEnabled ? t("people.set.letAdmins") : t("people.set.keepAdmins")} sub={t("people.set.changeLater")}><Switch label={t("people.set.useNotesSuggestion")} on={notes.everyone} onChange={(everyone) => setNotes((now) => ({ ...now, everyone }))} /></Row> : null}
          {canSingle ? <Row title={t("people.set.onlyOne")} sub={names(single!.map(plainName))}><Switch label={t("people.set.useSingle")} on={notes.single} onChange={(on) => setNotes((now) => ({ ...now, single: on }))} /></Row> : null}</Rows> : null}
        {preview.business_roles.length || preview.assistant_channel_defaults ? <More title={t("people.set.goodToKnow")}>
          {preview.business_roles.length ? <p className="n-grey">{t("people.set.jobs", { list: names(preview.business_roles.map((role) => said(role.name, plainName(role.id)))) })}</p> : null}
          {preview.assistant_channel_defaults ? <p className="n-grey">{t("people.set.channelsIdea")}</p> : null}</More> : null}
        {mustSee ? <Rows label={t("people.set.wantsToUse")}>
          {asks.actions.map((item) => <Row key={`${item.extension_id}${item.primitive_id}${item.resource}${item.action}`} title={item.purpose} sub={`${label(item.extension_id)}: ${plainName(item.action).toLowerCase()} ${plainName(item.resource).toLowerCase()}`}>{item.status === "unavailable" ? <Pill tone="orange">{t("people.set.notAvailable")}</Pill> : null}</Row>)}
          {asks.knowledge.filter((item) => item.access !== "owner_published_external").map((item) => <Row key={item.extension_id + item.knowledge_id} title={item.purpose} sub={t("people.set.forPeople", { name: label(item.extension_id) })} />)}
          {external.map((item) => preview.projects.map((project) => <Row key={item.extension_id + item.knowledge_id + project.project_id} title={item.purpose} sub={t("people.set.letUse", { name: project.project_name })}><Switch label={t("people.set.purposeFor", { purpose: item.purpose, name: project.project_name })} on={knowledge[project.project_id]?.[item.extension_id]?.includes(item.knowledge_id) ?? false} onChange={(on) => pickKnowledge(project.project_id, item.extension_id, item.knowledge_id, on)} /></Row>))}
          <Row title={t("people.set.haveRead")}><Switch label={t("people.set.haveRead")} on={seen} onChange={setSeen} /></Row></Rows> : null}
        {!preview.ready ? <Note tone="warn"><strong>{t("people.set.notReady")}</strong> {needs.some((need) => need.status !== "installed" && need.status !== "installable") ? t("people.set.addonsMissing") : t("people.set.somethingMissing")}</Note> : null}
        <Problem>{error}</Problem>
        <div className="n-line"><Button type="submit" tone="dark" size="big" busy={busy === "activate"} disabled={!preview.ready || open.length > 0 || (mustSee && !seen)}>{t("people.set.setItUp")}</Button>
          {groups.length ? <Button size="big" busy={busy === "save"} onClick={() => void save()}>{t("people.set.finishLater")}</Button> : null}<Button size="big" busy={view.loading} onClick={() => void view.reload()}>{t("people.set.checkAgain")}</Button></div>
      </form></>);
}

const STATE = { installed: "people.set.installed", installable: "people.set.installable", unavailable: "people.set.unavailable", version_unpinned: "people.set.unpinned", disabled: "people.set.disabled", not_active: "people.set.notActive", version_mismatch: "people.set.mismatch" } as const satisfies Record<Need["status"], string>;
const FOLDER = { KEEP: "people.set.keep", NONE: "people.set.cantOpen", READ: "people.set.canRead", READ_WRITE: "people.set.canChange" } as const;

function Addon({ need, spaceId, spaces, session, picked, onPick, onChanged }: { need: Need; spaceId: string; spaces: SpaceSummary[]; session: SessionCredentials; picked: Record<string, string>; onPick: (path: string, access: string) => void; onChanged: () => Promise<void> }) {
  const { busy, error, act } = useAct();
  const [from, setFrom] = React.useState(""), [copy, setCopy] = React.useState<SpaceSharedExtensionImportReview | null>(null), [add, setAdd] = React.useState<SpaceSharedExtensionInstallReview | null>(null);
  const id = need.extension_id, version = need.required_version, sources = spaces.filter((space) => space.id !== spaceId && space.membership_status === "active" && space.space_status === "active" && space.role !== "member");
  const reviewCopy = () => act("copy", async () => {
    const review = await previewSpaceSharedExtensionImport(spaceId, from, id, version!, session, need.required_digest), root = review.packages.find((item) => item.extension_id === id);
    // The copy must be the very release the template names, signed by its maker.
    if (review.source_space_id !== from || review.destination_space_id !== spaceId || review.version !== version || root?.version !== version || root?.publisher_signature_verified !== true || (need.required_digest && root.manifest_sha256 !== need.required_digest)) throw new Error(t("people.set.notExact"));
    setCopy(review);
  });
  const reviewAdd = async () => {
    const review = await previewSpaceSharedExtensionInstall(spaceId, id, session, version!, []);
    if (review.space_id !== spaceId || review.extension_id !== id || review.version !== version || (need.required_digest && review.requested_package.manifest_sha256 !== need.required_digest)) throw new Error(t("people.set.notNeededVersion"));
    setAdd(review);
  };
  return (
    <div style={{ paddingBottom: need.status === "unavailable" || need.summary?.shared_filesystem.length ? 12 : 0 }}>
      <Row title={label(id)} sub={version ? t("people.set.version", { version, state: t(STATE[need.status]) }) : t(STATE[need.status])}>{need.status === "installed" ? <Pill tone="green">{t("people.ready")}</Pill> : need.status === "installable" ? null : <Pill tone="orange">{t("people.set.missing")}</Pill>}</Row>
      {need.summary ? <More title={<span className="n-grey n-small" style={{ fontWeight: 400 }}>{t("people.set.canDo")}</span>}>
        <p className="n-grey">{[need.summary.primitives.length ? t("people.set.brings", { list: names(need.summary.primitives.map((item) => plainName(item.id).toLowerCase())) }) : "", need.summary.permissions.length ? t("people.set.asksFor", { list: names(need.summary.permissions.map((item) => plainName(item).toLowerCase())) }) : "", need.summary.background_jobs.length ? t("people.set.worksByItself", { list: names(need.summary.background_jobs.map((job) => plainName(job.id).toLowerCase())) }) : "", need.summary.commands.length ? t("people.set.commands", { list: names(need.summary.commands) }) : ""].filter(Boolean).join(". ") || t("people.set.nothingSpecial")}.</p></More> : null}
      {need.summary?.shared_filesystem.map((folder) => <Row key={folder.path} title={folder.path} sub={t("people.set.folderSub")}><Select aria-label={t("people.set.accessTo", { path: folder.path, name: label(id) })} value={picked[folder.path] ?? (need.status === "installed" ? "KEEP" : "NONE")} onChange={(event) => onPick(folder.path, event.target.value)}>
        {["KEEP", "NONE", "READ", "READ_WRITE"].filter((access) => (access !== "KEEP" || need.status === "installed") && (access !== "READ_WRITE" || folder.access === "READ_WRITE")).map((access) => <option key={access} value={access}>{t(FOLDER[access as keyof typeof FOLDER])}</option>)}</Select></Row>)}
      {need.status === "unavailable" && version ? <div className="n-stack" style={{ gap: 8 }}>
        {add ? <><p>{add.ready_to_install ? t("people.set.addAsks", { list: [...add.requested_package.permissions, ...add.dependency_packages.flatMap((item) => item.permissions)].map((item) => plainName(item).toLowerCase()).join(", ") || t("people.set.nothingSpecialShort") }) : `${t("people.set.cantAdd")} ${add.unavailable_dependencies.length ? t("people.set.needsFirst", { list: names(add.unavailable_dependencies.map((item) => label(item.extension_id))) }) : ""}`}</p>
          {add.ready_to_install && add.review_token ? <div><Button size="small" tone="dark" busy={busy === "add"} onClick={() => void act("add", async () => {
            // The preview tells whether it worked, even when the answer to the request got lost.
            try { await installSpaceSharedExtension(spaceId, id, session, [], version, add.review_token!); } finally { setAdd(null); await onChanged(); }
          }, t("people.set.wasAdded", { name: label(id) }))}>{t("people.set.addHere")}</Button></div> : null}</>
          : copy ? <><p>{t("people.set.fromSigned", { space: spaces.find((space) => space.id === copy.source_space_id)?.name ?? t("people.set.otherSpace"), list: names(copy.packages.map((item) => `${label(item.extension_id)} ${item.version}`)) })}</p><div><Button size="small" tone="dark" busy={busy === "import"} onClick={() => void act("import", async () => { if (copy.expires_at <= Date.now()) { setCopy(null); throw new Error(t("people.set.checkStale")); } await importSpaceSharedExtension(spaceId, copy, session); setCopy(null); await reviewAdd(); })}>{t("people.set.copyHere")}</Button></div></>
            : <div className="n-line">{sources.length ? <><Select aria-label={t("people.set.copyFrom", { name: label(id) })} value={from} onChange={(event) => setFrom(event.target.value)} style={{ flex: "1 1 160px", width: "auto" }}><option value="">{t("people.set.copyAnother")}</option>{sources.map((space) => <option key={space.id} value={space.id}>{space.name}</option>)}</Select><Button size="small" tone="line" busy={busy === "copy"} disabled={!from} onClick={() => void reviewCopy()}>{t("people.set.look")}</Button></> : null}<Button size="small" busy={busy === "look"} onClick={() => void act("look", reviewAdd)}>{t("people.set.alreadyHere")}</Button></div>}
        <Problem>{error}</Problem></div> : null}
    </div>
  );
}
