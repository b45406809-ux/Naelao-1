"use client";
// Draws a bot's ui.render output (a naelao-ui block in a message) with Naelao's own components. Props were
// validated against the whitelist in @naelao/agent-sdk before reaching here; nothing is rendered as HTML.
import * as React from "react";
import { t } from "@/lib/i18n/screens/chat";
import { readAssistantFile, readWorkspaceFile, type SessionCredentials, listProjects } from "@/lib/api";
import type { AudioProps, ImageProps, ChartProps, DiffProps, FileProps, FormProps, MetricsProps, ProgressProps, TableProps, UiRender } from "@naelao/agent-sdk";

import { Icon } from "../icons";

type OnAction = (widgetId: string, value: unknown) => void;

const PALETTE = ["var(--b-blue)", "var(--b-green)", "#C2551A", "#0E7C86", "var(--b-purple)", "#B5261E", "#8A6A12", "#3F7FA8"];

function Title({ text }: { text?: string | undefined }) {
  return text ? <strong>{text}</strong> : null;
}

function cellText(value: unknown): string {
  return value === null || value === undefined ? "" : typeof value === "boolean" ? (value ? t("chat.ui.yes") : t("chat.ui.no")) : String(value);
}

export function UiTable({ props }: { props: TableProps }) {
  const [sort, setSort] = React.useState<{ col: number; dir: 1 | -1 } | null>(null);
  const rows = React.useMemo(() => {
    if (!sort) return props.rows;
    return [...props.rows].sort((a, b) => {
      const x = a[sort.col], y = b[sort.col];
      const c = typeof x === "number" && typeof y === "number" ? x - y : cellText(x).localeCompare(cellText(y));
      return c * sort.dir;
    });
  }, [props.rows, sort]);
  return <div className="n-card gen-ui gen-ui-table">
    <Title text={props.title} />
    <table className="n-table">
      <thead><tr>{props.columns.map((column, i) => <th key={i} scope="col" aria-sort={sort?.col === i ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
        <button type="button" onClick={() => setSort((s) => ({ col: i, dir: s?.col === i ? (s.dir === 1 ? -1 : 1) : 1 }))} style={{ all: "unset", cursor: "pointer", fontWeight: 600 }}>
          {column}{sort?.col === i ? (sort.dir === 1 ? " ▲" : " ▼") : ""}
        </button>
      </th>)}</tr></thead>
      <tbody>{rows.map((row, r) => <tr key={r}>{row.map((cell, c) => <td key={c} style={typeof cell === "number" ? { textAlign: "end" } : undefined}>{cellText(cell)}</td>)}</tr>)}</tbody>
    </table>
    {!props.rows.length && <p style={{ opacity: 0.7 }}>{t("chat.ui.noRows")}</p>}
  </div>;
}

export function UiChart({ props }: { props: ChartProps }) {
  const W = 480, H = 220, pad = 28;
  const values = props.series.flatMap((s) => s.values);
  const max = Math.max(0, ...values), min = Math.min(0, ...values);
  const span = max - min || 1;
  const y = (v: number) => H - pad - ((v - min) / span) * (H - pad * 2);
  const label = t(props.kind === "bar" ? "chat.ui.chartBar" : props.kind === "pie" ? "chat.ui.chartPie" : "chat.ui.chartLine", { title: props.title ?? t("chat.ui.chart"), series: props.series.map((s) => s.name).join(", ") });
  let body: React.ReactNode;
  if (props.kind === "pie") {
    const series = props.series[0]!;
    const total = series.values.reduce((a, b) => a + Math.max(0, b), 0) || 1;
    let angle = -Math.PI / 2;
    const r = (H - pad) / 2, cx = W / 2, cy = H / 2;
    body = series.values.map((v, i) => {
      const slice = (Math.max(0, v) / total) * Math.PI * 2;
      const a0 = angle, a1 = angle + slice; angle = a1;
      if (slice >= Math.PI * 2 - 1e-6) return <circle key={i} cx={cx} cy={cy} r={r} fill={PALETTE[i % PALETTE.length]} />;
      const large = slice > Math.PI ? 1 : 0;
      const d = `M${cx},${cy} L${cx + r * Math.cos(a0)},${cy + r * Math.sin(a0)} A${r},${r} 0 ${large} 1 ${cx + r * Math.cos(a1)},${cy + r * Math.sin(a1)} Z`;
      return <path key={i} d={d} fill={PALETTE[i % PALETTE.length]}><title>{`${props.labels[i]}: ${v}`}</title></path>;
    });
  } else {
    const n = props.labels.length;
    const slot = (W - pad * 2) / n;
    const zero = y(0);
    body = <>
      <line x1={pad} x2={W - pad} y1={zero} y2={zero} stroke="currentColor" strokeOpacity={0.3} />
      {props.labels.map((l, i) => <text key={i} x={pad + slot * i + slot / 2} y={H - 8} fontSize={10} textAnchor="middle" fill="currentColor" opacity={0.7}>{l.length > 10 ? `${l.slice(0, 9)}…` : l}</text>)}
      {props.series.map((s, si) => props.kind === "bar"
        ? s.values.map((v, i) => {
          const w = (slot * 0.8) / props.series.length;
          const x = pad + slot * i + slot * 0.1 + w * si;
          return <rect key={`${si}-${i}`} x={x} y={Math.min(y(v), zero)} width={Math.max(1, w - 1)} height={Math.abs(zero - y(v))} rx={2} fill={PALETTE[si % PALETTE.length]}><title>{`${s.name}, ${props.labels[i]}: ${v}`}</title></rect>;
        })
        : <polyline key={si} fill="none" stroke={PALETTE[si % PALETTE.length]} strokeWidth={2}
          points={s.values.map((v, i) => `${pad + slot * i + slot / 2},${y(v)}`).join(" ")} />)}
    </>;
  }
  const legend = props.kind === "pie" ? props.labels : props.series.map((s) => s.name);
  return <figure className="n-card gen-ui gen-ui-chart">
    <Title text={props.title} />
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} style={{ width: "100%", maxWidth: W, height: "auto" }}>{body}</svg>
    <figcaption style={{ display: "flex", flexWrap: "wrap", gap: 12, fontSize: 12 }}>
      {legend.map((name, i) => <span key={i}><span aria-hidden style={{ display: "inline-block", width: 10, height: 10, background: PALETTE[i % PALETTE.length], borderRadius: 2, marginInlineEnd: 4 }} />{name}</span>)}
    </figcaption>
    <details style={{ fontSize: 12 }}><summary>{t("chat.ui.data")}</summary>
      <UiTable props={{ columns: ["", ...props.series.map((s) => s.name)], rows: props.labels.map((l, i) => [l, ...props.series.map((s) => s.values[i] ?? null)]) }} />
    </details>
  </figure>;
}

export function UiForm({ props, onAction }: { props: FormProps; onAction?: OnAction | undefined }) {
  const [sent, setSent] = React.useState(false);
  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const values: Record<string, unknown> = {};
    for (const field of props.fields) {
      if (field.type === "checkbox") values[field.name] = data.get(field.name) === "on";
      else if (field.type === "number") { const raw = data.get(field.name); values[field.name] = raw === "" || raw === null ? null : Number(raw); }
      else values[field.name] = data.get(field.name) ?? "";
    }
    setSent(true);
    onAction?.(`form:${props.title ?? "form"}`, values);
  }
  return <form className="n-card gen-ui gen-ui-form" onSubmit={submit}>
    <Title text={props.title} />
    <fieldset disabled={sent} style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: 8 }}>
      {props.fields.map((field) => {
        const common = { name: field.name, required: field.required ?? false, "aria-label": field.label };
        return <label key={field.name} style={{ display: "grid", gap: 4 }}>
          {field.type === "checkbox"
            ? <span><input type="checkbox" {...common} defaultChecked={field.value === true} /> {field.label}</span>
            : <>
              <span>{field.label}{field.required ? " *" : ""}</span>
              {field.type === "select"
                ? <select className="n-input" {...common} defaultValue={field.value === undefined ? undefined : String(field.value)}>{field.options!.map((o) => <option key={o} value={o}>{o}</option>)}</select>
                : field.type === "textarea"
                  ? <textarea className="n-input" {...common} rows={3} defaultValue={field.value === undefined ? undefined : String(field.value)} />
                  : <input className="n-input" type={field.type} {...common} defaultValue={field.value === undefined ? undefined : String(field.value)} />}
            </>}
        </label>;
      })}
      <div><button type="submit" className="n-btn dark">{sent ? t("chat.ui.sent") : props.submitLabel ?? t("chat.send")}</button></div>
    </fieldset>
  </form>;
}

const STATUS_ICON: Record<ProgressProps["items"][number]["status"], string> = { todo: "○", doing: "◐", done: "●", failed: "✕" };

export function UiProgress({ props }: { props: ProgressProps }) {
  const done = props.items.filter((i) => i.status === "done").length;
  return <div className="n-card gen-ui gen-ui-progress">
    <Title text={props.title} />
    <progress value={done} max={props.items.length} aria-label={t("chat.ui.doneOf", { done, total: props.items.length })} style={{ width: "100%" }} />
    <ul style={{ listStyle: "none", padding: 0, margin: "8px 0 0" }}>
      {props.items.map((item, i) => <li key={i} style={{ opacity: item.status === "done" ? 0.75 : 1, textDecoration: item.status === "done" ? "line-through" : undefined }}>
        <span aria-hidden style={{ marginInlineEnd: 6, color: item.status === "failed" ? "var(--ring-fail)" : undefined }}>{STATUS_ICON[item.status]}</span>
        {item.label}<span style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap" }}> ({t(`chat.ui.status.${item.status}`)})</span>
      </li>)}
    </ul>
  </div>;
}

/** Line diff by longest common subsequence; long inputs fall back to before/after blocks. */
export function diffLines(before: string, after: string): Array<{ kind: " " | "-" | "+"; text: string }> | null {
  const a = before.split("\n"), b = after.split("\n");
  if (a.length * b.length > 250_000) return null;
  const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: Array<{ kind: " " | "-" | "+"; text: string }> = [];
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { out.push({ kind: " ", text: a[i]! }); i++; j++; }
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) out.push({ kind: "-", text: a[i++]! });
    else out.push({ kind: "+", text: b[j++]! });
  }
  while (i < a.length) out.push({ kind: "-", text: a[i++]! });
  while (j < b.length) out.push({ kind: "+", text: b[j++]! });
  return out;
}

export function UiDiff({ props }: { props: DiffProps }) {
  const lines = diffLines(props.before, props.after);
  return <div className="n-card gen-ui gen-ui-diff">
    {props.path && <code style={{ display: "block", marginBottom: 8 }}>{props.path}</code>}
    {lines
      ? <pre style={{ margin: 0, fontSize: 12 }}>{lines.map((line, i) => <div key={i} style={{ background: line.kind === "+" ? "rgba(22,163,127,.15)" : line.kind === "-" ? "rgba(214,69,69,.15)" : undefined }}>{line.kind} {line.text}</div>)}</pre>
      : <><strong>{t("chat.ui.before")}</strong><pre>{props.before}</pre><strong>{t("chat.ui.after")}</strong><pre>{props.after}</pre></>}
  </div>;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024, u = 0;
  while (v >= 1024 && u < units.length - 1) { v /= 1024; u++; }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[u]}`;
}

export function UiFile({ props }: { props: FileProps }) {
  const safeUrl = props.url && (props.url.startsWith("https://") || (props.url.startsWith("/") && !props.url.startsWith("//"))) ? props.url : null;
  return <div className="n-soft gen-ui gen-ui-file">
    <Icon name="file" size={18} />
    <div style={{ minWidth: 0 }}>
      <strong style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis" }}>{props.name}</strong>
      <span style={{ fontSize: 12, opacity: 0.75 }}>{[props.mime, props.size !== undefined ? formatBytes(props.size) : null, props.path].filter(Boolean).join(" · ")}</span>
    </div>
    {safeUrl && <a href={safeUrl} target="_blank" rel="noopener noreferrer" className="n-btn small line n-push">{t("chat.open")}</a>}
  </div>;
}

export function UiMetrics({ props }: { props: MetricsProps }) {
  return <div className="n-card gen-ui gen-ui-metrics">
    <Title text={props.title} />
    <dl style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 12, margin: 0 }}>
      {props.items.map((item, i) => <div key={i}>
        <dt style={{ fontSize: 12, opacity: 0.75 }}>{item.label}</dt>
        <dd style={{ margin: 0, fontSize: 22, fontWeight: 600 }}>{cellText(item.value)}
          {item.delta && <span style={{ fontSize: 12, marginInlineStart: 6, color: item.delta.startsWith("-") ? "var(--ring-fail)" : item.delta.startsWith("+") ? "var(--t-green)" : "var(--t-grey)" }}>{item.delta}</span>}
        </dd>
      </div>)}
    </dl>
  </div>;
}

/** Where a chat's files live. The chat provides it; pictures are fetched with the reader's own access. */
export const ChatFilesContext = React.createContext<{ spaceId: string; projectId?: string | undefined; session: SessionCredentials } | null>(null);

/** A picture's path as a model gives it: relative, or the whole storage path with the bot's id in it. */
export function pictureLocation(raw: string): { path: string; projectId?: string } {
  const stored = /^\/?spaces\/[^/]+\/projects\/([^/]+)\/workspace\/(.+)$/.exec(raw);
  return stored ? { projectId: stored[1]!, path: stored[2]! } : { path: raw.replace(/^\/?(workspace\/)?/, "") };
}

/** A chat that names no bot keeps its files with the Space bot. */
async function readChatPicture(spaceId: string, projectId: string | undefined, path: string, session: SessionCredentials) {
  if (projectId) return readWorkspaceFile(spaceId, projectId, path, session);
  try { return await readAssistantFile(spaceId, path, session); }
  catch (error) {
    const spaceBot = (await listProjects(spaceId, session)).find((project) => project.role === "space");
    if (!spaceBot) throw error;
    return readWorkspaceFile(spaceId, spaceBot.id, path, session);
  }
}

/** A file from the chat's own workspace as a data address; `failed` when it is not there or not that kind. */
function useChatFile(filePath: string, kind: "image" | "audio") {
  const files = React.useContext(ChatFilesContext);
  const [src, setSrc] = React.useState<string | null>(null);
  const [failed, setFailed] = React.useState(false);
  const located = pictureLocation(filePath);
  const path = located.path;
  const spaceId = files?.spaceId, projectId = located.projectId ?? files?.projectId, token = files?.session.sessionToken, endUserId = files?.session.endUserId;
  React.useEffect(() => {
    let current = true;
    if (!spaceId || !token || !endUserId) return;
    const session = { sessionToken: token, endUserId };
    readChatPicture(spaceId, projectId, path, session)
      .then((file) => {
        if (!current) return;
        const type = file.content_type ?? "";
        if (!type.startsWith(`${kind}/`) || !file.content) { setFailed(true); return; }
        setSrc(file.encoding === "base64" ? `data:${type};base64,${file.content}` : `data:${type};charset=utf-8,${encodeURIComponent(file.content)}`);
      })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [spaceId, projectId, token, endUserId, path, kind]);
  return { src, path, unavailable: failed || !files };
}

export function UiImage({ props }: { props: ImageProps }) {
  const { src, path, unavailable } = useChatFile(props.path, "image");
  return <figure className="n-card gen-ui gen-ui-image">
    <Title text={props.title} />
    {src
      ? <img src={src} alt={props.alt ?? props.title ?? path} style={{ maxWidth: "100%", height: "auto", borderRadius: 4 }} />
      : <p style={{ margin: 0, fontSize: 13, opacity: 0.75 }}>{unavailable ? t("chat.ui.pictureMissing", { path }) : t("chat.ui.pictureLoading")}</p>}
  </figure>;
}

export function UiAudio({ props }: { props: AudioProps }) {
  const { src, path, unavailable } = useChatFile(props.path, "audio");
  return <figure className="n-card gen-ui gen-ui-audio">
    <Title text={props.title} />
    {src
      ? <audio controls src={src} aria-label={props.title ?? path} style={{ maxWidth: "100%" }} />
      : <p style={{ margin: 0, fontSize: 13, opacity: 0.75 }}>{unavailable ? t("chat.ui.soundMissing", { path }) : t("chat.ui.soundLoading")}</p>}
  </figure>;
}
/** The component registry: one renderer per whitelisted component. */
export function GenerativeUi({ render, onAction }: { render: UiRender; onAction?: OnAction | undefined }): React.ReactElement {
  switch (render.component) {
    case "table": return <UiTable props={render.props} />;
    case "chart": return <UiChart props={render.props} />;
    case "form": return <UiForm props={render.props} onAction={onAction} />;
    case "progress": return <UiProgress props={render.props} />;
    case "diff": return <UiDiff props={render.props} />;
    case "file": return <UiFile props={render.props} />;
    case "metrics": return <UiMetrics props={render.props} />;
    case "image": return <UiImage props={render.props} />;
    case "audio": return <UiAudio props={render.props} />;
  }
}
