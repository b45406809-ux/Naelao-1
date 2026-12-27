"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { ALLOWED_MODELS, effortOptionsForModel, type EffortLevel } from "@naelao/billing-core";
import { modelLabel } from "../ModelSelector";
import { accessForCatalogModel, formatUsdPer1M, searchCatalogModels, type ModelCatalogResponse } from "@/lib/model-catalog";
import "@/app/live-canvas-model-selector.css";

/** Set by ChatCanvas: the host is a direct canvas child, separate from all layout slots. */
export const LiveCanvasModelHost = React.createContext<HTMLDivElement | null>(null);

interface LiveCanvasModelSelectorProps {
  model: string;
  effort: EffortLevel;
  catalog: ModelCatalogResponse | null;
  recentAverageCredits: number | null;
  estimatedRequestCredits: number | null;
  onModelChange: (model: string) => void;
  onEffortChange: (effort: EffortLevel) => void;
}

export function LiveCanvasModelSelector({
  model, effort, catalog, recentAverageCredits, estimatedRequestCredits, onModelChange, onEffortChange,
}: LiveCanvasModelSelectorProps) {
  const host = React.useContext(LiveCanvasModelHost);
  const [open, setOpen] = React.useState(false);
  const [browseAll, setBrowseAll] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const dialogId = React.useId();
  const titleId = dialogId + "-title";
  const trigger = React.useRef<HTMLButtonElement>(null);
  const closeButton = React.useRef<HTMLButtonElement>(null);
  const dialog = React.useRef<HTMLElement>(null);

  const close = React.useCallback((restoreFocus: boolean) => {
    setOpen(false);
    setBrowseAll(false);
    setQuery("");
    if (restoreFocus) trigger.current?.focus();
  }, []);

  React.useEffect(() => {
    if (!open || !host) return;
    closeButton.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (event.target instanceof Node && (dialog.current?.contains(event.target) || trigger.current === event.target)) {
        event.preventDefault();
        close(true);
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      if (!dialog.current?.contains(event.target) && !trigger.current?.contains(event.target)) close(false);
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open, host, close]);

  const effortOptions = effortOptionsForModel(model);
  const effortLabel = effortOptions.find((option) => option.level === effort)?.label ?? effort;
  const selectedLabel = catalog?.plan_models.find((entry) => entry.model === model)?.label
    ?? catalog?.models.find((entry) => entry.model === model)?.name ?? modelLabel(model);
  const fullCatalog = browseAll && catalog?.catalog_available ? catalog : null;
  const rows = fullCatalog
    ? searchCatalogModels(fullCatalog.models, query).map((entry) => {
        const access = accessForCatalogModel(fullCatalog.plan_tier, entry);
        return {
          model: entry.model, label: entry.name, detail: access.allowed ? entry.id : access.message,
          price: formatUsdPer1M(entry.inUsdPer1M) + " / " + formatUsdPer1M(entry.outUsdPer1M),
          allowed: access.allowed,
        };
      })
    : catalog?.plan_models.length
      ? catalog.plan_models.map((entry) => ({
          model: entry.model, label: entry.label, detail: entry.bestFor,
          price: formatUsdPer1M(entry.listInUsdPer1M) + " / " + formatUsdPer1M(entry.listOutUsdPer1M),
          allowed: true,
        }))
      : ALLOWED_MODELS.map((candidate) => ({ model: candidate, label: modelLabel(candidate), detail: "", price: "", allowed: true }));

  if (!host) return null;

  return (
    <>
      <button
        type="button"
        ref={trigger}
        className="lp-cv-model-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        onClick={() => open ? close(true) : setOpen(true)}
      >
        <svg width="14" height="14" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
          <path d="M9 2.5 10.5 7l4.5 2-4.5 1.5L9 15l-1.5-4.5L3 9 7.5 7z" />
        </svg>
        <span>{selectedLabel}</span>
        <small>{effortLabel}</small>
        <span className="naelao-sr-only">, choose model and effort</span>
      </button>
      {open && createPortal(
        <section ref={dialog} className="lp-cv-model-panel" role="dialog" aria-labelledby={titleId} id={dialogId}>
          <header className="lp-cv-model-top">
            <div>
              <h2 id={titleId}>Model &amp; effort</h2>
              <p>For your next message in this chat</p>
            </div>
            <button ref={closeButton} type="button" className="lp-cv-model-close" aria-label="Close model selector" onClick={() => close(true)}>×</button>
          </header>
          <div className="lp-cv-model-body">
            <dl className="lp-cv-model-cost" aria-live="polite">
              <div><dt>Recent actual average</dt><dd>{recentAverageCredits === null ? "No recent usage data" : recentAverageCredits.toFixed(4) + " credits per run (30 days)"}</dd></div>
              <div><dt>Catalog estimate</dt><dd>{estimatedRequestCredits === null ? "Current estimate unavailable" : "≈ " + estimatedRequestCredits.toFixed(4) + " credits (draft + ~1,000 response tokens)"}</dd></div>
            </dl>
            <div className="lp-cv-model-effort" role="group" aria-label="Effort">
              {effortOptions.map((option) => (
                <button key={option.level} type="button" aria-pressed={option.level === effort} onClick={() => onEffortChange(option.level)}>{option.label}</button>
              ))}
            </div>
            <div className="lp-cv-model-listhead">
              <strong>{fullCatalog ? "All models" : catalog?.plan_models.length ? "Recommended models" : "Available models"}</strong>
              {catalog?.catalog_available && <button type="button" onClick={() => { setBrowseAll((current) => !current); setQuery(""); }}>{browseAll ? "Recommended only" : "Browse all"}</button>}
            </div>
            {fullCatalog && (
              <>
                <input className="lp-cv-model-search" type="search" aria-label="Search models" placeholder="Search models…" value={query} onChange={(event) => setQuery(event.target.value)} />
                {fullCatalog.catalog_stale && <p className="lp-cv-model-note" role="status">Showing cached catalog prices.</p>}
              </>
            )}
            {rows.some((row) => row.price) && <p className="lp-cv-model-note">USD per million input / output tokens</p>}
            <div className="lp-cv-model-list">
              {rows.map((row) => (
                <div key={row.model} className="lp-cv-model-row">
                  <button
                    type="button"
                    aria-pressed={row.model === model}
                    disabled={!row.allowed}
                    onClick={() => onModelChange(row.model)}
                  >
                    <span><strong>{row.label}</strong>{row.detail && <small>{row.detail}</small>}</span>
                    <span className="lp-cv-model-price">{row.price}{row.model === model && <span aria-hidden="true"> ✓</span>}</span>
                  </button>
                </div>
              ))}
              {rows.length === 0 && <p className="lp-cv-model-note" role="status">No models match.</p>}
            </div>
          </div>
        </section>,
        host,
      )}
    </>
  );
}
