"use client";

import * as React from "react";
import { Button, Failed, Loading, PanelHead, Pill, Row, Rows } from "../kit";
import { useSession } from "../shell/SessionContext";
import { useShell } from "../shell/ShellData";
import { useCanManage } from "./machines/shared";
import type { PanelProps } from "./registry";
import { t as bt } from "@/lib/i18n/screens/bots";
import { Addons } from "./reach/channels/Addons";
import { channel, CHANNELS, statusOf, type ChannelId } from "./reach/channels/catalogue";
import { BotTelegram } from "./reach/channels/Connect";
import { ChannelDetail, useChannels } from "./reach/channels/Detail";
import { MayUse, ReachYou, StartWith } from "./reach/channels/Reach";
import { CopyText, Later, Letter, ListAndOne, Pick } from "./reach/common";
import { t } from "@/lib/i18n/screens/panels-a";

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
  if (error) return <div className="n-stack"><PanelHead title={t("panelsA.channels.title")} /><Failed onRetry={() => void reload()}>{error}</Failed></div>;
  if (small) {
    const shown = [...CHANNELS].sort((a, b) => Number(status(b.id).on) - Number(status(a.id).on)).slice(0, 4);
    return (
      <div className="n-stack">
        <PanelHead title={t("panelsA.channels.title")}><span className="n-actions"><Button size="small" onClick={() => own ? openPanel("channels") : go("channels")}>{t("panelsA.open")}</Button></span></PanelHead>
        {!facts ? <Loading /> : <Rows>{shown.map((item) => <Row key={item.id} title={item.name} sub={status(item.id).text} />)}</Rows>}
      </div>
    );
  }
  const address = data?.mailbox?.identity?.email_address;
  return (
    <div className="n-stack">
      <PanelHead title={t("panelsA.channels.title")} lead={own ? t("panelsA.channels.leadOne", { name: own.name }) : t("panelsA.channels.lead")} />
      {!facts ? <Loading rows={6} /> : (
        <ListAndOne onBack={() => setOpen(undefined)}
          list={<div className="n-stack" style={{ gap: 2 }}>{CHANNELS.map((item) => { const now = status(item.id); return <Pick key={item.id} lead={<Letter name={item.name} color={COLOR[item.id]} />} title={item.name} sub={now.on ? item.about : now.text === bt("bots.notConnected") ? item.about : now.text} on={picked?.id === item.id} onOpen={() => setOpen(item.id)}>{now.on && <Pill tone="green">{t("panelsA.on")}</Pill>}</Pick>; })}</div>}
          one={picked && <>
            <div className="n-line"><Letter name={picked.name} color={COLOR[picked.id]} /><h3>{picked.name}</h3></div>
            <ChannelDetail key={picked.id} item={picked} state={state} />
            {picked.id === "telegram" && own && canManage && <BotTelegram spaceId={spaceId} session={session} botId={own.id} botName={own.name} />}
          </>} />
      )}
      {facts && !picked && address && status("email").on && <CopyText text={address} label={t("panelsA.channels.copyEmail")} />}
      {canManage && own && <Later title={t("panelsA.channels.clients")}><Addons spaceId={spaceId} session={session} projectId={own.id} onChange={refresh} /></Later>}
      <Later title={t("panelsA.channels.reaches", { name: own?.name ?? t("panelsA.spaceBot") })}><ReachYou spaceId={spaceId} session={session} projectId={own?.id} /></Later>
      {canManage && <Later title={t("panelsA.channels.mayUse")}><MayUse spaceId={spaceId} session={session} projectId={own?.id} onChange={refresh} /></Later>}
      {canManage && !own && data?.settings && <Later title={t("panelsA.channels.startWith")}><StartWith spaceId={spaceId} session={session} settings={data.settings} onChange={refresh} /></Later>}
    </div>
  );
}
