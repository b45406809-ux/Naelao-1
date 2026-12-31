"use client";

import { Button, More, PanelHead, Rows } from "../kit";
import { useSession } from "../shell/SessionContext";
import { FolderRules } from "./machines/FolderRules";
import { YourComputers } from "./machines/YourComputers";
import type { PanelProps } from "./registry";
import { t } from "@/lib/i18n/screens/panels-a";

export default function LocalFolders({ spaceId, session, bot, small }: PanelProps) {
  const { openPanel } = useSession();
  const botId = bot && bot.role !== "space" ? bot.id : undefined;
  return (
    <div className="n-stack">
      <PanelHead title={t("panelsA.local.title")} lead={t("panelsA.local.lead")}>{small && <span className="n-actions"><Button size="small" onClick={() => openPanel("local")}>{t("panelsA.open")}</Button></span>}</PanelHead>
      <YourComputers spaceId={spaceId} session={session} botId={botId} short={small} />
      {small ? <Rows label={t("panelsA.local.allowed")}><FolderRules spaceId={spaceId} session={session} botId={botId} short /></Rows>
        : <More title={t("panelsA.computers.mayDo")} open><FolderRules spaceId={spaceId} session={session} botId={botId} /></More>}
    </div>
  );
}
