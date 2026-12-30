/**
 * Pure helpers for rendering a streamed assistant answer. The stored message stays the source of
 * truth: deltas are display-only, and `resolveFinalAnswer` always prefers the server's stored
 * final answer over whatever was accumulated live.
 */

/** Shown the instant a run starts, before the first activity step arrives. */
export const THINKING_LABEL = "Thinking…";

/** Apply one SSE `delta` frame. Splices at the server-named offset (idempotent across reconnects);
 *  appends when the server predates `offset`. An offset beyond what we hold means we missed text,
 *  so the frame is ignored and the stored message will reconcile on done. */
export function applyAnswerDelta(accumulated: string, frame: { content?: string; offset?: number }): string {
  if (!frame.content) return accumulated;
  if (typeof frame.offset !== "number") return accumulated + frame.content;
  if (frame.offset > accumulated.length) return accumulated;
  return accumulated.slice(0, frame.offset) + frame.content;
}

/** The text to persist/show once the run is done: the stored final answer wins; the live text is
 *  only a fallback for a run that finished without one. */
export function resolveFinalAnswer(finalAnswer: string | undefined, accumulated: string): string {
  return finalAnswer !== undefined && finalAnswer !== "" ? finalAnswer : accumulated;
}
