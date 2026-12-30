"use client";

import * as React from "react";
import { Button, Empty, Failed, Loading, PanelHead, Pill } from "../../../kit";
import { useSession } from "../../../shell/SessionContext";
import { useShell } from "../../../shell/ShellData";
import { useCanManage } from "../../machines/shared";
import type { PanelProps } from "../../registry";
import { Later } from "../common";
import { pickItems } from "../inbox/items";
import { InboxView, Line, useMessages } from "../inbox/View";
import { channel, statusOf, type ChannelId } from "./catalogue";
import { BotTelegram } from "./Connect";
import { ChannelDetail, useChannels } from "./Detail";

/** One channel as its own panel: its conversations when it is on, otherwise how to connect it. */
export function OneChannel({ id, spaceId, session, bot, small }: PanelProps & { id: Extract<ChannelId, "telegram" | "whatsapp"> }) {
  const item = channel(id)!;
  const { go } = useShell();
  const { openPanel } = useSession();
  const canManage = useCanManage();
  const own = bot && bot.role !== "space" ? bot : undefined;
  const where = { spaceId, session, projectId: own?.id };
  const state = useChannels(where);
  const box = useMessages(where, id);
  const now = state.facts && statusOf(id, state.facts);
  const open = () => own ? openPanel(id) : go(id);
  const talks = (box.items?.length ?? 0) > 0;
  const nothing = <Empty title="No conversations yet">Messages from clients on {item.name} show up here.</Empty>;
  const ownBot = id === "telegram" && own && canManage && <BotTelegram spaceId={spaceId} session={session} botId={own.id} botName={own.name} />;
  if (small) return (
    <div className="n-stack">
      <PanelHead title={item.name}><span className="n-actions"><Button size="small" onClick={open}>Open</Button></span></PanelHead>
      {state.error ? <Failed onRetry={() => void state.reload()}>{state.error}</Failed> : !now || !box.items ? <Loading />
        : talks ? <div className="n-stack" style={{ gap: 2 }}>{pickItems(box.items, { show: "all", channel: "", text: "" }).slice(0, 4).map((one) => <Line key={one.key} item={one} box={box} on={false} onOpen={open} />)}</div>
          : now.on ? nothing : <Empty title={now.text}>{item.about}<Button tone="line" onClick={open}>Connect {item.name}</Button></Empty>}
    </div>
  );
  return (
    <div className="n-stack">
      <PanelHead title={item.name} lead={own ? `Where people write to ${own.name}` : "Where people write to your bots"}>{now?.on && <Pill tone="green">{now.text}</Pill>}</PanelHead>
      {state.error ? <Failed onRetry={() => void state.reload()}>{state.error}</Failed> : !now ? <Loading rows={4} />
        : now.on || talks ? <>
          <InboxView {...where} box={box} only={id} empty={nothing} />
          <Later title={`${item.name} settings`}><ChannelDetail item={item} state={state} />{ownBot}</Later>
        </> : <><ChannelDetail item={item} state={state} />{ownBot}</>}
    </div>
  );
}
