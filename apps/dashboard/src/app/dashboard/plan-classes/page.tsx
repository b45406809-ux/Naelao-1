"use client";

// Platform owner's plan class editor: every class and plan the product sells, editable without code.
// Plans are columns of a horizontally scrolling table (rows are fields). Validation is billing-core's
// validatePlanClass, run on every change; Save stays disabled while the draft is invalid.
import { useCallback, useEffect, useMemo, useState } from "react";
import { SANDBOX_PROFILE_ORDER, type ClassPlan } from "@naelao/billing-core";
import { withErrorRef } from "@/lib/api";
import {
  listPlanClassRevisions, listPlanClasses, readInvalidErrors, savePlanClass, setPlanClassArchived,
  type PlanClassList, type PlanClassRecord, type PlanClassRevision,
} from "@/lib/plan-classes-api";
import {
  MARKUP_STEPS, addPlan, blankClass, canAddPlan, copyClass, customerPrice, duplicatePlan, errorsByPlan, isDirty, movePlan,
  parseNumberInput, priceRange, removePlan, setPlanField, slugifyClassId, toDraft, validateDraft, windowAmounts,
  type DraftClass, type PlanFieldPath,
} from "@/lib/plan-class-editor";

type Field =
  | { label: string; path: PlanFieldPath; kind: "text" | "usd" | "int" | "pct"; hint?: string }
  | { label: string; path: PlanFieldPath; kind: "select"; options: readonly string[] }
  | { label: string; path: PlanFieldPath; kind: "toggle" };

const SECTIONS: Array<{ title: string; fields: Field[] }> = [
  { title: "Plan", fields: [
    { label: "Plan id", path: "level", kind: "text", hint: "letters, digits, - or _" },
    { label: "Name", path: "name", kind: "text" },
    { label: "Naelao monthly price (USD)", path: "naelaoMonthlyUsd", kind: "usd" },
    { label: "Included credits / month", path: "includedCredits", kind: "int" },
    { label: "Model tier", path: "modelCatalog", kind: "select", options: ["free", "growth", "business", "enterprise"] },
    { label: "Max effort", path: "maxEffort", kind: "select", options: ["low", "medium", "high", "max"] },
  ] },
  { title: "Capacity", fields: [
    { label: "Concurrent runs", path: "capacity.concurrentRuns", kind: "int" },
    { label: "Workers per run", path: "capacity.workersPerRun", kind: "int" },
    { label: "Projects", path: "capacity.projects", kind: "int" },
    { label: "Seats", path: "capacity.seats", kind: "int" },
    { label: "Sandbox size", path: "capacity.sandboxProfile", kind: "select", options: SANDBOX_PROFILE_ORDER },
    { label: "Always-on sandboxes", path: "capacity.alwaysOnSandboxes", kind: "int" },
    { label: "Bots on shared computer at once", path: "capacity.computerAccounts", kind: "int" },
    { label: "Projects with own computer", path: "capacity.dedicatedComputers", kind: "int" },
    { label: "Scheduled workflows", path: "capacity.scheduledWorkflows", kind: "int" },
    { label: "Phone lines", path: "capacity.phoneLines", kind: "int" },
    { label: "Browser", path: "capacity.browser", kind: "toggle" },
    { label: "Voice", path: "capacity.voice", kind: "toggle" },
    { label: "Storage (GB)", path: "capacity.storageGb", kind: "int" },
  ] },
  { title: "Limit windows (% of monthly credits)", fields: [
    { label: "Per 5 hours %", path: "windows.per5hPct", kind: "pct" },
    { label: "Per day %", path: "windows.perDayPct", kind: "pct" },
    { label: "Per week %", path: "windows.perWeekPct", kind: "pct" },
  ] },
];

const INPUT = "w-full min-w-[7rem] rounded border border-gray-300 bg-white px-2 py-1 text-sm text-gray-900 disabled:bg-gray-50 disabled:text-gray-500";
const BTN = "rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm text-gray-800 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed";
const BTN_PRIMARY = "rounded-lg bg-violet-700 px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed";

const usd = (n: number) => (Number.isFinite(n) ? `$${n.toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}` : "—");
const num = (n: number) => (Number.isFinite(n) ? n.toLocaleString("en-US") : "—");

function readValue(plan: ClassPlan, path: string): unknown {
  const [a, b] = path.split(".") as [string, string | undefined];
  const top = (plan as unknown as Record<string, unknown>)[a];
  return b ? (top as Record<string, unknown>)[b] : top;
}

export default function PlanClassesPage() {
  const [list, setList] = useState<PlanClassList | null>(null);
  const [loadError, setLoadError] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [newDraft, setNewDraft] = useState<DraftClass | null>(null);

  const load = useCallback(async () => {
    try { setList(await listPlanClasses()); setLoadError(""); }
    catch (e) { setLoadError(withErrorRef(e, "Plan classes are unavailable.")); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const canEdit = list?.can_edit ?? false;
  const selected = list?.classes.find((c) => c.id === selectedId) ?? null;
  const listing = !creating && !newDraft && !selected;

  return (
    <div className="mx-auto max-w-6xl min-w-0">
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-violet-700">NAELAO PLATFORM</p>
          <h1 className="mt-1 text-2xl font-bold text-gray-900">Plan classes</h1>
          <p className="mt-2 text-sm text-gray-500">Each class is a ladder of plans a template can sell. Edit prices, credits, capacity and limits here.</p>
        </div>
        {list && canEdit && listing && <button type="button" className={BTN_PRIMARY} onClick={() => setCreating(true)}>New class</button>}
      </div>
      {list && !canEdit && <p role="status" className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">Read only: your account cannot edit plan classes.</p>}
      {loadError && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{loadError} <button type="button" className="underline" onClick={() => void load()}>Retry</button></p>}
      {!list && !loadError && <p className="py-10 text-center text-gray-400">Loading plan classes…</p>}

      {list && creating && <NewClassForm classes={list.classes} onCancel={() => setCreating(false)} onCreate={(draft) => { setCreating(false); setNewDraft(draft); }} />}
      {list && newDraft && (
        <ClassEditor key="new" record={null} initial={newDraft} canEdit={canEdit} onClose={() => setNewDraft(null)}
          onSaved={async (id) => { setNewDraft(null); await load(); setSelectedId(id); }} />
      )}
      {list && selected && !newDraft && (
        <ClassEditor key={`${selected.id}:${selected.revision}`} record={selected} initial={toDraft(selected)} canEdit={canEdit}
          onClose={() => setSelectedId(null)} onSaved={async (id) => { await load(); setSelectedId(id); }} onArchivedChanged={load} />
      )}
      {list && listing && <ClassList classes={list.classes} onOpen={setSelectedId} />}
    </div>
  );
}

function ClassList({ classes, onOpen }: { classes: PlanClassRecord[]; onOpen: (id: string) => void }) {
  if (!classes.length) return <p className="rounded-lg border border-gray-200 bg-white p-8 text-center text-sm text-gray-500">No plan classes yet.</p>;
  return (
    <ul className="grid gap-3 sm:grid-cols-2" aria-label="Plan classes">
      {classes.map((c) => {
        const { min, max } = priceRange(c);
        return (
          <li key={c.id}>
            <button type="button" onClick={() => onOpen(c.id)} className="w-full rounded-xl border border-gray-200 bg-white p-4 text-left hover:border-violet-300">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-gray-900">{c.name}</span>
                {c.archived && <span className="rounded bg-gray-100 px-2 py-0.5 text-xs text-gray-600">Archived</span>}
                {c.source === "seed" && <span className="rounded bg-violet-50 px-2 py-0.5 text-xs text-violet-700">Built-in</span>}
              </div>
              <p className="mt-1 text-sm text-gray-500">{c.description}</p>
              <p className="mt-3 text-sm text-gray-700">{c.plans.length} plan{c.plans.length === 1 ? "" : "s"} · {usd(min)}{max !== min ? ` to ${usd(max)}` : ""} / month</p>
              <code className="mt-1 block text-xs text-gray-400">{c.id}</code>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function NewClassForm({ classes, onCancel, onCreate }: { classes: PlanClassRecord[]; onCancel: () => void; onCreate: (draft: DraftClass) => void }) {
  const [name, setName] = useState("");
  const [id, setId] = useState("");
  const [idEdited, setIdEdited] = useState(false);
  const [description, setDescription] = useState("");
  const [base, setBase] = useState("");
  const effectiveId = idEdited ? id : slugifyClassId(name);
  const taken = classes.some((c) => c.id === effectiveId);
  const problem = !name.trim() ? "Give the class a name." : !/^[a-z][a-z0-9_]{1,47}$/.test(effectiveId) ? "Id: lowercase letters, digits or _ (2-48 chars), starting with a letter." : taken ? "A class with this id already exists." : "";

  function create() {
    const source = classes.find((c) => c.id === base);
    onCreate(source ? copyClass(source, effectiveId, name.trim(), description || source.description) : blankClass(effectiveId, name.trim(), description));
  }

  return (
    <form className="mb-6 grid gap-3 rounded-xl border border-gray-200 bg-white p-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); if (!problem) create(); }}>
      <h2 className="font-semibold text-gray-900 sm:col-span-2">New class</h2>
      <label className="text-sm text-gray-700">Name<input className={`${INPUT} mt-1`} value={name} onChange={(e) => setName(e.target.value)} /></label>
      <label className="text-sm text-gray-700">Id (slug)<input className={`${INPUT} mt-1`} value={effectiveId} onChange={(e) => { setId(e.target.value); setIdEdited(true); }} /></label>
      <label className="text-sm text-gray-700 sm:col-span-2">Description<input className={`${INPUT} mt-1`} value={description} onChange={(e) => setDescription(e.target.value)} /></label>
      <label className="text-sm text-gray-700 sm:col-span-2">Start from
        <select className={`${INPUT} mt-1`} value={base} onChange={(e) => setBase(e.target.value)}>
          <option value="">Blank (one plan)</option>
          {classes.map((c) => <option key={c.id} value={c.id}>Copy of {c.name}</option>)}
        </select>
      </label>
      {name && problem && <p className="text-sm text-red-700 sm:col-span-2" role="alert">{problem}</p>}
      <div className="flex gap-2 sm:col-span-2">
        <button type="submit" className={BTN_PRIMARY} disabled={!!problem}>Continue</button>
        <button type="button" className={BTN} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function ClassEditor({ record, initial, canEdit, onClose, onSaved, onArchivedChanged }: {
  record: PlanClassRecord | null; initial: DraftClass; canEdit: boolean; onClose: () => void;
  onSaved: (id: string) => Promise<void>; onArchivedChanged?: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<DraftClass>(initial);
  const [saving, setSaving] = useState(false);
  const [serverErrors, setServerErrors] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [revisions, setRevisions] = useState<PlanClassRevision[] | null>(null);
  const [revError, setRevError] = useState("");

  const validation = useMemo(() => validateDraft(draft), [draft]);
  const errors = validation.ok ? [] : validation.errors;
  const grouped = useMemo(() => errorsByPlan(errors), [errors]);
  const dirty = isDirty(draft, record);
  const disabled = !canEdit || saving || !!record?.archived;
  const edit = (fn: (d: DraftClass) => DraftClass) => { setServerErrors([]); setMessage(""); setDraft(fn); };

  async function save() {
    if (!validation.ok) return;
    setSaving(true); setServerErrors([]); setMessage("");
    try { const saved = await savePlanClass(validation.planClass); await onSaved(saved.id); }
    catch (e) {
      const list = readInvalidErrors(e);
      if (list) setServerErrors(list); else setServerErrors([withErrorRef(e, "Could not save the plan class.")]);
    } finally { setSaving(false); }
  }

  async function toggleArchive() {
    if (!record) return;
    setSaving(true); setServerErrors([]);
    try { await setPlanClassArchived(record.id, !record.archived); await onArchivedChanged?.(); }
    catch (e) { setServerErrors([withErrorRef(e, "Could not change the archive state.")]); }
    finally { setSaving(false); }
  }

  async function showRevisions() {
    if (!record) return;
    setRevError("");
    try { setRevisions(await listPlanClassRevisions(record.id)); } catch (e) { setRevError(withErrorRef(e, "Revision history is unavailable.")); }
  }

  return (
    <section className="min-w-0" aria-label="Class editor">
      <button type="button" className="mb-3 text-sm text-violet-700 underline" onClick={onClose}>← All classes</button>
      <div className="grid gap-3 rounded-xl border border-gray-200 bg-white p-4 sm:grid-cols-2">
        <label className="text-sm text-gray-700">Class name
          <input className={`${INPUT} mt-1`} value={draft.name} disabled={disabled} onChange={(e) => edit((d) => ({ ...d, name: e.target.value }))} />
        </label>
        <label className="text-sm text-gray-700">Class id
          <input className={`${INPUT} mt-1`} value={draft.id} disabled={!!record || disabled} onChange={(e) => edit((d) => ({ ...d, id: e.target.value }))} />
        </label>
        <label className="text-sm text-gray-700 sm:col-span-2">Description
          <input className={`${INPUT} mt-1`} value={draft.description} disabled={disabled} onChange={(e) => edit((d) => ({ ...d, description: e.target.value }))} />
        </label>
        {record?.archived && <p className="text-sm text-gray-600 sm:col-span-2">This class is archived: new templates cannot pick it. Unarchive it to edit.</p>}
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" className={BTN} disabled={disabled || !canAddPlan(draft)} onClick={() => edit(addPlan)}>Add plan</button>
        <span className="self-center text-xs text-gray-500">{draft.plans.length} plan{draft.plans.length === 1 ? "" : "s"}, ordered lowest to highest</span>
      </div>

      {errors.length > 0 && (
        <div role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <p className="font-medium">Fix before saving</p>
          <ul className="mt-1 list-disc pl-5">{errors.map((e) => <li key={e}>{e}</li>)}</ul>
        </div>
      )}
      {serverErrors.length > 0 && (
        <div role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <p className="font-medium">The server did not accept this class</p>
          <ul className="mt-1 list-disc pl-5">{serverErrors.map((e) => <li key={e}>{e}</li>)}</ul>
        </div>
      )}

      <PlanTable draft={draft} disabled={disabled} planErrors={grouped.byPlan} edit={edit} />

      {message && <p role="status" className="mt-4 text-sm text-green-700">{message}</p>}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {canEdit && <button type="button" className={BTN_PRIMARY} disabled={!validation.ok || saving || !dirty || !!record?.archived} onClick={() => void save()}>{saving ? "Saving…" : record ? "Save changes" : "Create class"}</button>}
        {canEdit && dirty && record && <button type="button" className={BTN} disabled={saving} onClick={() => { setDraft(initial); setServerErrors([]); }}>Discard changes</button>}
        {canEdit && record && <button type="button" className={BTN} disabled={saving} onClick={() => void toggleArchive()}>{record.archived ? "Unarchive" : "Archive"}</button>}
        {record && <button type="button" className={BTN} onClick={() => void showRevisions()}>Revision history</button>}
        {record && <span className="text-xs text-gray-500">Revision {record.revision} · {record.source === "seed" ? "built-in defaults" : "saved"}</span>}
      </div>

      {revError && <p role="alert" className="mt-3 text-sm text-red-700">{revError}</p>}
      {revisions && (
        <div className="mt-4 rounded-xl border border-gray-200 bg-white p-4">
          <h3 className="text-sm font-semibold text-gray-900">Revision history</h3>
          {revisions.length === 0 ? <p className="mt-2 text-sm text-gray-500">No saved revisions yet.</p> : (
            <ul className="mt-2 divide-y divide-gray-100 text-sm">
              {revisions.map((r) => <li key={r.revision} className="flex flex-wrap justify-between gap-2 py-1.5"><span>Revision {r.revision}</span><span className="text-gray-500">{r.updated_by} · {new Date(r.updated_at).toLocaleString()}</span></li>)}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

function PlanTable({ draft, disabled, planErrors, edit }: {
  draft: DraftClass; disabled: boolean; planErrors: Map<number, string[]>; edit: (fn: (d: DraftClass) => DraftClass) => void;
}) {
  const cell = "border-b border-gray-100 px-2 py-1.5 align-top text-sm";
  const sticky = "sticky left-0 z-10 bg-white px-3 py-1.5 text-left text-xs font-medium text-gray-600 border-b border-gray-100 border-r";
  return (
    <div className="mt-3 max-w-full overflow-x-auto rounded-xl border border-gray-200 bg-white" tabIndex={0} aria-label="Plans table">
      <table className="min-w-full border-collapse">
        <thead>
          <tr>
            <th className={`${sticky} min-w-[10rem]`}>Field</th>
            {draft.plans.map((plan, i) => (
              <th key={i} className="min-w-[9.5rem] border-b border-gray-200 px-2 py-2 text-left align-top">
                <div className="text-sm font-semibold text-gray-900">{plan.name || "(unnamed)"}</div>
                <div className="mb-1 text-xs font-normal text-gray-500">#{i + 1} · {plan.level || "no id"}</div>
                <div className="flex flex-wrap gap-1">
                  <button type="button" className={`${BTN} px-1.5 py-0.5 text-xs`} disabled={disabled || i === 0} onClick={() => edit((d) => movePlan(d, i, -1))} aria-label={`Move ${plan.name} left`}>←</button>
                  <button type="button" className={`${BTN} px-1.5 py-0.5 text-xs`} disabled={disabled || i === draft.plans.length - 1} onClick={() => edit((d) => movePlan(d, i, 1))} aria-label={`Move ${plan.name} right`}>→</button>
                  <button type="button" className={`${BTN} px-1.5 py-0.5 text-xs`} disabled={disabled || !canAddPlan(draft)} onClick={() => edit((d) => duplicatePlan(d, i))} aria-label={`Duplicate ${plan.name}`}>Copy</button>
                  <button type="button" className={`${BTN} px-1.5 py-0.5 text-xs`} disabled={disabled || draft.plans.length <= 1} onClick={() => edit((d) => removePlan(d, i))} aria-label={`Remove ${plan.name}`}>Remove</button>
                </div>
                {planErrors.has(i) && <ul className="mt-1 list-disc pl-4 text-xs font-normal text-red-700">{planErrors.get(i)!.map((e) => <li key={e}>{e}</li>)}</ul>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {SECTIONS.map((section) => (
            <SectionRows key={section.title} title={section.title} fields={section.fields} draft={draft} disabled={disabled} edit={edit} cell={cell} sticky={sticky} />
          ))}
          <tr><th colSpan={draft.plans.length + 1} className="bg-gray-50 px-3 py-1.5 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">Computed</th></tr>
          {(["per5h", "perDay", "perWeek"] as const).map((k, idx) => (
            <tr key={k}>
              <th scope="row" className={sticky}>{["Credits per 5 hours", "Credits per day", "Credits per week"][idx]}</th>
              {draft.plans.map((plan, i) => <td key={i} className={cell}>{num(windowAmounts(plan)[k])}</td>)}
            </tr>
          ))}
          {MARKUP_STEPS.map((m) => (
            <tr key={m} data-testid={`markup-${m}`}>
              <th scope="row" className={sticky}>Customer price at {m}% markup</th>
              {draft.plans.map((plan, i) => <td key={i} className={cell}>{usd(customerPrice(plan, m))}<span className="text-gray-400"> /mo</span></td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SectionRows({ title, fields, draft, disabled, edit, cell, sticky }: {
  title: string; fields: Field[]; draft: DraftClass; disabled: boolean;
  edit: (fn: (d: DraftClass) => DraftClass) => void; cell: string; sticky: string;
}) {
  return (
    <>
      <tr><th colSpan={draft.plans.length + 1} className="bg-gray-50 px-3 py-1.5 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">{title}</th></tr>
      {fields.map((field) => (
        <tr key={field.path}>
          <th scope="row" className={sticky}>{field.label}</th>
          {draft.plans.map((plan, i) => (
            <td key={i} className={cell}><FieldCell field={field} plan={plan} disabled={disabled} label={`${field.label}, plan ${i + 1}`} onChange={(v) => edit((d) => setPlanField(d, i, field.path, v))} /></td>
          ))}
        </tr>
      ))}
    </>
  );
}

function FieldCell({ field, plan, disabled, label, onChange }: {
  field: { label: string; path: PlanFieldPath; kind: "text" | "usd" | "int" | "pct" | "select" | "toggle"; options?: readonly string[] };
  plan: ClassPlan; disabled: boolean; label: string; onChange: (value: string | number | boolean) => void;
}) {
  const value = readValue(plan, field.path);
  if (field.kind === "toggle") {
    return <input type="checkbox" className="h-4 w-4" aria-label={label} checked={value === true} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />;
  }
  if (field.kind === "select") {
    return (
      <select className={INPUT} aria-label={label} value={String(value ?? "")} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        {!field.options?.includes(String(value)) && <option value={String(value ?? "")}>{String(value ?? "") || "Choose…"}</option>}
        {field.options?.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    );
  }
  if (field.kind === "text") {
    return <input className={INPUT} aria-label={label} value={String(value ?? "")} disabled={disabled} onChange={(e) => onChange(e.target.value)} />;
  }
  const n = typeof value === "number" ? value : Number.NaN;
  return (
    <input className={INPUT} type="number" inputMode={field.kind === "usd" ? "decimal" : "numeric"} aria-label={label} min={0}
      step={field.kind === "usd" ? 0.01 : 1} value={Number.isFinite(n) ? n : ""} disabled={disabled} onChange={(e) => onChange(parseNumberInput(e.target.value))} />
  );
}
