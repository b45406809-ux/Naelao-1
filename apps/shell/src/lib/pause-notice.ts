// D03.M2.3 paused-bot banner copy. Pure so the wording is tested once and shared by every chat surface.
import type { ChatKind } from "./chat-kinds";
import { t } from "./i18n/translator";

export function pauseNotice(input: { paused: boolean; kind: ChatKind | null; botName: string }): string | null {
  if (!input.paused) return null;
  const name = input.botName.trim() || t("pause.botName");
  switch (input.kind) {
    case "group": return t("pause.group", { name });
    case "customer": return t("pause.customer", { name });
    default: return t("pause.assistant", { name });
  }
}
