// D22.W9 / D22.M5.1: pure helpers for <naelao-chat>. Kept free of DOM and globals so the root unit tests can check the
// XSS, id and markup contracts under node. naelao-chat.ts imports these and owns all DOM mutation.

export interface WidgetMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export const SVG_BOT = `<svg fill="currentColor" viewBox="0 0 20 20"><path fill-rule="evenodd" d="M18 10c0 3.866-3.582 7-8 7a8.841 8.841 0 01-4.083-.98L2 17l1.338-3.123C2.493 12.767 2 11.434 2 10c0-3.866 3.582-7 8-7s8 3.134 8 7zM7 9H5v2h2V9zm8 0h-2v2h2V9zM9 9h2v2H9V9z" clip-rule="evenodd"/></svg>`;

// One committed message. Committed rows are appended once and never re-rendered, so a token stream does not re-parse
// the whole conversation.
export function renderRowHtml(m: WidgetMessage): string {
  // dir="auto" lets the browser pick the direction from the text, so Arabic or Hebrew replies read right to left.
  if (m.role === "user") return `<div class="msg-user" dir="auto">${escapeHtml(m.content)}</div>`;
  return `<div class="msg-bot"><div class="bot-avatar">${SVG_BOT}</div><div class="bot-bubble" dir="auto">${escapeHtml(m.content).replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")}</div></div>`;
}

export function renderEmptyHtml(): string {
  return `<div class="empty">Send a message to start the conversation.</div>`;
}

/** True once a reply follows the visitor's message `id`, whichever refresh fetched it. */
export function repliedAfter(messages: Array<{ id: string; role: string }>, id: string): boolean {
  const sent = messages.findIndex((message) => message.id === id);
  return sent >= 0 && messages.slice(sent + 1).some((message) => message.role === "assistant");
}

// The single transient row at the end of the log: the streaming reply, the typing dots, or the error. It is replaced
// on each change; it sits in a live-off region so each token is not announced.
export function renderTailHtml(state: { runStatus: "idle" | "loading" | "streaming"; streamingText: string; errorMsg: string; notice?: string }): string {
  if (state.notice && !state.errorMsg && state.runStatus === "idle") return `<div class="notice-msg" role="status">${escapeHtml(state.notice)}</div>`;
  let html = "";
  if (state.runStatus === "streaming" && state.streamingText) {
    html += `<div class="msg-bot"><div class="bot-avatar">${SVG_BOT}</div><div class="bot-bubble streaming">${escapeHtml(state.streamingText)}</div></div>`;
  } else if (state.runStatus === "loading") {
    html += `<div class="msg-bot"><div class="bot-avatar">${SVG_BOT}</div><div class="typing"><div class="typing-dot"></div><div class="typing-dot"></div><div class="typing-dot"></div></div></div>`;
  }
  if (state.errorMsg) {
    html += `<div class="error-msg" role="alert">${escapeHtml(state.errorMsg)}</div>`;
  }
  return html;
}

let fallbackCounter = 0;

// The end-user id is a pseudonymous visitor key, not a credential. Use the platform CSPRNG when it exists. Without it,
// fall back to time plus a per-page counter: unique enough for a visitor key, with no weak PRNG.
export function randomId(prefix: string, cryptoApi: { getRandomValues?: (a: Uint8Array) => Uint8Array } | undefined, bytes = 12): string {
  if (cryptoApi && typeof cryptoApi.getRandomValues === "function") {
    const arr = new Uint8Array(bytes);
    cryptoApi.getRandomValues(arr);
    return prefix + Array.from(arr).map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  fallbackCounter += 1;
  return prefix + Date.now().toString(16) + fallbackCounter.toString(16).padStart(4, "0");
}

// Focus trap for the open panel. `index` is the focused control in the panel's list (-1 when focus is outside it).
// Returns the next index, wrapping at both ends; -1 when there is nothing to focus.
export function nextFocusIndex(index: number, count: number, backwards: boolean): number {
  if (count <= 0) return -1;
  if (index < 0 || index >= count) return backwards ? count - 1 : 0;
  return backwards ? (index - 1 + count) % count : (index + 1) % count;
}

// Reconnect backoff for the run status poll after a transient network failure: 0.5 s, 1 s, 2 s … capped at 8 s.
export function reconnectDelayMs(attempt: number): number {
  const safe = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0;
  return Math.min(500 * 2 ** Math.min(safe, 10), 8000);
}

// The visitor's token is stored per widget, so two sites embedding different widgets on one origin stay separate.
// Only letters, digits, underscore and hyphen survive from the id, so it cannot break out of the storage key.
export function visitorTokenKey(spaceId: string): string {
  const safe = spaceId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
  return `naelao_euid:${safe || "default"}`;
}

// The panel follows the host document's direction when the host sets one; otherwise the browser decides per text.
export function widgetDir(documentDir: string | null | undefined): "ltr" | "rtl" | "auto" {
  return documentDir === "rtl" || documentDir === "ltr" ? documentDir : "auto";
}
