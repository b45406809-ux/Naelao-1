"use client";

import * as React from "react";
import { Button, Failed, Loading, PanelHead, Pill, Row, Rows } from "../kit";
import { useSession } from "../shell/SessionContext";
import { useShell } from "../shell/ShellData";
import { useCanManage } from "./machines/shared";
import type { PanelProps } from "./registry";
import { Addons } from "./reach/channels/Addons";
import { channel, CHANNELS, statusOf, type ChannelId } from "./reach/channels/catalogue";
import { BotTelegram } from "./reach/channels/Connect";
import { ChannelDetail, useChannels } from "./reach/channels/Detail";
import { MayUse, ReachYou, StartWith } from "./reach/channels/Reach";
import { CopyText, Later, Letter, ListAndOne, Pick } from "./reach/common";

const COLOR: Record<ChannelId, string> = { telegram: "#2f7fb8", whatsapp: "#2b8a57", phone: "#8a5a2b", email: "#7a4fb0", voice: "#b0553f", slack: "#6b3f72", discord: "#5865c2", website: "#3f6f7a" };

export default function Channels({ spaceId, session, bot, small, rest }: PanelProps) {
  const { go } = useShell();
  const { openPanel } = useSession();
  const canManage = useCanManage();
  const own = bot && bot.role !== "space" ? bot : undefined;
  const state = useChannels({ spaceId, session, projectId: own?.id });
  const [open, setOpen] = React.useState<string | undefined>(channel(rest[0])?.id);
  const picked = channel(open);
  const { facts, data, error, reload } = state;
  const refresh = async () => { await reload(); };
  const status = (id: ChannelId) => facts ? statusOf(id, facts) : { on: false, text: "" };
  if (error) return <div className="n-stack"><PanelHead title="Channels" /><Failed onRetry={() => void reload()}>{error}</Failed></div>;
  if (small) {
    const shown = [...CHANNELS].sort((a, b) => Number(status(b.id).on) - Number(status(a.id).on)).slice(0, 4);
    return (
      <div className="n-stack">
        <PanelHead title="Channels"><span className="n-actions"><Button size="small" onClick={() => own ? openPanel("channels") : go("channels")}>Open</Button></span></PanelHead>
        {!facts ? <Loading /> : <Rows>{shown.map((item) => <Row key={item.id} title={item.name} sub={status(item.id).text} />)}</Rows>}
      </div>
    );
  }
  const address = data?.mailbox?.identity?.email_address;
  return (
    <div className="n-stack">
      <PanelHead title="Channels" lead={own ? `Where people reach ${own.name}` : "Where people reach your bots"} />
      {!facts ? <Loading rows={6} /> : (
        <ListAndOne onBack={() => setOpen(undefined)}
          list={<div className="n-stack" style={{ gap: 2 }}>{CHANNELS.map((item) => { const now = status(item.id); return <Pick key={item.id} lead={<Letter name={item.name} color={COLOR[item.id]} />} title={item.name} sub={now.on ? item.about : now.text === "Not connected" ? item.about : now.text} on={picked?.id === item.id} onOpen={() => setOpen(item.id)}>{now.on && <Pill tone="green">On</Pill>}</Pick>; })}</div>}
          one={picked && <>
            <div className="n-line"><Letter name={picked.name} color={COLOR[picked.id]} /><h3>{picked.name}</h3></div>
            <ChannelDetail key={picked.id} item={picked} state={state} />
            {picked.id === "telegram" && own && canManage && <BotTelegram spaceId={spaceId} session={session} botId={own.id} botName={own.name} />}
          </>} />
      )}
      {facts && !picked && address && status("email").on && <CopyText text={address} label="Copy the email address" />}
      {canManage && own && <Later title="Answer clients on its own"><Addons spaceId={spaceId} session={session} projectId={own.id} onChange={refresh} /></Later>}
      <Later title={`How ${own?.name ?? "Space bot"} reaches you`}><ReachYou spaceId={spaceId} session={session} projectId={own?.id} /></Later>
      {canManage && <Later title="Which channels may be used"><MayUse spaceId={spaceId} session={session} projectId={own?.id} onChange={refresh} /></Later>}
      {canManage && !own && data?.settings && <Later title="What new bots start with"><StartWith spaceId={spaceId} session={session} settings={data.settings} onChange={refresh} /></Later>}
    </div>
  );
}
