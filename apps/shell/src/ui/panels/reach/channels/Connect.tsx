"use client";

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
      {hook && <Note tone="warn"><div className="n-stack" style={{ gap: 8 }}><span>One more step. Paste this address into {channel.name}, or no messages arrive.</span><CopyText text={hook} label="Copy the address" /></div></Note>}
      {pair?.mode === "scan" ? (
        <>
          <Steps>{pair.steps.map((step) => <span key={step}>{step}</span>)}</Steps>
          <QrCode value={pair.pair_url} size={168} label={`Scan to connect ${channel.name}`} />
          <div className="n-line"><a className="n-btn line" href={pair.pair_url} target="_blank" rel="noreferrer">Open on this device</a><Button onClick={() => void onChange()}>I did it</Button></div>
          <p className="n-small n-grey">The code works once, for {Math.round(pair.expires_in_seconds / 60)} minutes.</p>
        </>
      ) : <div className="n-stack" style={{ gap: 10, alignItems: "flex-start" }}>{!again && <p className="n-grey">You get a code to scan or a page to open.</p>}<Button tone={again ? "line" : "dark"} {...(again ? {} : { size: "big" as const })} busy={busy === "pair" || pair?.mode === "redirect"} onClick={() => void start()}>{again ? "Connect another" : `Connect ${channel.name}`}</Button></div>}
      <Problem>{error}</Problem>
      {channel.own && (
        <More title={`Use your own ${channel.name} app`}>
          <form className="n-stack" onSubmit={(event) => { event.preventDefault(); if (form.secret.trim()) void own(); }}>
            <Field label={channel.own.label} hint={`${channel.own.where} It stays locked away and bots never see it.`}><Input type="password" autoComplete="off" value={form.secret} onChange={(event) => set({ secret: event.target.value })} /></Field>
            {channel.id === "whatsapp" && <>
              <Field label="Phone number ID (optional)" hint="Fill in this and the access token to send from your own WhatsApp Business number. Meta may charge for messages."><Input inputMode="numeric" autoComplete="off" value={form.phoneId} onChange={(event) => set({ phoneId: event.target.value })} /></Field>
              {form.phoneId.trim() && !isPhoneNumberId(form.phoneId) && <Note tone="warn">The ID is only digits. It isn't the phone number itself.</Note>}
              <Field label="Access token (optional)"><Input type="password" autoComplete="new-password" value={form.token} onChange={(event) => set({ token: event.target.value })} /></Field>
              <Field label="Token for voice notes (optional)" hint="Only needed to listen to voice notes people send."><Input type="password" autoComplete="off" value={form.media} onChange={(event) => set({ media: event.target.value })} /></Field>
            </>}
            <Button tone="line" type="submit" busy={busy === "own"} disabled={!form.secret.trim()} style={{ alignSelf: "flex-start" }}>Connect</Button>
          </form>
        </More>
      )}
    </div>
  );
}

/** A bot can have a Telegram bot of its own. Only the owner's linked chat can use it. */
export function BotTelegram({ spaceId, session, botId, botName }: Where & { botId: string; botName: string }) {
  const { confirm, say } = useFeedback();
  const { data, error, loading, reload, setData } = useLoad(() => botTelegram(spaceId, botId, "status", session), [spaceId, botId, session]);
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
        <Row title={`@${data.username ?? "your bot"}`} sub={`Only your own chat can talk to ${botName} here`}><Button onClick={() => confirm({ title: `Disconnect @${data.username ?? "this bot"}?`, text: `${botName} stops answering there. The bot stays yours in Telegram.`, yes: "Disconnect", red: true, run: async () => { try { await botTelegram(spaceId, botId, "disconnect", session); } catch (cause) { throw new Error(telegramReason(cause)); } await reload(); say(t("t.telegramOff")); } })}>Disconnect</Button></Row>
        <Row title="Your chat" sub={data.linked_chats ? "Linked" : "Not linked yet"}>{!data.link_url && <Button tone="line" busy={busy === "link"} onClick={() => void run("link")}>{data.linked_chats ? "Link another" : "Link my chat"}</Button>}</Row>
      </Rows>
      {data.link_url && <><p>Scan this with your phone and press Start.</p><QrCode value={data.link_url} size={150} label="Scan to link your Telegram chat" /><div className="n-line"><a className="n-btn line" href={data.link_url} target="_blank" rel="noreferrer">Open Telegram</a><Button onClick={() => void reload()}>I did it</Button></div></>}
      <Problem>{problem}</Problem>
    </div>
  );
  return (
    <form className="n-stack" onSubmit={(event) => { event.preventDefault(); if (token.trim()) void run("connect"); }}>
      <Steps>
        <span>Open <a className="n-link" href="https://t.me/BotFather" target="_blank" rel="noreferrer">BotFather</a> in Telegram, send /newbot and pick a name.</span>
        <Field label="Paste the token it gives you"><Input type="password" autoComplete="new-password" placeholder="123456:ABC" value={token} onChange={(event) => setToken(event.target.value)} /></Field>
        <span>Press Connect. Then you link your own chat.</span>
      </Steps>
      <Problem>{problem}</Problem>
      <div><Button tone="dark" size="big" type="submit" busy={busy === "connect"} disabled={!token.trim()}>Connect</Button></div>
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
  if (!botId) return <Note>Hire a bot first. It answers the people who write on your website.</Note>;
  return (
    <form className="n-stack" onSubmit={(event) => { event.preventDefault(); if (sites.length) void act("save", async () => { await updateAssistantChannel(spaceId, session, { action: "connect", channel: "website", project_id: botId, allowed_origins: sites }); await onChange(); }, link ? "Addresses saved" : "Website chat is on"); }}>
      {!projectId && <Field label="Which bot answers"><Select value={botId} onChange={(event) => setPicked(event.target.value)}>{bots.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}</Select></Field>}
      <Field label="Your website addresses" hint="One per line. The button only works on these."><TextArea rows={2} style={{ minHeight: 64 }} placeholder="www.brightline.example" value={text} onChange={(event) => setText(event.target.value)} /></Field>
      <Problem>{error}</Problem>
      <div><Button tone={link ? "line" : "dark"} type="submit" busy={busy !== null} disabled={!sites.length || (Boolean(link) && sites.join("\n") === saved)}>{link ? "Save addresses" : "Turn on website chat"}</Button></div>
      {link?.widget_id && <div className="n-field" role="group" aria-label="Website chat code"><span>Paste this just before the end of your page</span><CopyText block text={chatCode(link.widget_id, window.location.origin, API_URL)} label="Copy the code" /></div>}
    </form>
  );
}
