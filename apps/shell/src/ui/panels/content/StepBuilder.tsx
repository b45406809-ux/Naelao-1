"use client";

// For builders: exact steps, one action each, kept with the bot. Saving neither runs nor allows anything.

import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { compileWorkflowPlan, createWorkflowExtensionRelease, type WorkflowPlanStep } from "@naelao/sdk/workflow";
import { runMockWorkflowPlan } from "@naelao/sdk/testing";
import { canonicalExtensionManifestForPublisher, extensionPublisherSigningPayload } from "@naelao/agent-sdk";
import { getProjectExtensionUpdateReceipt, installProjectCanvasExtension, listContainerInstallations, listExtensionPublisherKeys, reviewProjectExtensionUpdate, saveWorkflowPlanDraft } from "@/lib/api";
import { previewExtensionPublisherProvenance } from "@/lib/extension-publisher-provenance";
import { validateWorkflowDraftFields } from "@/lib/workflow-draft-validation";
import { describeWorkflowError } from "@/lib/workflow-error-message";
import { Button, Field, Input, More, Note, Row, Rows, Select, TextArea, useFeedback, useLoad } from "../../kit";
import type { Scope } from "../bots/parts";

interface Step { id: string; operation: string; args: string; mockResponse: string }
const freshStep = (number: number): Step => ({ id: `step-${number}`, operation: "", args: "{}", mockResponse: JSON.stringify({ simulated: true, step: `step-${number}` }, null, 2) });
const slug = (name: string) => name.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 63);

function planOf(steps: Step[]) {
  const list: WorkflowPlanStep[] = steps.map((step) => ({ id: step.id.trim(), operation: step.operation.trim(), args: JSON.parse(step.args) as Record<string, unknown> }));
  const plan = { schemaVersion: "1.0" as const, steps: list };
  return { plan, compiled: compileWorkflowPlan(plan, list.map((step) => step.operation)) };
}

export default function StepBuilder({ spaceId, session, projectId }: Scope & { projectId: string }) {
  const { say } = useFeedback();
  const [name, setName] = React.useState("new-workflow");
  const [steps, setSteps] = React.useState<Step[]>(() => [freshStep(1)]);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [saved, setSaved] = React.useState("");
  const [tried, setTried] = React.useState("");
  const change = (next: Step[]) => { setSteps(next); setSaved(""); setTried(""); setError(""); };
  const edit = (index: number, patch: Partial<Step>) => change(steps.map((step, at) => at === index ? { ...step, ...patch } : step));
  const wrong = validateWorkflowDraftFields(steps);
  const ready = React.useMemo(() => { try { return planOf(steps); } catch { return null; } }, [steps]);
  const save = async () => {
    if (!ready) return;
    setBusy(true); setError("");
    try {
      if (!slug(name)) throw new Error("Give it a name with letters or numbers.");
      const result = await saveWorkflowPlanDraft(spaceId, projectId, session, { path: `workflows/${slug(name)}.ts`, plan: ready.plan });
      setSaved(result.path); say(t("t.saved"));
    } catch (cause) { setError(describeWorkflowError(cause, "It was not saved. Only the bot's owner or an admin can save steps.")); }
    finally { setBusy(false); }
  };
  const tryOut = () => {
    if (!ready) return;
    setError("");
    try {
      const made = steps.filter((step) => step.mockResponse.trim()), size = (text: string) => new TextEncoder().encode(text).byteLength;
      if (made.some((step) => size(step.mockResponse) > 16_384) || made.reduce((sum, step) => sum + size(step.mockResponse), 0) > 65_536) throw new Error("The pretend answers are too long. Keep each under 16 KB and all of them under 64 KB.");
      const run = runMockWorkflowPlan({ plan: ready.plan, allowedCapabilities: ready.plan.steps.map((step) => step.operation), responses: Object.fromEntries(made.map((step) => [step.id, JSON.parse(step.mockResponse) as unknown])) });
      setTried(JSON.stringify({ result: run.result, profile: run.profile }, null, 2));
    } catch (cause) { setTried(""); setError(describeWorkflowError(cause, "The steps do not fit together yet.")); }
  };
  const next = () => { let number = 1; while (steps.some((step) => step.id === `step-${number}`)) number++; return freshStep(number); };
  return (
    <div className="n-stack">
      <p className="n-lead">Each step calls one action with exact values. Saving does not run it or allow anything new.</p>
      <Field label="Name"><Input value={name} maxLength={63} onChange={(event) => { setName(event.target.value); setSaved(""); }} /></Field>
      {steps.map((step, index) => (
        <fieldset key={index} className="n-box n-stack" style={{ margin: 0 }}>
          <div className="n-line"><strong>Step {index + 1}</strong>{steps.length > 1 && <Button className="n-push" size="small" onClick={() => change(steps.filter((_, at) => at !== index))}>Remove</Button>}</div>
          <Field label="Action"><Input value={step.operation} maxLength={96} placeholder="documents.summarize" onChange={(event) => edit(index, { operation: event.target.value })} /></Field>
          <Field label="Values (JSON)" hint={wrong[step.id]?.args ? "This is not a valid JSON object." : undefined}><TextArea rows={3} spellCheck={false} aria-invalid={Boolean(wrong[step.id]?.args)} value={step.args} onChange={(event) => edit(index, { args: event.target.value })} /></Field>
          <More title="Step name and pretend answer">
            <Field label="Step name"><Input value={step.id} maxLength={48} onChange={(event) => edit(index, { id: event.target.value })} /></Field>
            <Field label="Pretend answer (JSON)" hint={wrong[step.id]?.mockResponse ? "This is not valid JSON." : "Used only when you try it out."}><TextArea rows={3} spellCheck={false} aria-invalid={Boolean(wrong[step.id]?.mockResponse)} value={step.mockResponse} onChange={(event) => edit(index, { mockResponse: event.target.value })} /></Field>
          </More>
        </fieldset>
      ))}
      <p className="n-grey n-small">Use an earlier answer with <code>{'{"$workflowRef":"step-1#/result/key"}'}</code>.</p>
      <div className="n-line">
        <Button icon="plus" disabled={steps.length >= 64} onClick={() => change([...steps, next()])}>Add a step</Button>
        <Button tone="line" disabled={!ready || Object.values(wrong).some((one) => one.mockResponse)} onClick={tryOut}>Try it out</Button>
        <Button tone="dark" busy={busy} disabled={!ready} onClick={() => void save()}>Save</Button>
      </div>
      {!ready && <p className="n-grey n-small">Give every step its own name and an action to go on.</p>}
      {error && <Note tone="bad">{error}</Note>}
      {saved && <Note tone="good">Saved in the bot&apos;s files as {saved}. It does not run by itself yet.</Note>}
      {tried && <><Note tone="good">The steps fit together. Nothing was sent and no credits were used.</Note><pre className="n-pre">{tried}</pre></>}
      {ready && <More title="Pack it as an add-on"><Pack spaceId={spaceId} session={session} projectId={projectId} plan={ready.plan} /></More>}
    </div>
  );
}

/** A signed add-on that holds only these steps. The key that signs it never comes here. */
function Pack({ spaceId, session, projectId, plan }: Scope & { projectId: string; plan: ReturnType<typeof planOf>["plan"] }) {
  const { confirm, say } = useFeedback();
  const keys = useLoad(async () => (await listExtensionPublisherKeys(spaceId, session)).publishers.filter((key) => key.status === "active"), [spaceId]);
  const [id, setId] = React.useState("ext_workflow_plan");
  const [version, setVersion] = React.useState("1.0.0");
  const [instance, setInstance] = React.useState("workflow_bot");
  const [keyId, setKeyId] = React.useState("");
  const [signature, setSignature] = React.useState("");
  const [update, setUpdate] = React.useState(false);
  const release = React.useMemo(() => {
    try {
      if (!/^[a-z][a-z0-9_-]{1,63}$/.test(id) || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version) || !/^[a-z][a-z0-9_-]{1,31}$/.test(instance)) return null;
      const made = createWorkflowExtensionRelease({ extensionId: id, version, plan, allowedCapabilities: plan.steps.map((step) => step.operation) });
      const artifacts = { [made.artifactPath]: made.source }, manifestJson = canonicalExtensionManifestForPublisher(made.manifest);
      return { manifest: made.manifest, artifacts, manifestJson, payload: extensionPublisherSigningPayload(manifestJson, artifacts) };
    } catch { return null; }
  }, [id, version, instance, plan]);
  // A signature belongs to one exact release.
  React.useEffect(() => setSignature(""), [release]);
  const print = useLoad(async () => release ? await previewExtensionPublisherProvenance(release.manifestJson, JSON.stringify(release.artifacts)) : null, [release]);
  const install = async () => {
    if (!release) return;
    let token: string | undefined, request: string | undefined;
    if (update) {
      const now = (await listContainerInstallations(spaceId, session, projectId, true)).installations.find((item) => item.instance.extension_id === id && item.instance.scope === "PROJECT_BOUND" && (item.instance.instance_key ?? "default") === instance)?.instance;
      if (!now?.instance_id || now.status !== "disabled" || !now.generation || !now.release_version || !now.manifest_sha256) throw new Error("Pause the add-on that is installed now, wait until its work is done, then try again.");
      const review = await reviewProjectExtensionUpdate(spaceId, projectId, now.instance_id, { candidateVersion: version, expectedGeneration: now.generation, expectedCurrentVersion: now.release_version, expectedManifestSha256: now.manifest_sha256 }, session);
      if (!review.apply_supported || !review.update_review_token || (review.update_review_expires_at ?? 0) <= Date.now()) throw new Error("This update needs the owner to look at it separately.");
      token = review.update_review_token; request = review.update_review_request_id;
    }
    const result = await installProjectCanvasExtension(spaceId, projectId, session, release.manifest, release.artifacts, update, instance, { key_id: keyId, signature: signature.trim() }, false, false, token);
    if (!result.installed) throw new Error(describeWorkflowError(result.message ?? result.error_code, "It was not installed."));
    const receipt = request && result.installationId ? await getProjectExtensionUpdateReceipt(spaceId, projectId, result.installationId, request, session) : null;
    say(receipt ? t("t.updatedTo", { version, status: receipt.status }) : t("t.installed", { id, version }));
  };
  return (
    <div className="n-stack">
      <p className="n-lead">This makes an add-on with these steps only. It opens no channel and allows nothing new.</p>
      <div className="n-grid"><Field label="Add-on name"><Input value={id} maxLength={64} onChange={(event) => setId(event.target.value)} /></Field><Field label="Version"><Input value={version} maxLength={64} onChange={(event) => setVersion(event.target.value)} /></Field><Field label="Copy name" hint="Lets one bot hold several copies."><Input value={instance} maxLength={32} onChange={(event) => setInstance(event.target.value)} /></Field></div>
      {!release ? <Note tone="warn">Use small letters for the names, and a version like 1.0.0.</Note> : <>
        <Rows label="What it may call">{[...new Set(plan.steps.map((step) => step.operation))].map((one) => <Row key={one} title={<code>{one}</code>} />)}</Rows>
        <More title="Text to sign"><p className="n-lead">Sign this outside Naelao with <code>signExtensionPublisherRelease</code> from <code>@naelao/agent-sdk</code>. Your private key stays with you.</p><pre className="n-pre" style={{ maxHeight: 260, overflow: "auto" }}>{typeof release.payload === "string" ? release.payload : JSON.stringify(release.payload, null, 2)}</pre>{print.data && <p className="n-grey n-small">Fingerprint <code style={{ overflowWrap: "anywhere" }}>{print.data.signingPayloadSha256}</code></p>}</More>
        <Field label="Signed with" hint={keys.error ?? (keys.data?.length === 0 ? "No key is trusted yet. An admin adds one under Discover, Add-ons, Makers you trust." : undefined)}><Select value={keyId} onChange={(event) => setKeyId(event.target.value)}><option value="">Choose a key</option>{keys.data?.map((key) => <option key={key.key_id} value={key.key_id}>{key.key_id}</option>)}</Select></Field>
        <Field label="Signature"><Input value={signature} onChange={(event) => setSignature(event.target.value)} /></Field>
        <label className="n-line"><input type="checkbox" checked={update} onChange={(event) => setUpdate(event.target.checked)} />This replaces an older version</label>
        <div><Button tone="line" disabled={!keyId || !signature.trim() || !print.data} onClick={() => confirm({ title: `${update ? "Update" : "Install"} ${id} ${version}?`, text: `The bot can then run these ${plan.steps.length} steps. Every action still follows the bot's own rules and limits.`, yes: update ? "Update" : "Install", run: install })}>{update ? "Update" : "Install"}</Button></div>
      </>}
    </div>
  );
}
