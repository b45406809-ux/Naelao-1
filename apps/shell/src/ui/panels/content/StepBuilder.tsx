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
import { t as st } from "@/lib/i18n/screens/content";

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
      if (!slug(name)) throw new Error(st("content.step.needName"));
      const result = await saveWorkflowPlanDraft(spaceId, projectId, session, { path: `workflows/${slug(name)}.ts`, plan: ready.plan });
      setSaved(result.path); say(t("t.saved"));
    } catch (cause) { setError(describeWorkflowError(cause, st("content.step.notSaved"))); }
    finally { setBusy(false); }
  };
  const tryOut = () => {
    if (!ready) return;
    setError("");
    try {
      const made = steps.filter((step) => step.mockResponse.trim()), size = (text: string) => new TextEncoder().encode(text).byteLength;
      if (made.some((step) => size(step.mockResponse) > 16_384) || made.reduce((sum, step) => sum + size(step.mockResponse), 0) > 65_536) throw new Error(st("content.step.tooLong"));
      const run = runMockWorkflowPlan({ plan: ready.plan, allowedCapabilities: ready.plan.steps.map((step) => step.operation), responses: Object.fromEntries(made.map((step) => [step.id, JSON.parse(step.mockResponse) as unknown])) });
      setTried(JSON.stringify({ result: run.result, profile: run.profile }, null, 2));
    } catch (cause) { setTried(""); setError(describeWorkflowError(cause, st("content.step.noFit"))); }
  };
  const next = () => { let number = 1; while (steps.some((step) => step.id === `step-${number}`)) number++; return freshStep(number); };
  return (
    <div className="n-stack">
      <p className="n-lead">{st("content.step.intro")}</p>
      <Field label={st("content.name")}><Input value={name} maxLength={63} onChange={(event) => { setName(event.target.value); setSaved(""); }} /></Field>
      {steps.map((step, index) => (
        <fieldset key={index} className="n-box n-stack" style={{ margin: 0 }}>
          <div className="n-line"><strong>{st("content.step.number", { number: index + 1 })}</strong>{steps.length > 1 && <Button className="n-push" size="small" onClick={() => change(steps.filter((_, at) => at !== index))}>{st("content.remove")}</Button>}</div>
          <Field label={st("content.step.action")}><Input value={step.operation} maxLength={96} placeholder="documents.summarize" onChange={(event) => edit(index, { operation: event.target.value })} /></Field>
          <Field label={st("content.step.values")} hint={wrong[step.id]?.args ? st("content.step.badObject") : undefined}><TextArea rows={3} spellCheck={false} aria-invalid={Boolean(wrong[step.id]?.args)} value={step.args} onChange={(event) => edit(index, { args: event.target.value })} /></Field>
          <More title={st("content.step.more")}>
            <Field label={st("content.step.name")}><Input value={step.id} maxLength={48} onChange={(event) => edit(index, { id: event.target.value })} /></Field>
            <Field label={st("content.step.pretend")} hint={st(wrong[step.id]?.mockResponse ? "content.step.badJson" : "content.step.pretendHint")}><TextArea rows={3} spellCheck={false} aria-invalid={Boolean(wrong[step.id]?.mockResponse)} value={step.mockResponse} onChange={(event) => edit(index, { mockResponse: event.target.value })} /></Field>
          </More>
        </fieldset>
      ))}
      <p className="n-grey n-small">{st("content.step.earlier").split("{code}")[0]}<code>{'{"$workflowRef":"step-1#/result/key"}'}</code>{st("content.step.earlier").split("{code}")[1]}</p>
      <div className="n-line">
        <Button icon="plus" disabled={steps.length >= 64} onClick={() => change([...steps, next()])}>{st("content.step.add")}</Button>
        <Button tone="line" disabled={!ready || Object.values(wrong).some((one) => one.mockResponse)} onClick={tryOut}>{st("content.step.try")}</Button>
        <Button tone="dark" busy={busy} disabled={!ready} onClick={() => void save()}>{st("content.save")}</Button>
      </div>
      {!ready && <p className="n-grey n-small">{st("content.step.needAll")}</p>}
      {error && <Note tone="bad">{error}</Note>}
      {saved && <Note tone="good">{st("content.step.savedAs", { path: saved })}</Note>}
      {tried && <><Note tone="good">{st("content.step.fit")}</Note><pre className="n-pre">{tried}</pre></>}
      {ready && <More title={st("content.step.pack")}><Pack spaceId={spaceId} session={session} projectId={projectId} plan={ready.plan} /></More>}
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
      if (!now?.instance_id || now.status !== "disabled" || !now.generation || !now.release_version || !now.manifest_sha256) throw new Error(st("content.pack.pauseFirst"));
      const review = await reviewProjectExtensionUpdate(spaceId, projectId, now.instance_id, { candidateVersion: version, expectedGeneration: now.generation, expectedCurrentVersion: now.release_version, expectedManifestSha256: now.manifest_sha256 }, session);
      if (!review.apply_supported || !review.update_review_token || (review.update_review_expires_at ?? 0) <= Date.now()) throw new Error(st("content.pack.separate"));
      token = review.update_review_token; request = review.update_review_request_id;
    }
    const result = await installProjectCanvasExtension(spaceId, projectId, session, release.manifest, release.artifacts, update, instance, { key_id: keyId, signature: signature.trim() }, false, false, token);
    if (!result.installed) throw new Error(describeWorkflowError(result.message ?? result.error_code, st("content.pack.notInstalled")));
    const receipt = request && result.installationId ? await getProjectExtensionUpdateReceipt(spaceId, projectId, result.installationId, request, session) : null;
    say(receipt ? t("t.updatedTo", { version, status: receipt.status }) : t("t.installed", { id, version }));
  };
  return (
    <div className="n-stack">
      <p className="n-lead">{st("content.pack.intro")}</p>
      <div className="n-grid"><Field label={st("content.pack.addonName")}><Input value={id} maxLength={64} onChange={(event) => setId(event.target.value)} /></Field><Field label={st("content.version")}><Input value={version} maxLength={64} onChange={(event) => setVersion(event.target.value)} /></Field><Field label={st("content.pack.copyName")} hint={st("content.pack.copyHint")}><Input value={instance} maxLength={32} onChange={(event) => setInstance(event.target.value)} /></Field></div>
      {!release ? <Note tone="warn">{st("content.pack.badNames")}</Note> : <>
        <Rows label={st("content.pack.mayCall")}>{[...new Set(plan.steps.map((step) => step.operation))].map((one) => <Row key={one} title={<code>{one}</code>} />)}</Rows>
        <More title={st("content.pack.toSign")}><p className="n-lead">{st("content.pack.sign").split(/(\{fn\}|\{pkg\})/).map((part, index) => part === "{fn}" ? <code key={index}>signExtensionPublisherRelease</code> : part === "{pkg}" ? <code key={index}>@naelao/agent-sdk</code> : part)}</p><pre className="n-pre" style={{ maxHeight: 260, overflow: "auto" }}>{typeof release.payload === "string" ? release.payload : JSON.stringify(release.payload, null, 2)}</pre>{print.data && <p className="n-grey n-small">{st("content.pack.fingerprint").split("{print}")[0]}<code style={{ overflowWrap: "anywhere" }}>{print.data.signingPayloadSha256}</code>{st("content.pack.fingerprint").split("{print}")[1]}</p>}</More>
        <Field label={st("content.pack.signedWith")} hint={keys.error ?? (keys.data?.length === 0 ? st("content.pack.noKey") : undefined)}><Select value={keyId} onChange={(event) => setKeyId(event.target.value)}><option value="">{st("content.pack.chooseKey")}</option>{keys.data?.map((key) => <option key={key.key_id} value={key.key_id}>{key.key_id}</option>)}</Select></Field>
        <Field label={st("content.pack.signature")}><Input value={signature} onChange={(event) => setSignature(event.target.value)} /></Field>
        <label className="n-line"><input type="checkbox" checked={update} onChange={(event) => setUpdate(event.target.checked)} />{st("content.pack.replaces")}</label>
        <div><Button tone="line" disabled={!keyId || !signature.trim() || !print.data} onClick={() => confirm({ title: st(update ? "content.pack.updateTitle" : "content.pack.installTitle", { id, version }), text: st("content.pack.confirmText", { count: plan.steps.length }), yes: st(update ? "content.update" : "content.install"), run: install })}>{st(update ? "content.update" : "content.install")}</Button></div>
      </>}
    </div>
  );
}
