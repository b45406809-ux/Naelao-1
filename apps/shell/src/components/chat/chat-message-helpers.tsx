import type { Message, ThreadSummary, ConsultedThread } from "@/lib/api";

export function providerForModel(model: string): string {
  const prefix = model.split("/")[0] ?? "other";
  return prefix.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/** A display name for whoever produced a message, or null when it needs no label.
 *
 *  Deliberately silent for the Space Assistant and for the person typing: labelling every bubble
 *  in an ordinary two-party chat is clutter. The case this exists for is a thread where a named
 *  project agent has also spoken — there, "who said this" is real information. */
/** `[reply_to:12]` and `[handled:12]` tell a chat app which message to tag; people never need to see them. */
export function hideReplyMarks(text: string): string {
  return text.replace(/[ \t]*\[(?:reply_to|handled):\s*\d{1,20}\]/g, "").trimEnd();
}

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

export function messagePreview(message: Message): string {
  const text = message.content.replace(/\s+/g, " ").trim();
  return text.length > 86 ? `${text.slice(0, 83)}…` : text || "Empty message";
}

/** item 79: a message's own metadata carries just enough to render the SAME expandable card
 *  SubthreadPanel already knows how to render — building a minimal ThreadSummary-shaped object
 *  from it rather than a second component, so expand/fetch-messages logic exists in one place. */
export function consultThreadSummary(spaceId: string, c: ConsultedThread): ThreadSummary {
  return {
    id: c.thread_id,
    space_id: spaceId,
    project_id: null,
    title: c.title,
    status: "active",
    thread_kind: "sub_agent",
    parent_thread_id: null,
    session_id: c.session_id ?? null,
    created_at: "",
    updated_at: "",
  };
}
