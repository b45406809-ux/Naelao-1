"use client";

// The plan's ten curated models (price snapshot, "best for") with a "Show more models" link that
// opens a searchable dialog over the full cached OpenRouter catalog. Selection outside the plan's
// ten is offered only when the plan's price ceiling permits; otherwise the reason and an upgrade
// hint are shown instead of a select button. The server re-checks on save and on every run.
import * as React from "react";
import { createPortal } from "react-dom";
import type { PlanCatalogModel } from "@naelao/billing-core";
import { accessForCatalogModel, formatUsdPer1M, searchCatalogModels, type ModelCatalogResponse } from "@/lib/model-catalog";

export function PlanModelList({ catalog, selectedModel, onSelect, compact, browseOnly }: {
  catalog: ModelCatalogResponse;
  selectedModel: string;
  onSelect: (model: string) => void;
  compact?: boolean;
  /** List and search only (no Select buttons), for informational surfaces such as Spaces. */
  browseOnly?: boolean;
}) {
  const [showMore, setShowMore] = React.useState(false);
  return (
    <div data-testid="plan-model-list">
      <div style={{ fontSize: 11, color: "var(--text3)", padding: "2px 0 6px" }}>
        {catalog.plan_tier} plan: 10 recommended models. Prices are USD per 1M input / output tokens (snapshot {catalog.plan_snapshot_date}); requests route to the cheapest provider.
      </div>
      {catalog.plan_models.map((m) => (
        <PlanModelRow key={m.model} entry={m} active={m.model === selectedModel} {...(compact ? { compact } : {})} onSelect={onSelect} />
      ))}
      <button type="button" className="plan-model-show-more" onClick={() => setShowMore(true)}
        style={{ marginTop: 8, background: "none", border: "none", padding: 0, color: "var(--accent)", cursor: "pointer", fontSize: 12.5, textDecoration: "underline" }}>
        Show more models
      </button>
      {showMore && <ShowMoreModelsDialog catalog={catalog} selectedModel={selectedModel} {...(browseOnly ? { browseOnly } : {})} onSelect={(model) => { setShowMore(false); onSelect(model); }} onClose={() => setShowMore(false)} />}
    </div>
  );
}

export function PlanModelRow({ entry, active, onSelect, compact }: { entry: PlanCatalogModel; active: boolean; onSelect: (model: string) => void; compact?: boolean }) {
  return (
    <button type="button" data-model={entry.model} onClick={() => onSelect(entry.model)}
      style={{ display: "flex", width: "100%", justifyContent: "space-between", alignItems: "flex-start", gap: 8, padding: "7px 8px", borderRadius: 8, border: "none",
        background: active ? "var(--accent-dim)" : "transparent", color: "var(--text)", fontSize: 13, cursor: "pointer", textAlign: "left" }}>
      <span>
        <span>{entry.label}</span>
        {entry.isDefault && <span style={{ marginLeft: 6, fontSize: 10.5, color: "var(--accent)", fontWeight: 600 }}>DEFAULT</span>}
        {!compact && <span style={{ display: "block", fontSize: 11.5, color: "var(--text3)" }}>Best for: {entry.bestFor}</span>}
      </span>
      <span style={{ color: "var(--text3)", fontSize: 10.5, whiteSpace: "nowrap" }}>
        {formatUsdPer1M(entry.listInUsdPer1M)} / {formatUsdPer1M(entry.listOutUsdPer1M)}{active ? " ✓" : ""}
      </span>
    </button>
  );
}

export function ShowMoreModelsDialog({ catalog, selectedModel, onSelect, onClose, browseOnly }: {
  browseOnly?: boolean;
  catalog: ModelCatalogResponse;
  selectedModel: string;
  onSelect: (model: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = React.useState("");
  const results = React.useMemo(() => searchCatalogModels(catalog.models, query), [catalog.models, query]);
  // Rendered into <body>: inside a side panel (backdrop-filter / transform) a fixed overlay would be
  // clipped to that panel instead of covering the page.
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  const dialog = (
    <div role="dialog" aria-modal="true" aria-label="All OpenRouter models" data-model-catalog-dialog onClick={onClose}
      style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.45)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 12 }}>
      <div onClick={(event) => event.stopPropagation()}
        style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: "var(--radius-sm)", width: "min(640px, 100%)", maxHeight: "min(80vh, calc(100dvh - 24px))", boxShadow: "var(--shadow-lg)", display: "flex", flexDirection: "column", padding: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
          <strong>All OpenRouter models</strong>
          <button type="button" onClick={onClose} aria-label="Close" style={{ background: "none", border: "none", color: "var(--text2)", cursor: "pointer", fontSize: 16 }}>×</button>
        </div>
        <input type="search" autoFocus placeholder="Search models…" value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Search models"
          style={{ width: "100%", padding: "8px 10px", border: "1px solid var(--border)", borderRadius: 8, background: "var(--bg)", color: "var(--text)", fontSize: 13 }} />
        {!catalog.catalog_available && <p role="status" style={{ fontSize: 12 }}>The full catalog is temporarily unavailable. Your plan's recommended models are still listed.</p>}
        {catalog.catalog_stale && <p role="status" style={{ fontSize: 11.5, color: "var(--text3)" }}>Showing a cached catalog from {catalog.catalog_observed_at}.</p>}
        <div style={{ overflowY: "auto", marginTop: 8 }}>
          {results.map((m) => {
            const access = accessForCatalogModel(catalog.plan_tier, m);
            return (
              <div key={m.model} data-model={m.model} style={{ display: "flex", justifyContent: "space-between", gap: 8, padding: "6px 4px", borderBottom: "1px solid var(--border)", fontSize: 13 }}>
                <span>
                  <span>{m.name}</span>{m.model === selectedModel && <span style={{ marginLeft: 6, color: "var(--accent)" }}>✓</span>}
                  <span style={{ display: "block", fontSize: 11, color: "var(--text3)" }}>
                    {m.id} · {formatUsdPer1M(m.inUsdPer1M)} / {formatUsdPer1M(m.outUsdPer1M)} per 1M{m.contextLength ? ` · ${Math.round(m.contextLength / 1000)}k context` : ""}
                  </span>
                  {!access.allowed && <span style={{ display: "block", fontSize: 11, color: "var(--text3)" }}>{access.message}{access.upgradeTo ? ` (${access.upgradeTo} plan)` : ""}</span>}
                </span>
                {browseOnly ? null : access.allowed
                  ? <button type="button" className="dock-pill" style={{ alignSelf: "center", flex: "none", padding: "6px 12px", borderRadius: 999 }} onClick={() => onSelect(m.model)}>Select</button>
                  : <span aria-label="Not available on this plan" style={{ fontSize: 11, color: "var(--text3)", whiteSpace: "nowrap" }}>Upgrade</span>}
              </div>
            );
          })}
          {results.length === 0 && <p style={{ fontSize: 12.5, color: "var(--text3)" }}>No models match.</p>}
        </div>
      </div>
    </div>
  );
  return typeof document === "undefined" ? dialog : createPortal(dialog, document.body);
}
