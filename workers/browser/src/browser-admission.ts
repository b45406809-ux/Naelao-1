/**
 * Per-Space browser session admission (spec D08b.4: "50 parallel browser sessions from one Space →
 * concurrency cap per Space; queue"). Pure state transitions; BrowserAdmissionDO persists them.
 *
 * - A session holds a slot by lease. Every operation renews it; a crashed session's slot frees
 *   itself when the lease lapses, so a lost release can never wedge a Space.
 * - When every slot is held, the caller gets a FIFO ticket. Only the oldest waiting tickets may
 *   take freed slots, so a late arrival cannot jump the queue. A ticket that stops polling is
 *   dropped after TICKET_TTL_MS.
 */
export const DEFAULT_BROWSER_SESSIONS_PER_SPACE = 5;
export const TICKET_TTL_MS = 60_000;
export const QUEUE_RETRY_AFTER_S = 5;
export const MAX_QUEUE = 200;

export interface AdmissionState {
  holds: Record<string, number>; // holder -> lease expiry (ms)
  queue: Array<{ holder: string; lastSeen: number }>;
}

export type AdmissionDecision =
  | { admitted: true }
  | { admitted: false; position: number; retryAfterSeconds: number }
  | { admitted: false; queueFull: true };

export function emptyAdmissionState(): AdmissionState {
  return { holds: {}, queue: [] };
}

function prune(state: AdmissionState, now: number): AdmissionState {
  const holds = Object.fromEntries(Object.entries(state.holds).filter(([, until]) => until > now));
  const queue = state.queue.filter((ticket) => now - ticket.lastSeen < TICKET_TTL_MS && !(ticket.holder in holds));
  return { holds, queue };
}

export function admitBrowserSession(
  input: AdmissionState,
  holder: string,
  now: number,
  leaseMs: number,
  cap: number,
): { state: AdmissionState; decision: AdmissionDecision } {
  const state = prune(input, now);
  if (holder in state.holds) {
    return { state: { ...state, holds: { ...state.holds, [holder]: now + leaseMs } }, decision: { admitted: true } };
  }
  const free = cap - Object.keys(state.holds).length;
  let index = state.queue.findIndex((ticket) => ticket.holder === holder);
  if (index < 0 && free > state.queue.length) {
    // Nobody is waiting ahead for these free slots.
    return { state: { ...state, holds: { ...state.holds, [holder]: now + leaseMs } }, decision: { admitted: true } };
  }
  if (index >= 0 && index < free) {
    const queue = state.queue.filter((_, i) => i !== index);
    return { state: { holds: { ...state.holds, [holder]: now + leaseMs }, queue }, decision: { admitted: true } };
  }
  let queue = state.queue;
  if (index < 0) {
    if (queue.length >= MAX_QUEUE) return { state, decision: { admitted: false, queueFull: true } };
    queue = [...queue, { holder, lastSeen: now }];
    index = queue.length - 1;
  } else {
    queue = queue.map((ticket, i) => (i === index ? { ...ticket, lastSeen: now } : ticket));
  }
  return { state: { ...state, queue }, decision: { admitted: false, position: index + 1, retryAfterSeconds: QUEUE_RETRY_AFTER_S } };
}

export function releaseBrowserSession(input: AdmissionState, holder: string, now: number): AdmissionState {
  const state = prune(input, now);
  const { [holder]: _released, ...holds } = state.holds;
  return { holds, queue: state.queue.filter((ticket) => ticket.holder !== holder) };
}

export function browserSessionsPerSpace(value: string | undefined): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 50 ? parsed : DEFAULT_BROWSER_SESSIONS_PER_SPACE;
}
