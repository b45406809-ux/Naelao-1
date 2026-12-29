"use client";

// A Claude-Code-style model + capability config picker for the chat input bar: pick a model, and
// — only for the models that actually support it (billing-core's MODEL_CAPABILITIES, researched
// per-model; see that file's header for what's confirmed
// vs. inferred) — a reasoning-effort/thinking control. A model with no configurable reasoning mode
// (most of them, including the default, GLM 5.3 Flash) simply shows no such
// control, rather than a dead/disabled one.

import * as React from "react";
import { ALLOWED_MODELS, benchmarkForModel, capabilityForModel, labelForCatalogModel } from "@naelao/billing-core";
import { PlanModelList } from "./PlanModelPicker";
import type { ModelCatalogResponse } from "@/lib/model-catalog";

const MODEL_LABELS: Record<string, string> = {
  "openrouter/z-ai/glm-5.3-flash": "GLM 5.3 Flash",
  "openrouter/deepseek/deepseek-v4.1-flash-1017": "DeepSeek V4.1 Flash",
  "openrouter/deepseek/deepseek-v4.1-flash-1214": "DeepSeek V4.1 Flash 1214",
  "openrouter/anthropic/claude-haiku-5.5": "Claude Haiku 5.5",
  "openrouter/anthropic/claude-sonnet-5.5": "Claude Sonnet 5.5",
  "openrouter/anthropic/claude-opus-5.5": "Claude Opus 5.5",
};

export function modelLabel(model: string): string {
  return MODEL_LABELS[model] ?? labelForCatalogModel(model) ?? (model.startsWith("openrouter/") ? model.slice("openrouter/".length) : model);
}

const LEVEL_LABELS: Record<string, string> = {
  off: "Off", on: "On", light: "Light", deep: "Deep", low: "Low", medium: "Medium", high: "High", max: "Max",
};

export function ModelSelector({
  model,
  reasoningLevel,
  onChange,
  catalog,
}: {
  /** The plan's curated catalog (GET /v1/models/catalog); when absent the built-in list is shown. */
  catalog?: ModelCatalogResponse | null;
  model: string;
  reasoningLevel: string | null;
  /** Called whenever either the model or the reasoning level changes. Switching model always
   *  re-picks a level (the first one the new model offers, or null when it offers none) — a level
   *  chosen for the PREVIOUS model may not even be valid for the new one. */
  onChange: (model: string, reasoningLevel: string | null) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const capability = capabilityForModel(model);

  React.useEffect(() => {
    if (!open) return;
    function onDocClick(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open]);

  return (
    <div ref={rootRef} style={{ position: "relative" }}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="Planner model and reasoning effort"
        style={{
          display: "inline-flex", alignItems: "center", gap: 6, height: 28, padding: "0 10px",
          borderRadius: 999, border: "1px solid var(--border)", background: "transparent",
          color: "var(--text2)", fontSize: 12.5, fontWeight: 500, cursor: "pointer",
        }}
      >
        <span>{modelLabel(model)}</span>
        {capability.reasoningLevels.length > 0 && reasoningLevel && (
          <span
            style={{
              fontSize: 10.5, color: "var(--accent)", background: "var(--accent-dim)",
              borderRadius: 6, padding: "1px 6px", fontWeight: 600,
            }}
          >
            {LEVEL_LABELS[reasoningLevel] ?? reasoningLevel}
          </span>
        )}
        <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth={1.5}>
          <path d="M3 4.5L6 7.5L9 4.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open && (
        <div
          role="menu"
          style={{
            position: "absolute", bottom: "calc(100% + 6px)", left: 0, minWidth: 250,
            maxHeight: 340, overflowY: "auto", background: "var(--surface)",
            border: "1px solid var(--border)", borderRadius: "var(--radius-sm)",
            boxShadow: "var(--shadow-md)", zIndex: 40, padding: 6,
          }}
        >
          <div style={{ fontSize: 11, fontWeight: 600, color: "var(--text3)", textTransform: "uppercase", letterSpacing: 0.4, padding: "4px 8px" }}>
            Model · relative cost
          </div>
          {catalog ? (
            <PlanModelList catalog={catalog} selectedModel={model} onSelect={(m) => { const cap = capabilityForModel(m); onChange(m, cap.reasoningLevels[0] ?? null); }} compact />
          ) : ALLOWED_MODELS.map((m) => (
            (() => {
              const benchmark = benchmarkForModel(m);
              const tier = benchmark?.costTier ?? "standard";
              const basis = benchmark?.costBasis ?? "estimated";
              return (
                <button
                  key={m}
                  type="button"
                  title={benchmark ? `${tier} relative cost (${basis}): ${benchmark.costNote}` : "Cost tier unavailable; treated as standard for display."}
                  onClick={() => {
                    const cap = capabilityForModel(m);
                    onChange(m, cap.reasoningLevels.length > 0 ? (cap.reasoningLevels[0] ?? null) : null);
                  }}
                  style={{
                    display: "flex", width: "100%", alignItems: "center", justifyContent: "space-between",
                    gap: 8, padding: "7px 8px", borderRadius: 8, border: "none",
                    background: m === model ? "var(--accent-dim)" : "transparent",
                    color: "var(--text)", fontSize: 13, cursor: "pointer", textAlign: "left",
                  }}
                >
                  <span>{modelLabel(m)}</span>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 7, color: "var(--text3)", fontSize: 10.5, whiteSpace: "nowrap" }}>
                    <span>{tier}</span>
                    <span>{basis}</span>
                    {m === model && <span style={{ color: "var(--accent)", fontSize: 13 }}>✓</span>}
                  </span>
                </button>
              );
            })()
          ))}
          <div style={{ fontSize: 11, lineHeight: 1.4, color: "var(--text3)", padding: "6px 8px 4px" }}>
            Relative tiers are estimates, not a per-run quote. Actual usage is billed from the model's recorded token usage; cost varies with input, output, and reasoning.
          </div>

          {capability.reasoningLevels.length > 0 ? (
            <>
              <div style={{ height: 1, background: "var(--border)", margin: "6px 4px" }} />
              <div style={{ fontSize: 11, fontWeight: 600, color: "var(--text3)", textTransform: "uppercase", letterSpacing: 0.4, padding: "4px 8px" }}>
                Reasoning effort
              </div>
              <div style={{ display: "flex", gap: 4, padding: "2px 8px 6px" }}>
                {capability.reasoningLevels.map((level) => (
                  <button
                    key={level}
                    type="button"
                    onClick={() => onChange(model, level)}
                    style={{
                      flex: 1, padding: "6px 0", borderRadius: 7,
                      border: `1px solid ${level === reasoningLevel ? "var(--accent)" : "var(--border)"}`,
                      background: level === reasoningLevel ? "var(--accent-dim)" : "transparent",
                      color: level === reasoningLevel ? "var(--accent)" : "var(--text2)",
                      fontSize: 12, fontWeight: 500, cursor: "pointer",
                    }}
                  >
                    {LEVEL_LABELS[level] ?? level}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <div style={{ fontSize: 11.5, color: "var(--text3)", padding: "6px 8px 4px" }}>
              This model has no configurable reasoning mode.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
