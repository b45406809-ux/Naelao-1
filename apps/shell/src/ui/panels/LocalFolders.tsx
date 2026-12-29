"use client";

import { More, PanelHead, Rows } from "../kit";
import { FolderRules } from "./machines/FolderRules";
import { YourComputers } from "./machines/YourComputers";
import type { PanelProps } from "./registry";

export default function LocalFolders({ spaceId, session, bot, small }: PanelProps) {
  const botId = bot && bot.role !== "space" ? bot.id : undefined;
  return (
    <div className="n-stack">
      <PanelHead title="Local folders" lead="Folders on your own computers that bots may use." />
      <YourComputers spaceId={spaceId} session={session} botId={botId} short={small} />
      {small ? <Rows label="Allowed there"><FolderRules spaceId={spaceId} session={session} botId={botId} short /></Rows>
        : <More title="What bots may do there" open><FolderRules spaceId={spaceId} session={session} botId={botId} /></More>}
    </div>
  );
}
