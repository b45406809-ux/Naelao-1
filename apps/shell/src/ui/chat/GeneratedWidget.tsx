"use client";

// Small controls a bot can place in a reply. The value is checked before anything is drawn.

import * as React from "react";
import { t } from "@/lib/i18n/screens/chat";
import { validateGeneratedWidget, type GeneratedWidget as Widget } from "@naelao/agent-sdk";
import { Bar, Button, Field, Input, Note, SearchField } from "../kit";

export function GeneratedWidget({ value, onAction }: { value: unknown; onAction?: (widgetId: string, value: unknown) => void }) {
  let widget: Widget;
  try { widget = validateGeneratedWidget(value); } catch { return <Note tone="bad">{t("chat.widget.blocked")}</Note>; }
  const emit = (next: unknown) => {
    onAction?.(widget.id, next);
    window.dispatchEvent(new CustomEvent("naelao:widget-action", { detail: { widgetId: widget.id, value: next } }));
  };
  switch (widget.type) {
    case "datetime": return <Field label={widget.label}><Input type="datetime-local" defaultValue={widget.value} min={widget.min} max={widget.max} onChange={(event) => emit(event.currentTarget.value)} /></Field>;
    case "range": return <Field label={widget.label}><input type="range" min={widget.min} max={widget.max} step={widget.step} defaultValue={widget.value} onChange={(event) => emit(Number(event.currentTarget.value))} /></Field>;
    case "multi_select": return (
      <fieldset className="n-card" style={{ margin: 0 }}><legend className="n-sr">{widget.label}</legend><strong aria-hidden="true">{widget.label}</strong>
        <span className="n-line">{widget.options.map((option) => <label key={option} className="n-chip"><input type="checkbox" defaultChecked={widget.selected?.includes(option)} onChange={(event) => emit({ option, selected: event.currentTarget.checked })} />{option}</label>)}</span>
      </fieldset>);
    case "decision_table": return <DecisionTable widget={widget} />;
    default: return (
      <article className="n-card"><strong>{widget.title}</strong>{widget.description && <p>{widget.description}</p>}{widget.progress !== undefined && <Bar value={widget.progress} label={widget.title} />}
        <span><Button tone="dark" onClick={() => emit(widget.action)}>{widget.action === "approve" ? t("chat.widget.approve") : t("chat.widget.goBack")}</Button></span></article>);
  }
}

function DecisionTable({ widget }: { widget: Extract<Widget, { type: "decision_table" }> }) {
  const [query, setQuery] = React.useState("");
  const [sort, setSort] = React.useState(widget.columns[0] ?? "");
  const rows = widget.rows.filter((row) => JSON.stringify(row).toLowerCase().includes(query.toLowerCase())).sort((a, b) => String(a[sort] ?? "").localeCompare(String(b[sort] ?? "")));
  return (
    <div className="n-card"><SearchField value={query} onChange={setQuery} placeholder={t("chat.widget.filter")} />
      <div style={{ overflowX: "auto" }}><table className="n-table"><thead><tr>{widget.columns.map((column) => <th key={column}><button type="button" className="n-link" onClick={() => setSort(column)}>{column}</button></th>)}</tr></thead>
        <tbody>{rows.map((row, index) => <tr key={index}>{widget.columns.map((column) => <td key={column}>{String(row[column] ?? "")}</td>)}</tr>)}</tbody></table></div>
    </div>);
}
