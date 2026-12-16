import * as React from "react";
import { ALLOWED_MODELS, effortOptionsForModel, type EffortLevel } from "@naelao/billing-core";
import { modelLabel } from "../ModelSelector";
import { PlanModelList } from "../PlanModelPicker";
import type { ModelCatalogResponse } from "@/lib/model-catalog";
import { useIsMobile } from "../live/MobileChrome";

export function LiveHeaderModelPicker({
  model, effort, catalog, onModelChange, onEffortChange,
}: {
  model: string;
  effort: EffortLevel;
  catalog: ModelCatalogResponse | null;
  onModelChange: (model: string) => void;
  onEffortChange: (effort: EffortLevel) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const isMobile = useIsMobile();
  React.useEffect(() => {
    if (!open) return;
    const insideCatalogDialog = (target: EventTarget | null) =>
      target instanceof Element && target.closest("[data-model-catalog-dialog]") !== null;
    const onPointerDown = (event: PointerEvent) => {
      if (!insideCatalogDialog(event.target) && !rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || insideCatalogDialog(event.target)) return;
      setOpen(false);
      rootRef.current?.querySelector("button")?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);
  const effortOptions = effortOptionsForModel(model);
  return (
    <div ref={rootRef} style={{ position: "relative", display: "inline-flex" }}>
      <button type="button" className="lpc-iconbtn" aria-label="Choose model and effort" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        {modelLabel(model)} <span aria-hidden="true">· {effortOptions.find((option) => option.level === effort)?.label ?? effort}⌄</span>
      </button>
      {open && <div role="dialog" aria-label="Choose model and effort" style={{ position: isMobile ? "fixed" : "absolute", zIndex: 50, top: isMobile ? 56 : "calc(100% + 6px)", left: isMobile ? 12 : "auto", right: isMobile ? 12 : 0, width: isMobile ? "auto" : "min(360px, calc(100vw - 24px))", maxHeight: "min(70vh, 520px)", overflowY: "auto", padding: 12, border: "1px solid var(--border)", borderRadius: "var(--radius-sm)", background: "var(--surface)", boxShadow: "var(--shadow-md)" }}>
        <strong style={{ display: "block", marginBottom: 6, fontSize: 13 }}>Choose a model</strong>
        {catalog ? <PlanModelList catalog={catalog} selectedModel={model} onSelect={(nextModel) => { onModelChange(nextModel); setOpen(false); }} /> : (
          <div>{ALLOWED_MODELS.map((candidate) => <button key={candidate} type="button" onClick={() => { onModelChange(candidate); setOpen(false); }} style={{ display: "block", width: "100%", padding: "7px 8px", textAlign: "left", color: "var(--text)", background: candidate === model ? "var(--accent-dim)" : "transparent", border: 0, cursor: "pointer" }}>{modelLabel(candidate)}{candidate === model ? " ✓" : ""}</button>)}</div>
        )}
        <div style={{ borderTop: "1px solid var(--border)", marginTop: 8, paddingTop: 8 }}>
          <strong style={{ display: "block", marginBottom: 6, fontSize: 12 }}>Effort</strong>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>{effortOptions.map((option) => <button key={option.level} type="button" aria-pressed={option.level === effort} onClick={() => onEffortChange(option.level)} style={{ border: `1px solid ${option.level === effort ? "var(--accent)" : "var(--border)"}`, borderRadius: 999, padding: "4px 8px", color: option.level === effort ? "var(--accent)" : "var(--text2)", background: option.level === effort ? "var(--accent-dim)" : "transparent", cursor: "pointer", fontSize: 12 }}>{option.label}</button>)}</div>
        </div>
      </div>}
    </div>
  );
}
