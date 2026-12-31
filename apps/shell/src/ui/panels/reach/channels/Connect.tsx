"use client";

import { t as st } from "@/lib/i18n/screens/bots";
import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { botTelegram, pairAssistantChannel, updateAssistantChannel, type ChannelLink, type ChannelPairing } from "@/lib/api";
import { API_URL } from "@/lib/api/core";
import { QrCode } from "../../../auth/QrCode";
import { Button, Failed, Field, Input, Loading, More, Note, Row, Rows, Select, TextArea, useFeedback, useLoad } from "../../../kit";
import { CopyText, Problem, Steps, useAct, type Where } from "../common";
import { chatCode, isPhoneNumberId, siteList, telegramReason, type Channel } from "./catalogue";

/** The quick way (scan, or sign in at the other company) and, below it, one's own app. */
export function ConnectChannel({ channel, again, onChange, ...where }: Where & { channel: Channel; again: boolean; onChange: () => Promise<void> }) {
  const { spaceId, session, projectId } = where;
  const [pair, setPair] = React.useState<ChannelPairing | null>(null);
  const [form, setForm] = React.useState({ secret: "", media: "", phoneId: "", token: "" });
  const [hook, setHook] = React.useState("");
  const { busy, error, act } = useAct();
  const set = (patch: Partial<typeof form>) => setForm((now) => ({ ...now, ...patch }));
  const start = () => act("pair", async () => {
    const next = await pairAssistantChannel(spaceId, session, channel.id, projectId);
    setPair(next);
    if (next.mode === "redirect") window.location.assign(next.pair_url);
  });
  const own = () => act("own", async () => {
    const result = await updateAssistantChannel(spaceId, session, {
      action: "connect", channel: channel.id, secret: form.secret, ...(projectId ? { project_id: projectId } : {}),
      ...(channel.id === "whatsapp" && form.media.trim() ? { media_access_token: form.media.trim() } : {}),
      ...(channel.id === "whatsapp" && form.phoneId.trim() && form.token.trim() ? { whatsapp_phone_number_id: form.phoneId.trim(), whatsapp_access_token: form.token.trim() } : {}),
    });
    setForm({ secret: "", media: "", phoneId: "", token: "" });
    if (result.webhook_url) setHook(result.webhook_url);
    await onChange();
  });
  return (
    <div className="n-stack">
      {hook && <Note tone="warn"><div className="n-stack" style={{ gap: 8 }}><span>{st("bots.pasteHook", { name: channel.name })}</span><CopyText text={hook} label={st("bots.copyAddr")} /></div></Note>}
      {pair?.mode === "scan" ? (
        <>
          <Steps>{pair.steps.map((step) => <span key={step}>{step}</span>)}</Steps>
          <QrCode value={pair.pair_url} size={168} label={st("bots.scanX", { name: channel.name })} />
          <div className="n-line"><a className="n-btn line" href={pair.pair_url} target="_blank" rel="noreferrer">{st("bots.openDevice")}</a><Button onClick={() => void onChange()}>{st("bots.iDid")}</Button></div>
          <p className="n-small n-grey">{st("bots.codeOnce", { minutes: Math.round(pair.expires_in_seconds / 60) })}</p>
        </>
      ) : <div className="n-stack" style={{ gap: 10, alignItems: "flex-start" }}>{!again && <p className="n-grey">{st("bots.getCodeHint")}</p>}<Button tone={again ? "line" : "dark"} {...(again ? {} : { size: "big" as const })} busy={busy === "pair" || pair?.mode === "redirect"} onClick={() => void start()}>{again ? st("bots.connectAnother") : st("bots.connectX", { name: channel.name })}</Button></div>}
      <Problem>{error}</Problem>
      {channel.own && (
        <More title={st("bots.ownApp", { name: channel.name })}>
          <form className="n-stack" onSubmit={(event) => { event.preventDefault(); if (form.secret.trim()) void own(); }}>
            <Field label={channel.own.label} hint={st("bots.lockedAway", { where: channel.own.where })}><Input type="password" autoComplete="off" value={form.secret} onChange={(event) => set({ secret: event.target.value })} /></Field>
            {channel.id === "whatsapp" && <>
              <Field label={st("bots.wa.phoneId")} hint={st("bots.wa.phoneId.h")}><Input inputMode="numeric" autoComplete="off" value={form.phoneId} onChange={(event) => set({ phoneId: event.target.value })} /></Field>
              {form.phoneId.trim() && !isPhoneNumberId(form.phoneId) && <Note tone="warn">{st("bots.wa.digits")}</Note>}
              <Field label={st("bots.accessToken")}><Input type="password" autoComplete="new-password" value={form.token} onChange={(event) => set({ token: event.target.value })} /></Field>
              <Field label={st("bots.voiceToken")} hint={st("bots.voiceToken.h")}><Input type="password" autoComplete="off" value={form.media} onChange={(event) => set({ media: event.target.value })} /></Field>
            </>}
            <Button tone="line" type="submit" busy={busy === "own"} disabled={!form.secret.trim()} style={{ alignSelf: "flex-start" }}>{st("bots.connect")}</Button>
          </form>
        </More>
      )}
    </div>
  );
}

/** A bot can have a Telegram bot of its own. Only the owner's linked chat can use it. */
export function BotTelegram({ spaceId, session, botId, botName }: Where & { botId: string; botName: string }) {
  const { confirm, say } = useFeedback();
  const { data, error, loading, reload, setData } = useLoad(() => botTelegram(spaceId, botId, "status", session), [spaceId, botId, session],
    // The linking code is only in the answer that made it, so it stays until a chat links.
    { merge: (shown, fresh) => shown.link_url && fresh.linked_chats === shown.linked_chats ? { ...fresh, link_url: shown.link_url } : fresh });
  const [token, setToken] = React.useState("");
  const { busy, error: problem, act } = useAct();
  const run = (action: "connect" | "link") => act(action, async () => {
    try {
      const next = await botTelegram(spaceId, botId, action, session, action === "connect" ? token.trim() : undefined);
      setData((now) => action === "link" ? { ...(now ?? { connected: true }), ...(next.link_url ? { link_url: next.link_url } : {}) } : next);
      setToken("");
    } catch (cause) { throw new Error(telegramReason(cause)); }
  });
  if (error) return <Failed onRetry={() => void reload()}>{error}</Failed>;
  if (!data) return loading ? <Loading rows={2} /> : null;
  if (data.connected) return (
    <div className="n-stack">
      <Rows>
        <Row title={data.username ? `@${data.username}` : `@${st("bots.yourBot")}`} sub={st("bots.ownChatOnly", { bot: botName })}><Button onClick={() => confirm({ title: st("bots.disconnectQ", { name: `@${data.username ?? st("bots.thisBot.lc")}` }), text: st("bots.tg.stop", { bot: botName }), yes: st("bots.disconnect"), red: true, run: async () => { try { await botTelegram(spaceId, botId, "disconnect", session); } catch (cause) { throw new Error(telegramReason(cause)); } await reload(); say(t("t.telegramOff")); } })}>{st("bots.disconnect")}</Button></Row>
        <Row title={st("bots.yourChat")} sub={data.linked_chats ? st("bots.linked") : st("bots.notLinked")}>{!data.link_url && <Button tone="line" busy={busy === "link"} onClick={() => void run("link")}>{data.linked_chats ? st("bots.linkAnother") : st("bots.linkMine")}</Button>}</Row>
      </Rows>
      {data.link_url && <><p>{st("bots.tg.scan")}</p><QrCode value={data.link_url} size={150} label={st("bots.tg.scanLabel")} /><div className="n-line"><a className="n-btn line" href={data.link_url} target="_blank" rel="noreferrer">{st("bots.tg.open")}</a><Button onClick={() => void reload()}>{st("bots.iDid")}</Button></div></>}
      <Problem>{problem}</Problem>
    </div>
  );
  return (
    <form className="n-stack" onSubmit={(event) => { event.preventDefault(); if (token.trim()) void run("connect"); }}>
      <Steps>
        <span>{st("bots.tg.father").split("{link}")[0]}<a className="n-link" href="https://t.me/BotFather" target="_blank" rel="noreferrer">BotFather</a>{st("bots.tg.father").split("{link}")[1]}</span>
        <Field label={st("bots.tg.paste")}><Input type="password" autoComplete="new-password" placeholder="123456:ABC" value={token} onChange={(event) => setToken(event.target.value)} /></Field>
        <span>{st("bots.tg.press")}</span>
      </Steps>
      <Problem>{problem}</Problem>
      <div><Button tone="dark" size="big" type="submit" busy={busy === "connect"} disabled={!token.trim()}>{st("bots.connect")}</Button></div>
    </form>
  );
}

/** The chat button for websites. It always belongs to one bot. */
export function WebsiteChat({ spaceId, session, projectId, links, bots, canManage, onChange }: Where & { links: ChannelLink[]; bots: Array<{ id: string; name: string }>; canManage: boolean; onChange: () => Promise<void> }) {
  const has = links.find((link) => link.channel === "website" && link.project_id)?.project_id;
  const [picked, setPicked] = React.useState(projectId ?? has ?? bots[0]?.id ?? "");
  const botId = projectId ?? picked;
  // A list read for one bot may leave the bot out of its rows.
  const link = links.find((item) => item.channel === "website" && (item.project_id ?? projectId) === botId);
  const saved = (link?.allowed_origins ?? []).join("\n");
  const [text, setText] = React.useState(saved);
  React.useEffect(() => setText(saved), [saved, botId]);
  const { busy, error, act } = useAct();
  const sites = siteList(text);
  if (!canManage) return null;
  if (!botId) return <Note>{st("bots.web.hireFirst")}</Note>;
  return (
    <form className="n-stack" onSubmit={(event) => { event.preventDefault(); if (sites.length) void act("save", async () => { await updateAssistantChannel(spaceId, session, { action: "connect", channel: "website", project_id: botId, allowed_origins: sites }); await onChange(); }, link ? st("bots.web.saved") : st("bots.web.on")); }}>
      {!projectId && <Field label={st("bots.web.which")}><Select value={botId} onChange={(event) => setPicked(event.target.value)}>{bots.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}</Select></Field>}
      <Field label={st("bots.web.addrs")} hint={st("bots.web.addrs.h")}><TextArea rows={2} style={{ minHeight: 64 }} placeholder="www.brightline.example" value={text} onChange={(event) => setText(event.target.value)} /></Field>
      <Problem>{error}</Problem>
      <div><Button tone={link ? "line" : "dark"} type="submit" busy={busy !== null} disabled={!sites.length || (Boolean(link) && sites.join("\n") === saved)}>{link ? st("bots.web.save") : st("bots.web.turnOn")}</Button></div>
      {link?.widget_id && <div className="n-field" role="group" aria-label={st("bots.web.code")}><span>{st("bots.web.paste")}</span><CopyText block text={chatCode(link.widget_id, window.location.origin, API_URL)} label={st("bots.copyCode")} /></div>}
    </form>
  );
}
