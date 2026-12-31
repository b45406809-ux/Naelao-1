"use client";

// Small pieces the bot panels share.

import { t } from "@/lib/i18n/screens/bots";
import * as React from "react";
import { rehearseBot, type Project, type RehearsalResult, type SessionCredentials } from "@/lib/api";
import { rehearsalStepReason, rehearsalStepTitle } from "@/lib/rehearsal-format";
import { roleAtLeast } from "@/lib/roles";
import { BotTile, RIBBON_ARTS, TILE_INK, avatarLook } from "../../avatar";
import { Button, Field, Input, Note, Ring, Rows, Row, plainError, radioKeys, useFeedback } from "../../kit";
import { useShell } from "../../shell/ShellData";

export interface Scope { spaceId: string; session: SessionCredentials }

/** Who may change what in the open Space. */
export function useRights(bot?: Project) {
  const { space, session } = useShell();
  const admin = roleAtLeast(space?.role, "admin");
  const mine = Boolean(bot && bot.created_by === session.endUserId);
  return { admin, mine, edit: admin || mine || Boolean(bot?.viewer_can_pause) };
}

/** Runs one change at a time and says plainly when it fails. */
export function useAct() {
  const { say } = useFeedback();
  const [busy, setBusy] = React.useState("");
  const [error, setError] = React.useState("");
  const act = async (id: string, run: () => Promise<unknown>, done?: string, undo?: () => void): Promise<boolean> => {
    if (busy) return false;
    setBusy(id); setError("");
    try { await run(); if (done) say(done, undo); return true; } catch (cause) { setError(plainError(cause)); return false; } finally { setBusy(""); }
  };
  return { busy, error, setError, act };
}

const SHAPES = ["fold", "letter", ...RIBBON_ARTS] as const;
const COLOR_LABEL: Record<string, string> = Object.defineProperties({}, Object.fromEntries((["orange", "blue", "teal", "green", "purple", "yellow", "pink", "sky"] as const).map((key) => [key, { get: () => t(`bots.c.${key}`) }])));
const SHAPE_LABEL: Record<string, string> = Object.defineProperties({}, Object.fromEntries((["fold", "letter", "wings", "cheer", "knot", "ring", "wave", "cat", "horns", "hood", "heart", "moustache", "cheeky", "sprout"] as const).map((key) => [key, { get: () => t(`bots.s.${key}`) }])));

/** A bot's picture: a shape in a colour, kept as `ribbon:<shape>:<colour>`. */
export function AvatarPicker({ id, name, value, onPick, disabled }: { id: string; name: string; value: string | null | undefined; onPick: (key: string) => void; disabled?: boolean | undefined }) {
  const look = avatarLook(id, value);
  const stored = value?.startsWith("ribbon:") ? value.split(":")[2] : undefined;
  const color = stored && stored in TILE_INK ? stored : Object.keys(TILE_INK).find((key) => TILE_INK[key] === look.ink) ?? "orange";
  const pick = { background: "none", border: 0, padding: 2, borderRadius: 13, display: "inline-flex", cursor: "pointer" } as const;
  return (
    <div className="n-stack" style={{ gap: 10 }}>
      <div className="n-line" role="radiogroup" aria-label={t("bots.picture")} onKeyDown={radioKeys} style={{ gap: 6 }}>
        {SHAPES.map((shape) => (
          <button key={shape} type="button" role="radio" aria-checked={look.art === shape} tabIndex={look.art === shape ? 0 : -1} aria-label={SHAPE_LABEL[shape] ?? shape} title={SHAPE_LABEL[shape] ?? shape} disabled={disabled} onClick={() => onPick(`ribbon:${shape}:${color}`)}
            style={{ ...pick, boxShadow: look.art === shape ? "0 0 0 2px var(--ink)" : "none" }}>
            <BotTile id={id} name={name || t("bots.new")} avatarKey={`ribbon:${shape}:${color}`} size={36} />
          </button>
        ))}
      </div>
      <div className="n-line" role="radiogroup" aria-label={t("bots.colour")} onKeyDown={radioKeys} style={{ gap: 8 }}>
        {Object.entries(TILE_INK).map(([key, ink]) => (
          <button key={key} type="button" role="radio" aria-checked={color === key} tabIndex={color === key ? 0 : -1} aria-label={COLOR_LABEL[key] ?? key} title={COLOR_LABEL[key] ?? key} disabled={disabled} onClick={() => onPick(`ribbon:${look.art}:${key}`)}
            style={{ ...pick, padding: 3, borderRadius: 99, boxShadow: color === key ? "0 0 0 2px var(--ink)" : "none" }}>
            <span style={{ width: 20, height: 20, borderRadius: 99, background: ink }} />
          </button>
        ))}
      </div>
    </div>
  );
}

/** A number that saves when you leave it. Zero means there is no limit. */
export function NumberRow({ title, sub, value, max = 1_000_000, unit, disabled, onSave }: { title: string; sub?: React.ReactNode; value: number; max?: number; unit: string; disabled?: boolean | undefined; onSave: (next: number) => void }) {
  const [draft, setDraft] = React.useState(value ? String(value) : "");
  React.useEffect(() => setDraft(value ? String(value) : ""), [value]);
  const save = () => {
    const next = Math.min(max, Math.max(0, Math.round(Number(draft) || 0)));
    setDraft(next ? String(next) : "");
    if (next !== value) onSave(next);
  };
  return (
    <Row title={title} sub={sub}>
      <Input inputMode="numeric" value={draft} disabled={disabled} placeholder={t("bots.noLimit")} aria-label={`${title}, ${unit}`} style={{ width: 104, textAlign: "end" }}
        onChange={(event) => setDraft(event.target.value.replace(/\D/g, ""))} onBlur={save} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
    </Row>
  );
}

/** Plans a request with the real bot, with every action held back. It uses credits, so it only runs when pressed. */
export function Rehearse({ spaceId, session, name, projectId, agentId }: Scope & { name: string; projectId?: string | undefined; agentId?: string | undefined }) {
  const [prompt, setPrompt] = React.useState("");
  const [result, setResult] = React.useState<RehearsalResult | null>(null);
  const { busy, error, act } = useAct();
  return (
    <form className="n-stack" onSubmit={(event) => { event.preventDefault(); if (prompt.trim()) void act("run", async () => setResult(await rehearseBot(spaceId, session, { prompt: prompt.trim(), bot_name: name, ...(projectId ? { project_id: projectId } : {}), ...(agentId ? { agent_id: agentId } : {}) }))); }}>
      <Field label={t("bots.ask.label", { name })} hint={t("bots.ask.hint")}>
        <Input value={prompt} maxLength={2000} onChange={(event) => setPrompt(event.target.value)} disabled={Boolean(busy)} />
      </Field>
      <span><Button type="submit" tone="line" icon="play" busy={Boolean(busy)} disabled={!prompt.trim()}>{result ? t("bots.again") : t("bots.tryIt")}</Button></span>
      {error && <Note tone="bad">{error}</Note>}
      {result && (
        <div className="n-stack" role="status">
          {result.steps.length > 0 && <Rows label={t("bots.would")}>{result.steps.map((step, index) => <Row key={index} lead={<Ring state={step.mode === "asks_you" ? "waiting" : "done"} />} title={rehearsalStepTitle(step)} sub={step.mode === "asks_you" ? t("bots.wouldAsk") : rehearsalStepReason(step)} />)}</Rows>}
          <p className="n-lead">{result.summary}</p>
          {result.error && <Note tone="warn">{t("bots.stoppedEarly", { error: result.error })}</Note>}
        </div>
      )}
    </form>
  );
}
