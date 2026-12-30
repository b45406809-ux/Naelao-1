"use client";

import { Empty } from "../kit";
import { BotSettingsView } from "./bots/BotSettingsView";
import type { PanelProps } from "./registry";

export default function BotSettings({ spaceId, session, bot, small }: PanelProps) {
  if (!bot || bot.role === "space") return <Empty title="Open a bot to see its settings" />;
  return <BotSettingsView key={bot.id} spaceId={spaceId} session={session} bot={bot} small={small} />;
}
