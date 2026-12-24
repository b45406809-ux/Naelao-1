// Generative UI in chat: a bot can show a table, chart, form, checklist, diff, file card or metrics instead
// of plain text. The bot calls the `ui.render` tool with one of the whitelisted components below; the chat
// draws it with Naelao's own components (never bot-supplied HTML or code).
//
// Wire format inside a saved message: a fenced block, so the UI survives in thread history and old clients
// still show readable JSON.
//
//   ```naelao-ui
//   {"component":"table","props":{"columns":["Name","Qty"],"rows":[["Pens",3]]}}
//   ```
//
// Live runs stream the same renders as AG-UI CUSTOM events named "naelao.ui" (see ag-ui.ts).

export const UI_COMPONENTS = ["table", "chart", "form", "progress", "diff", "file", "metrics", "image", "audio"] as const;
export type UiComponent = (typeof UI_COMPONENTS)[number];

export type UiCell = string | number | boolean | null;
export interface TableProps { title?: string; columns: string[]; rows: UiCell[][] }
export interface ChartProps { title?: string; kind: "bar" | "line" | "pie"; labels: string[]; series: Array<{ name: string; values: number[] }> }
export interface FormField { name: string; label: string; type: "text" | "number" | "select" | "checkbox" | "textarea"; options?: string[]; required?: boolean; value?: string | number | boolean }
export interface FormProps { title?: string; fields: FormField[]; submitLabel?: string }
export interface ProgressProps { title?: string; items: Array<{ label: string; status: "todo" | "doing" | "done" | "failed" }> }
export interface DiffProps { path?: string; before: string; after: string }
export interface FileProps { name: string; path?: string; url?: string; size?: number; mime?: string }
/** A picture from the bot's own files. Only a workspace path: a model-chosen web address could leak what the bot has read. */
export interface ImageProps { path: string; alt?: string; title?: string }
/** A sound from the bot's own files, played where it is shown. */
export interface AudioProps { path: string; title?: string }
export interface MetricsProps { title?: string; items: Array<{ label: string; value: string | number; delta?: string }> }

export type UiRender =
  | { component: "table"; props: TableProps }
  | { component: "chart"; props: ChartProps }
  | { component: "form"; props: FormProps }
  | { component: "progress"; props: ProgressProps }
  | { component: "diff"; props: DiffProps }
  | { component: "file"; props: FileProps }
  | { component: "metrics"; props: MetricsProps }
  | { component: "image"; props: ImageProps }
  | { component: "audio"; props: AudioProps };

export const UI_RENDER_MAX_BYTES = 64 * 1024;
export const UI_BLOCK_LANGUAGE = "naelao-ui";

type Result = { ok: true; render: UiRender } | { ok: false; error: string };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max = 500): v is string => typeof v === "string" && v.length <= max;
const optStr = (v: unknown, max = 200) => v === undefined || str(v, max);
const cell = (v: unknown) => v === null || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v)) || str(v, 2000);
const SAFE_URL = /^(https:\/\/|\/(?![\/\\]))[^\s"'<>\\]*$/;

function check(component: UiComponent, p: Record<string, unknown>): string | null {
  switch (component) {
    case "table": {
      if (!optStr(p.title) || !Array.isArray(p.columns) || !p.columns.length || p.columns.length > 20 || !p.columns.every((c) => str(c, 100))) return "table needs 1-20 column names";
      if (!Array.isArray(p.rows) || p.rows.length > 500 || !p.rows.every((r) => Array.isArray(r) && r.length === (p.columns as unknown[]).length && r.every(cell))) return "table rows must match the columns (max 500 rows)";
      return null;
    }
    case "chart": {
      if (!optStr(p.title) || !["bar", "line", "pie"].includes(String(p.kind))) return "chart kind must be bar, line or pie";
      if (!Array.isArray(p.labels) || !p.labels.length || p.labels.length > 100 || !p.labels.every((l) => str(l, 100))) return "chart needs 1-100 labels";
      if (!Array.isArray(p.series) || !p.series.length || p.series.length > 8) return "chart needs 1-8 series";
      for (const s of p.series) {
        if (!isObj(s) || !str(s.name, 100) || !Array.isArray(s.values) || s.values.length !== (p.labels as unknown[]).length
          || !s.values.every((v) => typeof v === "number" && Number.isFinite(v))) return "each chart series needs a name and one number per label";
      }
      if (p.kind === "pie" && p.series.length !== 1) return "a pie chart has exactly one series";
      return null;
    }
    case "form": {
      if (!optStr(p.title) || !optStr(p.submitLabel, 40) || !Array.isArray(p.fields) || !p.fields.length || p.fields.length > 20) return "form needs 1-20 fields";
      const names = new Set<string>();
      for (const f of p.fields) {
        if (!isObj(f) || !str(f.name, 64) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(f.name) || names.has(f.name) || !str(f.label, 200)) return "each form field needs a unique name and a label";
        names.add(f.name);
        if (!["text", "number", "select", "checkbox", "textarea"].includes(String(f.type))) return "form field type must be text, number, select, checkbox or textarea";
        if (f.type === "select" && (!Array.isArray(f.options) || !f.options.length || f.options.length > 50 || !f.options.every((o) => str(o, 100)))) return "a select field needs 1-50 options";
        if (f.required !== undefined && typeof f.required !== "boolean") return "required must be true or false";
        if (f.value !== undefined && !cell(f.value)) return "field value must be text, a number or true/false";
      }
      return null;
    }
    case "progress": {
      if (!optStr(p.title) || !Array.isArray(p.items) || !p.items.length || p.items.length > 50) return "progress needs 1-50 items";
      return p.items.every((i) => isObj(i) && str(i.label, 300) && ["todo", "doing", "done", "failed"].includes(String(i.status)))
        ? null : "each progress item needs a label and a status of todo, doing, done or failed";
    }
    case "diff":
      return optStr(p.path, 500) && str(p.before, 30_000) && str(p.after, 30_000) ? null : "diff needs before and after text (max 30,000 characters each)";
    case "file": {
      if (!str(p.name, 200) || !optStr(p.path, 1000) || !optStr(p.mime, 100)) return "file needs a name";
      if (p.url !== undefined && (!str(p.url, 2000) || !SAFE_URL.test(p.url))) return "file url must be https or a relative path";
      if (p.size !== undefined && (typeof p.size !== "number" || !Number.isFinite(p.size) || p.size < 0)) return "file size must be a number of bytes";
      return null;
    }
    case "audio":
      if (!str(p.path, 1000) || !/^(?!\/\/)\/?[^:?#\\]+\.(mp3|m4a|ogg|wav)$/i.test(p.path) || p.path.split("/").includes("..")) return "audio needs the path of a mp3, m4a, ogg or wav file in your files";
      return optStr(p.title) ? null : "audio title must be short text";
    case "image": {
      if (!str(p.path, 1000) || !/^(?!\/\/)\/?[^:?#\\]+\.(png|jpe?g|gif|webp|svg)$/i.test(p.path) || p.path.split("/").includes("..")) return "image needs the path of a png, jpg, gif, webp or svg file in your files";
      return optStr(p.alt, 300) && optStr(p.title) ? null : "image alt and title must be short text";
    }
    case "metrics": {
      if (!optStr(p.title) || !Array.isArray(p.items) || !p.items.length || p.items.length > 12) return "metrics needs 1-12 items";
      return p.items.every((i) => isObj(i) && str(i.label, 100) && (str(i.value, 100) || (typeof i.value === "number" && Number.isFinite(i.value))) && optStr(i.delta, 40))
        ? null : "each metric needs a label and a value";
    }
  }
}

/** Checks a render against the whitelist. Unknown components, extra size and malformed props are refused. */
export function validateUiRender(input: unknown): Result {
  if (!isObj(input)) return { ok: false, error: "ui.render needs {component, props}" };
  const component = input.component;
  if (typeof component !== "string" || !(UI_COMPONENTS as readonly string[]).includes(component)) return { ok: false, error: `component must be one of ${UI_COMPONENTS.join(", ")}` };
  if (!isObj(input.props)) return { ok: false, error: "props must be an object" };
  let size: number;
  try { size = new TextEncoder().encode(JSON.stringify(input.props)).byteLength; } catch { return { ok: false, error: "props must be plain JSON" }; }
  if (size > UI_RENDER_MAX_BYTES) return { ok: false, error: "props are larger than 64 KB" };
  const error = check(component as UiComponent, input.props);
  if (error) return { ok: false, error };
  return { ok: true, render: { component, props: JSON.parse(JSON.stringify(input.props)) } as UiRender };
}

/** The saved-message form of a render. */
export function uiBlock(render: UiRender): string {
  return `\`\`\`${UI_BLOCK_LANGUAGE}\n${JSON.stringify(render)}\n\`\`\``;
}

export type MessageSegment = { type: "text"; text: string } | { type: "ui"; render: UiRender };

/** Splits a message into text and UI segments. A block that fails validation stays as text. */
export function splitUiBlocks(markdown: string): MessageSegment[] {
  const out: MessageSegment[] = [];
  const pattern = new RegExp("```" + UI_BLOCK_LANGUAGE + "[ \\t]*\\n([\\s\\S]*?)\\n```", "g");
  let last = 0;
  for (let match = pattern.exec(markdown); match; match = pattern.exec(markdown)) {
    let parsed: unknown = null;
    try { parsed = JSON.parse(match[1]!); } catch { parsed = null; }
    const checked = validateUiRender(parsed);
    if (!checked.ok) continue;
    if (match.index > last) out.push({ type: "text", text: markdown.slice(last, match.index) });
    out.push({ type: "ui", render: checked.render });
    last = match.index + match[0].length;
  }
  if (last < markdown.length) out.push({ type: "text", text: markdown.slice(last) });
  return out.filter((segment) => segment.type === "ui" || segment.text.trim() !== "");
}

/**
 * Adds the UI a run rendered to its final answer, in call order, skipping any already in the answer.
 * `renders` are the validated `ui.render` arguments from the run's trace.
 */
export function appendUiBlocks(answer: string, renders: readonly UiRender[]): string {
  const blocks = renders.map(uiBlock).filter((block) => !answer.includes(block));
  if (!blocks.length) return answer;
  return [answer.trimEnd(), ...blocks].filter(Boolean).join("\n\n");
}

/** Validated `ui.render` calls from trace steps (successful "run" steps named ui.render). */
export function uiRendersFromSteps(steps: ReadonlyArray<{ phase?: string; name?: string | undefined; ok?: boolean | undefined; params?: unknown }>): UiRender[] {
  const seen = new Set<string>();
  const out: UiRender[] = [];
  for (const step of steps) {
    if (step.phase !== "run" || step.name !== "ui.render" || step.ok === false) continue;
    const checked = validateUiRender(step.params);
    if (!checked.ok) continue;
    const key = JSON.stringify(checked.render);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(checked.render);
  }
  return out;
}
