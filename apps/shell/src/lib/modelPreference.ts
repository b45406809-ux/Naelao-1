// Model switcher preference storage (Claude Code's own "pick a model for this session" UX,
// applied here per-space rather than globally). Deliberately localStorage, not sessionStorage
// (chatSession.ts's scope) — a model choice is a durable preference a user expects to persist
// across tabs and reloads, not per-tab transient state like an in-flight run id.
//
// This is NOT the Space default (updateModelConfig in api.ts), and it is not used in a bot's chats:
// a bot's model is kept on the server (lib/bot-model.ts), set by its owner, and used by every run.

function modelStorageKey(spaceId: string): string {
  return `naelao_preferred_model:${spaceId}`;
}

function reasoningStorageKey(spaceId: string, model: string): string {
  return `naelao_preferred_reasoning:${spaceId}:${model}`;
}

export function getPreferredModel(spaceId: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(modelStorageKey(spaceId));
  } catch {
    return null;
  }
}

export function clearPreferredModel(spaceId: string): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(modelStorageKey(spaceId));
  } catch {
    /* ignore */
  }
}

export function storePreferredModel(spaceId: string, model: string): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(modelStorageKey(spaceId), model);
  } catch {
    /* ignore */
  }
}

/** Reasoning level is stored PER MODEL (not just per space) — different models offer different
 *  level sets, and a level chosen for one model is meaningless (or invalid) for another. */
export function getPreferredReasoningLevel(spaceId: string, model: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(reasoningStorageKey(spaceId, model));
  } catch {
    return null;
  }
}

export function storePreferredReasoningLevel(spaceId: string, model: string, level: string): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(reasoningStorageKey(spaceId, model), level);
  } catch {
    /* ignore */
  }
}

// Effort (billing-core's EffortLevel) supersedes the raw reasoning-level preference above as the
// thing a person actually sets — the model's own native reasoning param is now DERIVED from
// Effort (nativeReasoningForEffort), not chosen directly. Still stored per (space, model), same
// reasoning as reasoningStorageKey: a level valid for one model may not exist on another's ladder.

function effortStorageKey(spaceId: string, model: string): string {
  return `naelao_preferred_effort:${spaceId}:${model}`;
}

export function getPreferredEffort(spaceId: string, model: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(effortStorageKey(spaceId, model));
  } catch {
    return null;
  }
}

export function storePreferredEffort(spaceId: string, model: string, effort: string): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(effortStorageKey(spaceId, model), effort);
  } catch {
    /* ignore */
  }
}

// Speed tier is per space, not per model: it picks providers for whichever model runs.
function speedStorageKey(spaceId: string): string {
  return `naelao_preferred_speed:${spaceId}`;
}

export function getPreferredSpeed(spaceId: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(speedStorageKey(spaceId));
  } catch {
    return null;
  }
}

export function storePreferredSpeed(spaceId: string, speed: string): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(speedStorageKey(spaceId), speed);
  } catch {
    /* ignore */
  }
}
