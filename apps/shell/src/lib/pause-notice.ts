// D03.M2.3 paused-bot banner copy. Pure so the wording is tested once and shared by every chat surface.
import type { ChatKind } from "./chat-kinds";

export function pauseNotice(input: { paused: boolean; kind: ChatKind | null; botName: string }): string | null {
  if (!input.paused) return null;
  const name = input.botName.trim() || "This bot";
  switch (input.kind) {
    case "group": return `@${name} is paused. It will not reply in this group until it resumes.`;
    case "customer": return `${name} is away right now. Your message is saved and it will reply when it resumes.`;
    default: return `${name} is paused. It will not answer until you resume it.`;
  }
}
