import type { Message } from "@/lib/api";
import { t } from "@/lib/i18n/screens/chat";

/** `[reply_to:12]` and `[handled:12]` tell a chat app which message to tag; people never need to see them. */
export function hideReplyMarks(text: string): string {
  return text.replace(/[ \t]*\[(?:reply_to|handled):\s*\d{1,20}\]/g, "").trimEnd();
}

/** A display name for whoever produced a message, or null when it needs no label.
 *
 *  Deliberately silent for the Space Assistant and for the person typing: labelling every bubble
 *  in an ordinary two-party chat is clutter. The case this exists for is a thread where a named
 *  project agent has also spoken — there, "who said this" is real information. */
export function authorLabel(m: Message, names?: Record<string, string>): string | null {
  // A shared project's reply records which bot wrote it; bots can share one agent id.
  const botName = (m.metadata as { bot_name?: unknown } | undefined)?.bot_name;
  if (m.role === "assistant" && typeof botName === "string" && botName) return botName;
  if (m.agent_id && m.role === "assistant") {
    return names?.[m.agent_id] ?? names?.[m.agent_id.replace(/^[^:]*:/, "")] ?? m.agent_id.replace(/^[^:]*:/, "").replace(/^launchpad-/, "").replace(/-v\d+$/, "").replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  }
  if (m.author_type !== "agent" || !m.author_id) return null;
  return m.author_id
    .replace(/^launchpad-/, "")
    .replace(/-v\d+$/, "")
    .replace(/[-_]/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function agentDisplayName(id?: string | null): string {
  if (!id) return t("chat.agent.unnamed");
  return id
    .replace(/^launchpad-/, "")
    .replace(/-v\d+$/, "")
    .replace(/[-_]/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/**
 * Groups a transcript so an assistant-delegation message swallows the agent reply that follows it.
 *
 * Returns render instructions rather than mutating the list: each entry is either an ordinary
 * message or a delegation pair, so the caller keeps full control of bubble rendering for
 * everything else.
 */
export type RenderItem =
  | { kind: "message"; message: Message }
  | { kind: "delegation"; request: Message; reply?: Message };

export function groupDelegations(messages: Message[]): RenderItem[] {
  const out: RenderItem[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!;
    const delegation = m.metadata?.assistant_delegation;
    if (!delegation) {
      out.push({ kind: "message", message: m });
      continue;
    }
    // The reply is the next message, but only when it's genuinely the delegated agent answering
    // — not a person who typed in the meantime, and not another delegation. Anything else stays
    // its own bubble, so a card can never swallow an unrelated turn.
    const next = messages[i + 1];
    const isReply =
      !!next &&
      next.role === "assistant" &&
      !next.metadata?.assistant_delegation &&
      (!delegation.agent_id || !next.author_id || next.author_id === delegation.agent_id);
    if (isReply) {
      out.push({ kind: "delegation", request: m, reply: next });
      i++; // consumed
    } else {
      out.push({ kind: "delegation", request: m });
    }
  }
  return out;
}

/**
 * The status line beside the working dot: "<bot> is thinking" before any plan step exists, then
 * "<bot> · <latest step label> · step N". Step labels are past-tense receipts ("Ran Delegate",
 * "Chose approach: L4"), so they are never prefixed with "is" — that read "is ran Delegate".
 */
export function liveStepStatus(labels: readonly string[]): string {
  const current = labels.at(-1)?.trim();
  if (!current) return t("chat.live.thinking");
  return t("chat.live.step", { label: current, number: labels.length });
}

/** The words of a message and the pictures sent with it from a chat app (each arrives as its own line). */
export function splitSentPictures(text: string): { words: string; pictures: string[] } {
  const pictures: string[] = [];
  const words = text.replace(/^!\[picture\]\((inbox\/[\w-]+\.(?:jpg|png|webp|gif))\)$\n?/gm, (_line, path: string) => { pictures.push(path); return ""; });
  return { words: pictures.length ? words.trim() : text, pictures };
}
