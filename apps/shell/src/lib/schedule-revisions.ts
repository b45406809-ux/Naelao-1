import type { ScheduledJobRevision } from "./api";

const AUTHORS: Record<string, string> = { bot: "The bot, asked in a chat", owner: "The bot owner", space_admin: "A Space admin", template: "A template", system: "Naelao" };
const STATES: Record<string, string> = { active: "in use", pending_confirmation: "waiting for approval", superseded: "replaced", rejected: "rejected" };

export interface RevisionChange { id: string; title: string; changes: string[]; chatId: string | null }

/** One line per revision, newest first, saying what differs from the one before it. */
export function revisionChanges(revisions: ScheduledJobRevision[]): RevisionChange[] {
  return revisions.map((revision, index) => {
    const before = revisions[index + 1];
    const changes: string[] = [];
    if (!before) {
      changes.push("Created");
      if (revision.cron_expression) changes.push(`Schedule: ${revision.cron_expression} (${revision.tz ?? "UTC"})`);
    } else {
      if (revision.cron_expression !== before.cron_expression) changes.push(`Schedule: ${before.cron_expression ?? "none"} → ${revision.cron_expression ?? "none"}`);
      if ((revision.tz ?? "UTC") !== (before.tz ?? "UTC")) changes.push(`Time zone: ${before.tz ?? "UTC"} → ${revision.tz ?? "UTC"}`);
      if ((revision.instruction_text ?? "") !== (before.instruction_text ?? "")) changes.push(`Instructions: “${before.instruction_text ?? ""}” → “${revision.instruction_text ?? ""}”`);
      if (changes.length === 0) changes.push("Limits or permissions changed");
    }
    const state = STATES[revision.state] ?? revision.state;
    return { id: revision.id, title: `${AUTHORS[revision.author_kind] ?? revision.author_kind} · ${state}`, changes, chatId: revision.source_chat_id };
  });
}
