"use client";

import { Button, More, PanelHead, Rows } from "../kit";
import { useSession } from "../shell/SessionContext";
import { FolderRules } from "./machines/FolderRules";
import { YourComputers } from "./machines/YourComputers";
import type { PanelProps } from "./registry";

export default function LocalFolders({ spaceId, session, bot, small }: PanelProps) {
  const { openPanel } = useSession();
  const botId = bot && bot.role !== "space" ? bot.id : undefined;
  return (
    <div className="n-stack">
      <PanelHead title="Local folders" lead="Folders on your own computers that bots may use.">{small && <span className="n-actions"><Button size="small" onClick={() => openPanel("local")}>Open</Button></span>}</PanelHead>
      <YourComputers spaceId={spaceId} session={session} botId={botId} short={small} />
      {small ? <Rows label="Allowed there"><FolderRules spaceId={spaceId} session={session} botId={botId} short /></Rows>
        : <More title="What bots may do there" open><FolderRules spaceId={spaceId} session={session} botId={botId} /></More>}
    </div>
  );
}
