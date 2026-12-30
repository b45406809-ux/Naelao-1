"use client";

import * as React from "react";
import { Button, Empty, Failed, Loading, PanelHead } from "../kit";
import { useSession } from "../shell/SessionContext";
import { useShell } from "../shell/ShellData";
import type { PanelProps } from "./registry";
import { InboxView, Line, useMessages } from "./reach/inbox/View";
import { pickItems } from "./reach/inbox/items";

export default function Inbox({ spaceId, session, bot, small }: PanelProps) {
  const { go } = useShell();
  const { openPanel } = useSession();
  const own = bot && bot.role !== "space" ? bot : undefined;
  const where = { spaceId, session, projectId: own?.id };
  const box = useMessages(where);
  const open = () => own ? openPanel("inbox") : go("inbox");
  const empty = <Empty title="No messages yet">They show up here when someone writes to {own ? own.name : "one of your bots"}.<Button tone="line" onClick={() => own ? openPanel("channels") : go("channels")}>See channels</Button></Empty>;
  if (!small) return <div className="n-stack"><PanelHead title="Inbox" lead="Email and messages from clients, with what still needs you" /><InboxView {...where} box={box} empty={empty} /></div>;
  // What waits for the person comes first in the short version.
  const all = pickItems(box.items ?? [], { show: "all", channel: "", text: "" }).sort((a, b) => Number(b.waiting) - Number(a.waiting)).slice(0, 4);
  return (
    <div className="n-stack">
      <PanelHead title="Inbox"><span className="n-actions"><Button size="small" onClick={open}>Open</Button></span></PanelHead>
      {box.error ? <Failed onRetry={() => void box.reload()}>{box.error}</Failed> : !box.items ? <Loading /> : all.length === 0 ? empty : <div className="n-stack" style={{ gap: 2 }}>{all.map((item) => <Line key={item.key} item={item} box={box} on={false} onOpen={open} />)}</div>}
    </div>
  );
}
