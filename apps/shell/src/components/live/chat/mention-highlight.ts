/**
 * Colours "@Bot name" in chat messages with that bot's colour (LPGroup / MGroup boards) using the
 * CSS Custom Highlight API: ranges over the rendered text, so React's DOM is never touched and
 * streaming or markdown output keeps working. Browsers without the API show plain text.
 */
import { BOT_COLORS, type BotColor } from "@/lib/bot-color";

export interface MentionTarget { name: string; color: BotColor }
export type MentionSegment = { text: string; target?: MentionTarget };

type HighlightRegistry = { set(name: string, value: unknown): void; delete(name: string): void };
type HighlightCtor = new (...ranges: Range[]) => unknown;

function registry(): { highlights: HighlightRegistry; Highlight: HighlightCtor } | null {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS;
  const Highlight = (globalThis as { Highlight?: HighlightCtor }).Highlight;
  return css?.highlights && Highlight ? { highlights: css.highlights, Highlight } : null;
}

const STYLE_ID = "lpc-mention-highlight-style";

function ensureStyles() {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = BOT_COLORS.map((color) => `::highlight(lpc-at-${color.name}) { color: ${color.hex}; background-color: rgba(${color.rgb}, 0.12); }`).join("\n");
  document.head.appendChild(style);
}

/** Start/end offsets of each "@Name" in text, longest names first so "@Bot 23" beats "@Bot 2". */
export function findMentions(text: string, targets: MentionTarget[]): Array<{ start: number; end: number; target: MentionTarget }> {
  const sorted = [...targets].filter((target) => target.name.trim()).sort((a, b) => b.name.length - a.name.length);
  const lower = text.toLowerCase();
  const found: Array<{ start: number; end: number; target: MentionTarget }> = [];
  let index = lower.indexOf("@");
  while (index >= 0) {
    const match = sorted.find((target) => {
      const handle = `@${target.name.toLowerCase()}`;
      if (!lower.startsWith(handle, index)) return false;
      const after = lower.charAt(index + handle.length);
      return !after || !/[\p{L}\p{N}_]/u.test(after);
    });
    if (match) {
      const end = index + match.name.length + 1;
      found.push({ start: index, end, target: match });
      index = lower.indexOf("@", end);
    } else {
      index = lower.indexOf("@", index + 1);
    }
  }
  return found;
}

/** Split plain message text into literal and mention segments for declarative rendering. */
export function splitMentionText(text: string, targets: MentionTarget[]): MentionSegment[] {
  const segments: MentionSegment[] = [];
  let cursor = 0;
  for (const hit of findMentions(text, targets)) {
    if (hit.start > cursor) segments.push({ text: text.slice(cursor, hit.start) });
    segments.push({ text: text.slice(hit.start, hit.end), target: hit.target });
    cursor = hit.end;
  }
  if (cursor < text.length || segments.length === 0) segments.push({ text: text.slice(cursor) });
  return segments;
}

/** Re-scan the container and replace the mention highlights. Returns a cleanup. */
export function highlightMentions(container: HTMLElement | null, targets: MentionTarget[]): () => void {
  const api = registry();
  const names = BOT_COLORS.map((color) => `lpc-at-${color.name}`);
  if (!api || !container || targets.length === 0) return () => {};
  ensureStyles();
  const ranges = new Map<string, Range[]>();
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
    // Skip the composer and anything editable: textareas don't render highlights.
    acceptNode: (node) => (node.parentElement?.closest("textarea, input, [contenteditable='true'], .bubble.user, .lpc-mention-text") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue ?? "";
    if (!text.includes("@")) continue;
    for (const hit of findMentions(text, targets)) {
      const range = document.createRange();
      range.setStart(node, hit.start);
      range.setEnd(node, hit.end);
      const key = `lpc-at-${hit.target.color.name}`;
      ranges.set(key, [...(ranges.get(key) ?? []), range]);
    }
  }
  for (const name of names) {
    const list = ranges.get(name);
    if (list?.length) api.highlights.set(name, new api.Highlight(...list));
    else api.highlights.delete(name);
  }
  return () => { for (const name of names) api.highlights.delete(name); };
}
