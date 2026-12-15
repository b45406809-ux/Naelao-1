"use client";

// Space settings: the non-chat models. Every one runs on OpenRouter and defaults to the cheapest
// choice; a Space can switch each independently. Embeddings only offer models whose vectors have the
// same dimensions as the default, because the stored vector indexes cannot change size.

import * as React from "react";
import {
  DEFAULT_EMBEDDING_MODEL,
  DEFAULT_MEDIA_STT_MODEL,
  DEFAULT_TTS_MODEL,
  DEFAULT_VISION_MODEL,
  EMBEDDING_MODELS,
  STT_MODELS,
  TTS_MODELS,
  VISION_MODELS,
} from "@naelao/billing-core";
import { setMediaModel, type SessionCredentials } from "@/lib/api";

type Field = "sttModel" | "ttsModel" | "visionModel" | "embeddingModel";

const SAME_DIMENSION_EMBEDDINGS = Object.entries(EMBEDDING_MODELS)
  .filter(([, v]) => v.dimensions === EMBEDDING_MODELS[DEFAULT_EMBEDDING_MODEL]!.dimensions)
  .map(([id]) => id);

const label = (id: string) => id.replace(/^openrouter\//, "");

const ROWS: Array<{ field: Field; title: string; hint: string; options: readonly string[]; fallback: string }> = [
  { field: "sttModel", title: "Speech-to-text", hint: "Turns voice notes and calls into text.", options: STT_MODELS, fallback: DEFAULT_MEDIA_STT_MODEL },
  { field: "ttsModel", title: "Voice", hint: "Speaks replies aloud.", options: TTS_MODELS, fallback: DEFAULT_TTS_MODEL },
  { field: "visionModel", title: "Image reading", hint: "Reads images, screenshots and scanned pages.", options: VISION_MODELS, fallback: DEFAULT_VISION_MODEL },
  {
    field: "embeddingModel",
    title: "Embeddings (search)",
    hint: "Powers memory and semantic search. Only models with the same vector size as the default are offered, so existing indexes keep working.",
    options: SAME_DIMENSION_EMBEDDINGS,
    fallback: DEFAULT_EMBEDDING_MODEL,
  },
];

export function MediaModelsPanel({
  spaceId,
  creds,
  canEdit,
  current,
}: {
  spaceId: string;
  creds: SessionCredentials | null;
  canEdit: boolean;
  current: Partial<Record<Field, string | null | undefined>>;
}) {
  const [values, setValues] = React.useState<Partial<Record<Field, string | null | undefined>>>(current);
  const [busy, setBusy] = React.useState<Field | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  async function choose(field: Field, model: string, fallback: string) {
    if (!creds) return;
    setBusy(field);
    setError(null);
    try {
      await setMediaModel(spaceId, creds, field, model === fallback ? null : model);
      setValues((prev) => ({ ...prev, [field]: model === fallback ? null : model }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save the model.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="settings-block">
      {ROWS.map((row) => (
        <div className="settings-row" key={row.field}>
          <div>
            <div className="settings-row-label">{row.title}</div>
            <div className="settings-row-sub">{row.hint} Default: {label(row.fallback)}.</div>
          </div>
          {canEdit ? (
            <select
              aria-label={row.title}
              value={values[row.field] ?? row.fallback}
              disabled={busy === row.field}
              onChange={(event) => void choose(row.field, event.target.value, row.fallback)}
              style={{ maxWidth: 260, background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 8, padding: "9px 10px" }}
            >
              {row.options.map((id) => (
                <option key={id} value={id}>{label(id)}{id === row.fallback ? " (default)" : ""}</option>
              ))}
            </select>
          ) : (
            <span style={{ fontSize: 12, color: "var(--text2)" }}>{label(values[row.field] ?? row.fallback)}</span>
          )}
        </div>
      ))}
      {error && <p role="alert" className="settings-row-sub">{error}</p>}
    </div>
  );
}
