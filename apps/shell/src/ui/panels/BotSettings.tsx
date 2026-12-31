"use client";

import { Empty } from "../kit";
import { BotSettingsView } from "./bots/BotSettingsView";
import type { PanelProps } from "./registry";
import { t } from "@/lib/i18n/screens/panels-a";

export default function BotSettings({ spaceId, session, bot, small }: PanelProps) {
  if (!bot || bot.role === "space") return <Empty title={t("panelsA.botSettings.open")} />;
  return <BotSettingsView key={bot.id} spaceId={spaceId} session={session} bot={bot} small={small} />;
}
