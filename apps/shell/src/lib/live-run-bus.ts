/**
 * Live plan UI (LP3): a tiny window event bus that lets the open chat tell the shell sidebar
 * what its bot is doing right now, without threading state through the layout. Chat publishes
 * its in-flight steps; the shell layout subscribes and shows them under the matching bot row.
 */
export const LIVE_RUN_EVENT = "naelao:live-run";

export interface LiveRunSnapshot {
  botId: string;
  threadId?: string | undefined;
  running: boolean;
  /** Short human labels, oldest first. The last one is current while `running`. Left out, or
   *  empty once a run ends, it means "keep the last steps I sent" (the sidebar shows them done). */
  steps?: string[];
}

export function publishLiveRun(snapshot: LiveRunSnapshot): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<LiveRunSnapshot>(LIVE_RUN_EVENT, { detail: snapshot }));
}

export function subscribeLiveRun(handler: (snapshot: LiveRunSnapshot) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<LiveRunSnapshot>).detail;
    if (detail && typeof detail.botId === "string") handler(detail);
  };
  window.addEventListener(LIVE_RUN_EVENT, listener);
  return () => window.removeEventListener(LIVE_RUN_EVENT, listener);
}

/** Collapses repeated neighbours ("Thinking", "Thinking") and keeps the last `max` labels. */
export function compactSteps(labels: string[], max = 4): string[] {
  const out: string[] = [];
  for (const label of labels) {
    const clean = label.trim();
    if (!clean || out[out.length - 1] === clean) continue;
    out.push(clean);
  }
  return out.slice(-max);
}

export interface LiveRunState {
  running: boolean;
  steps: string[];
  /** The thread the run belongs to, when the chat knows it. */
  threadId?: string | undefined;
}

/** Folds a snapshot into a bot's last known run: a new run replaces the trail, an ended run keeps
 *  its last steps (now all done) so the sidebar drop-down still shows what the bot did. */
export function foldLiveRun(previous: LiveRunState | undefined, snapshot: LiveRunSnapshot): LiveRunState {
  const steps = snapshot.steps ?? [];
  if (snapshot.running) return { running: true, steps, ...(snapshot.threadId ? { threadId: snapshot.threadId } : {}) };
  return { running: false, steps: steps.length ? steps : previous?.steps ?? [] };
}
