"use client";

import * as React from "react";
import { Button, Empty, Failed, Loading, PanelHead } from "../kit";
import { useSession } from "../shell/SessionContext";
import { useShell } from "../shell/ShellData";
import type { PanelProps } from "./registry";
import { InboxView, Line, useMessages } from "./reach/inbox/View";
import { pickItems } from "./reach/inbox/items";
import { t } from "@/lib/i18n/screens/panels-a";

export default function Inbox({ spaceId, session, bot, small }: PanelProps) {
  const { go } = useShell();
  const { openPanel } = useSession();
  const own = bot && bot.role !== "space" ? bot : undefined;
  const where = { spaceId, session, projectId: own?.id };
  const box = useMessages(where);
  const open = () => own ? openPanel("inbox") : go("inbox");
  const empty = <Empty title={t("panelsA.inbox.noneTitle")}>{own ? t("panelsA.inbox.noneOne", { name: own.name }) : t("panelsA.inbox.noneAny")}<Button tone="line" onClick={() => own ? openPanel("channels") : go("channels")}>{t("panelsA.inbox.seeChannels")}</Button></Empty>;
  if (!small) return <div className="n-stack"><PanelHead title={t("panelsA.inbox.title")} lead={t("panelsA.inbox.lead")} /><InboxView {...where} box={box} empty={empty} /></div>;
  // What waits for the person comes first in the short version.
  const all = pickItems(box.items ?? [], { show: "all", channel: "", text: "" }).sort((a, b) => Number(b.waiting) - Number(a.waiting)).slice(0, 4);
  return (
    <div className="n-stack">
      <PanelHead title={t("panelsA.inbox.title")}><span className="n-actions"><Button size="small" onClick={open}>{t("panelsA.open")}</Button></span></PanelHead>
      {box.error ? <Failed onRetry={() => void box.reload()}>{box.error}</Failed> : !box.items ? <Loading /> : all.length === 0 ? empty : <div className="n-stack" style={{ gap: 2 }}>{all.map((item) => <Line key={item.key} item={item} box={box} on={false} onOpen={open} />)}</div>}
    </div>
  );
}
