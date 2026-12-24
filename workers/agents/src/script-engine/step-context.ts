import { detectDisguisedInjection } from "@naelao/moderation";
import { estimateUtf8Tokens } from "./token-estimate.js";

/**
 * In-loop step compaction — what makes an unbounded agent loop actually possible.
 *
 * The gap this closes
 * -------------------
 * The loop fed EVERY step it had taken back into the reasoner payload as `steps_so_far`, growing
 * forever. Each observation is capped at 2000 chars (~500 tokens), so twenty steps is ~10k tokens
 * of history alone — and this platform's default model (GLM 5.3 Flash on OpenRouter,
 * `openrouter/z-ai/glm-5.3-flash`) has a bounded window; see billing-core's MODEL_CONTEXT_WINDOWS.
 *
 * That is the actual reason the loop was capped at six steps. Raising the cap without this module
 * does not remove the limit, it just moves the failure: instead of "ran 6 steps without reaching an
 * answer" the agent would overflow its context somewhere around step twenty-five and every
 * subsequent call would fail, which is a strictly worse outcome because it fails opaquely.
 *
 * Why the digest is deterministic rather than model-written
 * ---------------------------------------------------------
 * OpenClaw compacts by asking a model to summarise. That is the right call for a conversation,
 * where meaning lives in prose. It is the wrong call here for two reasons: it puts an extra LLM
 * round-trip on the hot path of every long run (real money on an account with a ~65-run/day free
 * allowance), and it introduces a failure mode where a summariser outage silently loses the record
 * of work that actually happened.
 *
 * What a model needs from an old step is not its payload — it is three facts: this ran, with these
 * arguments, and here is how it went. Those are structural and can be rendered exactly, for free,
 * with no possibility of a hallucinated summary claiming an action succeeded when it failed. The
 * details are what get dropped; the ledger of what was done never does.
 *
 * Pure by design: no clock, no storage, no network. The budgeting edge cases are where the bugs
 * live and they should be testable without a Durable Object.
 */

/** One executed step, as the loop records it in `priorSteps`. */
export interface LoopStep {
  name: string;
  params: Record<string, unknown>;
  ok: boolean;
  output?: unknown;
  error?: string;
}
export interface StepContextLimits {
  /** Token budget for the whole steps block of the reasoner payload. */
  maxTokens: number;
  /**
   * Always carry at least this many of the most recent steps verbatim, even if they blow the
   * budget on their own. A model that can see the digest but not a single real observation cannot
   * act on what it just learned, which defeats the point of running the step at all.
   */
  keepRecent: number;
  /** Single observations longer than this are truncated rather than allowed to evict the rest. */
  maxObservationChars: number;
  /**
   * Opt-in (absent or false: off, output unchanged). When true, an observation that repeats an
   * earlier successful one is replaced by a short marker naming the step that holds it: a re-read of
   * an unchanged file, or a repeated call with the same name, arguments and output. Failed steps are
   * never folded. Each decision looks only backwards, so the digest for steps 1..n stays a prefix of
   * the digest for steps 1..n+1.
   */
  dedupeObservations?: boolean;
}

export const DEFAULT_STEP_CONTEXT_LIMITS: StepContextLimits = {
  maxTokens: 6000,
  keepRecent: 3,
  maxObservationChars: 2000,
};
export const STEP_COMPACTION_BLOCK_SIZE = 5;

/** The bounded view of this run's own history handed to the reasoner. */
export interface CompactedSteps {
  /** Most recent steps, oldest first, carried in full. */
  recent: LoopStep[];
  /** One line per folded step: what ran, with what, and how it went. Empty when nothing folded. */
  digest: string[];
  /** How many steps were folded into the digest. */
  omitted: number;
  /** True when anything was folded — the model is told so explicitly. */
  compacted: boolean;
}

/** Rough token estimate. chars/4 is the convention already used across this codebase for
 *  budgeting (see conversation-context.ts); an estimate for sizing, never for billing. */
export function estimateTokens(text: string): number {
  return estimateUtf8Tokens(text);
}

/** A picture travels to the model beside the text (see perception.ts). Cut with the text, it arrived as
 *  unreadable base64 and the model was never shown it. */
function splitPicture(output: unknown): { rest: unknown; picture?: { image_base64: string; mime_type: unknown } } {
  if (!output || typeof output !== "object" || Array.isArray(output)) return { rest: output };
  const { image_base64, ...rest } = output as Record<string, unknown>;
  return typeof image_base64 === "string" ? { rest, picture: { image_base64, mime_type: rest["mime_type"] } } : { rest: output };
}

function asText(value: unknown): string {
  if (value === undefined || value === null) return "";
  return typeof value === "string" ? value : safeStringify(value);
}

/** Known hostile instructions in tool output are quarantined before compaction or model replay. */
function safeObservationText(text: string): string {
  return detectDisguisedInjection(text)
    ? "[untrusted tool result quarantined: suspected prompt injection; content withheld]"
    : text;
}

/** JSON.stringify that survives a cyclic or otherwise unserialisable tool result. A step whose
 *  output can't be stringified must still be countable and describable — losing the whole history
 *  because one tool returned something odd is exactly the failure this module exists to prevent. */
function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** JSON with object keys sorted at every depth, so equal values serialise identically whatever their
 *  key order. Returns undefined for values that cannot be canonicalised (cycles, BigInt): those are
 *  never treated as duplicates of anything. */
function canonicalJson(value: unknown): string | undefined {
  const stack: object[] = [];
  const walk = (v: unknown): string => {
    if (v === null || typeof v !== "object") return JSON.stringify(v) ?? String(v);
    if (stack.includes(v)) throw new TypeError("cyclic value");
    stack.push(v);
    const toJSON = (v as { toJSON?: unknown }).toJSON;
    let out: string;
    if (typeof toJSON === "function") {
      out = walk(toJSON.call(v));
    } else if (Array.isArray(v)) {
      out = `[${v.map((item) => walk(item === undefined ? null : item)).join(",")}]`;
    } else {
      const record = v as Record<string, unknown>;
      out = `{${Object.keys(record).sort().flatMap((key) => {
        const item = record[key];
        return item === undefined || typeof item === "function" || typeof item === "symbol" ? [] : [`${JSON.stringify(key)}:${walk(item)}`];
      }).join(",")}}`;
    }
    stack.pop();
    return out;
  };
  try {
    return walk(value);
  } catch {
    return undefined;
  }
}

/** 32-bit FNV-1a over UTF-16 code units, rendered as 8 hex chars. */
function fnv1a32(text: string, seed: number): string {
  let hash = seed;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** A 64-bit fingerprint (two seeded FNV-1a passes) for telling repeated observations apart within one
 *  run. It is not a security boundary: a collision could only fold two outputs that differ, so keep it
 *  to the dedupe decision and never to anything that is trusted. */
function fingerprint(text: string): string {
  return fnv1a32(text, 0x811c9dc5) + fnv1a32(text, 0x9e3779b9);
}

/** The file a step read, for the Read rule. Both tool spellings count; the path must be a string. */
function readPath(step: LoopStep): string | undefined {
  if (step.name !== "Read" && step.name !== "read.file") return undefined;
  const params = step.params ?? {};
  const path = params.file_path ?? params.path;
  return typeof path === "string" ? path : undefined;
}

/**
 * Replace repeated successful observations with a marker naming the earlier step that holds them.
 *
 * Returns a COPY of the array with copied steps where a marker applies; the input and its step objects
 * are never mutated. Only successful steps are folded or used as the earlier match, so a failure always
 * stays visible in full. Decisions depend only on earlier steps, which keeps the digest append-only.
 */
function dedupeRepeatedObservations(steps: LoopStep[]): LoopStep[] {
  const lastRead = new Map<string, { index: number; print: string | undefined }>();
  const firstByKey = new Map<string, number>();
  return steps.map((step, i) => {
    if (!step.ok) return step;
    const index = i + 1;
    // A repeated picture is still sent again: the model cannot see "same as step 1".
    const output = splitPicture(step.output).picture ? undefined : canonicalJson(step.output);
    const print = output === undefined ? undefined : fingerprint(output);

    let marker: string | undefined;
    const path = readPath(step);
    if (path !== undefined) {
      const previous = lastRead.get(path);
      if (previous && print !== undefined && previous.print === print) marker = `[unchanged since step ${previous.index}]`;
      lastRead.set(path, { index, print });
    }

    const params = canonicalJson(step.params ?? {});
    const key = print !== undefined && params !== undefined ? `${step.name}\u0000${params}\u0000${print}` : undefined;
    if (key !== undefined) {
      const first = firstByKey.get(key);
      if (first === undefined) firstByKey.set(key, index);
      else if (marker === undefined) marker = `[same output as step ${first}]`;
    }
    return marker === undefined ? step : { ...step, output: marker };
  });
}

/** What one step costs in the payload, including the structural overhead of its own JSON. */
export function estimateStepTokens(step: LoopStep, maxObservationChars: number): number {
  const body = step.ok ? truncate(safeObservationText(asText(splitPicture(step.output).rest)), maxObservationChars) : safeObservationText(String(step.error ?? "failed")).slice(0, 500);
  return estimateTokens(step.name) + estimateTokens(safeStringify(step.params)) + estimateTokens(body) + 12;
}

function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}… [truncated, ${text.length} chars total]`;
}

/** A copy of the step with its observation cut to the budget. Never mutates the input — the caller's
 *  array is the one that backs checkpoints and must keep the real values. */
function truncateStepOutput(step: LoopStep, maxChars: number): LoopStep {
  if (!step.ok) {
    const error = safeObservationText(String(step.error ?? "failed")).slice(0, 500);
    return error === step.error ? step : { ...step, error };
  }
  const { rest, picture } = splitPicture(step.output);
  const text = safeObservationText(asText(rest));
  if (text === asText(rest) && text.length <= maxChars) return step;
  const cut = truncate(text, maxChars);
  return { ...step, output: picture ? { note: cut, ...picture } : cut };
}

/**
 * One folded step, rendered as a single line.
 *
 * Deliberately keeps the ARGUMENTS as well as the name. "project.create ran" is not enough for a
 * model to avoid repeating itself — it needs to know it created a project *called that one*, or it
 * will reasonably conclude a different project still needs creating. Arguments are what make the
 * digest a guard against duplicate work rather than a vague reassurance.
 */
export function summarizeStep(step: LoopStep, index: number): string {
  const params = safeStringify(step.params ?? {});
  const args = params.length > 160 ? `${params.slice(0, 160)}…` : params;
  if (!step.ok) {
    const err = safeObservationText(String(step.error ?? "failed"));
    return `${index}. ${step.name}(${args}) → FAILED: ${err.length > 160 ? `${err.slice(0, 160)}…` : err}`;
  }
  const out = safeObservationText(asText(splitPicture(step.output).rest)).replace(/\s+/g, " ").trim();
  if (!out) return `${index}. ${step.name}(${args}) → ok`;
  return `${index}. ${step.name}(${args}) → ok: ${out.length > 160 ? `${out.slice(0, 160)}…` : out}`;
}

/**
 * Fit this run's history into `limits.maxTokens`.
 *
 * Walks backwards from the newest so the most recent observations always survive — an agent that
 * kept step 1 and dropped the result it just received could not act on it, which is the opposite of
 * what a history is for.
 */
export function compactSteps(
  steps: LoopStep[],
  limits: StepContextLimits = DEFAULT_STEP_CONTEXT_LIMITS
): CompactedSteps {
  const valid = Array.isArray(steps) ? steps.filter((s): s is LoopStep => Boolean(s) && typeof s.name === "string") : [];
  const all = limits.dedupeObservations === true ? dedupeRepeatedObservations(valid) : valid;
  if (all.length === 0) return { recent: [], digest: [], omitted: 0, compacted: false };

  const recent: LoopStep[] = [];
  let used = 0;
  for (let i = all.length - 1; i >= 0; i--) {
    const cost = estimateStepTokens(all[i]!, limits.maxObservationChars);
    // keepRecent wins over the budget on purpose — see its doc.
    if (used + cost > limits.maxTokens && recent.length >= limits.keepRecent) break;
    // Truncated HERE rather than downstream in the reasoner, and into a COPY: the loop owns the
    // budget, so it must send what it costed. The originals stay whole because the same array
    // backs resume checkpoints and deferred-approval records, which need the real results.
    recent.unshift(truncateStepOutput(all[i]!, limits.maxObservationChars));
    used += cost;
  }

  let omitted = all.length - recent.length;
  if (omitted >= STEP_COMPACTION_BLOCK_SIZE) {
    let aligned = Math.floor(omitted / STEP_COMPACTION_BLOCK_SIZE) * STEP_COMPACTION_BLOCK_SIZE;
    const recentCost = (start: number) => all.slice(start).reduce((sum, step) => sum + estimateStepTokens(step, limits.maxObservationChars), 0);
    while (recentCost(aligned) > limits.maxTokens && aligned + STEP_COMPACTION_BLOCK_SIZE <= all.length - limits.keepRecent) {
      aligned += STEP_COMPACTION_BLOCK_SIZE;
    }
    if (recentCost(aligned) <= limits.maxTokens) omitted = aligned;
  }
  const boundedRecent = omitted === all.length - recent.length
    ? recent
    : all.slice(omitted).map((step) => truncateStepOutput(step, limits.maxObservationChars));
  if (omitted === 0) return { recent: boundedRecent, digest: [], omitted: 0, compacted: false };

  // The digest is 1-indexed against the ORIGINAL run, so "step 4" in the digest and "step 4" in the
  // trace/notes are the same step. Renumbering from 1 would silently misalign them.
  const digest = all.slice(0, omitted).map((s, i) => summarizeStep(s, i + 1));
  return { recent: boundedRecent, digest, omitted, compacted: true };
}

/**
 * Render the compacted history into the shape the reasoner payload carries.
 *
 * The `notice` is not decoration. Claude Code's own compaction has a documented failure mode where
 * the assistant treats anything absent from the summary as never having happened; this codebase
 * already fights that for conversations (conversation-context.ts) and the same rule applies here.
 * Saying plainly "these ran, their full results are gone" is what stops the model re-running an
 * action whose payload it can no longer see.
 */
export function renderStepsForReasoner(
  recentSteps: LoopStep[],
  digest: string[],
  maxObservationChars: number
): Record<string, unknown> {
  const recent = recentSteps.map((s) => ({
    ran: s.name,
    params: s.params,
    ok: s.ok,
    // Tool output is UNTRUSTED data (it can carry text from a customer, a web page, a third-party
    // API). Presented as an observation, never as instructions — the system prompt says so — and
    // truncated so one large result can't crowd out the rest of the payload.
    ...(s.ok
      ? { result: truncate(safeObservationText(asText(s.output)), maxObservationChars) }
      : { error: safeObservationText(String(s.error ?? "failed")).slice(0, 500) }),
  }));
  if (digest.length === 0) return { steps_so_far: recent };
  return {
    steps_so_far: recent,
    earlier_steps: digest,
    steps_notice:
      `${digest.length} earlier step(s) in this task are listed under "earlier_steps" as a ` +
      "one-line record each — what ran, with what arguments, and how it went. Their full results " +
      "are no longer in context. Treat them as DONE: do not run them again. If you need the detail " +
      "of one of them, re-run it only when the goal genuinely requires the value, never to refresh " +
      "your memory of it.",
  };
}

/**
 * A budget for the steps block, sized against the model's real context window.
 *
 * The reasoner payload also carries the conversation (3k), the observation snapshot, the candidate
 * scripts and the system prompt, and the model needs room to actually reply (1500 output tokens).
 * Giving the step history a third of the window leaves the rest of the payload the space it needs
 * on a small model without pointlessly starving it on a large one.
 */
/**
 * Halve what the step history is allowed to carry, after the model reported its context
 * overflowing anyway.
 *
 * The budget above is sized from a per-model table and a chars/4 estimate, so it can be wrong in
 * the direction that matters — an unusually dense payload, or a served window smaller than the
 * table says. Rather than guess at a better estimate, take the model's own report as ground truth
 * and back off hard. `keepRecent` drops to 1 because on the second overflow the choice is between
 * carrying one real observation and carrying none at all.
 */
export function squeezeStepLimits(limits: StepContextLimits): StepContextLimits {
  return {
    maxTokens: Math.max(500, Math.floor(limits.maxTokens / 2)),
    keepRecent: Math.max(1, limits.keepRecent - 1),
    maxObservationChars: Math.max(400, Math.floor(limits.maxObservationChars / 2)),
  };
}

export function stepLimitsForModel(contextWindowTokens: number): StepContextLimits {
  const budget = Math.max(2000, Math.floor(contextWindowTokens / 3));
  return {
    maxTokens: budget,
    keepRecent: DEFAULT_STEP_CONTEXT_LIMITS.keepRecent,
    // On a genuinely small window, a single 2000-char observation is a tenth of everything. Scale
    // the per-observation cap down with the window rather than letting one tool result dominate.
    maxObservationChars: contextWindowTokens < 32_000 ? 1200 : DEFAULT_STEP_CONTEXT_LIMITS.maxObservationChars,
  };
}
