"use client";

// Sign in by saying yes in a Telegram or WhatsApp chat that is already linked to Naelao.

import * as React from "react";
import { t } from "@/lib/i18n/screens/shell";
import { Button, Note, Ring, Segment } from "../kit";
import { QrCode } from "./QrCode";

const API = "/api/naelao/v1/desk-drop";
const LASTS_MS = 90_000;
interface Challenge { command: string; links: Array<{ channel: string; url: string }>; endsAt: number }
const channelName = (channel: string) => ({ telegram: "Telegram", whatsapp: "WhatsApp" })[channel.toLowerCase()] ?? channel;
const clock = (ms: number) => { const left = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`; };

export function PhoneSignIn({ productId }: { productId: string }) {
  const [challenge, setChallenge] = React.useState<Challenge | null>(null);
  const [state, setState] = React.useState<"starting" | "waiting" | "expired" | "failed" | "ready">("starting");
  const [channel, setChannel] = React.useState("");
  const [left, setLeft] = React.useState(LASTS_MS);
  const redeem = React.useRef<HTMLFormElement>(null);

  const start = React.useCallback(async () => {
    setState("starting");
    try {
      const response = await fetch(`${API}/challenge`, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ productId }) });
      if (!response.ok) throw new Error();
      const next = await response.json() as Omit<Challenge, "endsAt">;
      setChallenge({ ...next, endsAt: Date.now() + LASTS_MS });
      setChannel((now) => next.links.some((link) => link.channel === now) ? now : next.links[0]?.channel ?? "");
      setLeft(LASTS_MS);
      setState("waiting");
    } catch { setState("failed"); }
  }, [productId]);
  const started = React.useRef(false);
  React.useEffect(() => { if (!started.current) { started.current = true; void start(); } }, [start]);

  React.useEffect(() => {
    if (state !== "waiting" || !challenge) return;
    const abort = new AbortController();
    const count = window.setInterval(() => setLeft(challenge.endsAt - Date.now()), 1000);
    const ask = window.setInterval(() => {
      // Ask before giving up: a phone pauses this tab while the person says yes in the chat app, so the
      // yes may only be seen after the code ran out.
      const over = Date.now() >= challenge.endsAt;
      fetch(`${API}/status`, { credentials: "include", signal: abort.signal })
        .then(async (response) => response.ok ? await response.json() as { ready: boolean } : { ready: false })
        .then(({ ready }) => { if (abort.signal.aborted) return; if (ready) setState("ready"); else if (over) setState("expired"); })
        .catch(() => {});
    }, 2000);
    return () => { abort.abort(); window.clearInterval(count); window.clearInterval(ask); };
  }, [state, challenge]);
  React.useEffect(() => { if (state === "ready") redeem.current?.submit(); }, [state]);

  if (state === "failed") return <><Note tone="bad">{t("shell.phone.broken")}</Note><Button tone="dark" size="big" onClick={() => void start()}>{t("shell.tryAgain")}</Button></>;
  if (state === "expired") return <><Note><strong>{t("shell.phone.ranOut")}</strong> {t("shell.phone.lasts")}</Note><Button tone="dark" size="big" onClick={() => void start()}>{t("shell.phone.newCode")}</Button></>;
  if (state === "ready") return <form ref={redeem} method="POST" action={`${API}/redeem`} className="n-stack"><p role="status" className="n-line"><Ring state="done" />{t("shell.phone.yes")}</p><Button type="submit" tone="dark" size="big">{t("shell.phone.open")}</Button></form>;
  if (state === "starting" || !challenge) return <div className="n-skel" style={{ height: 260 }} role="status" aria-label={t("shell.phone.making")} />;
  const link = challenge.links.find((item) => item.channel === channel);
  return (
    <>
      {challenge.links.length > 1 && <Segment label={t("shell.phone.chatApp")} value={channel} onChange={setChannel} options={challenge.links.map((item) => ({ value: item.channel, label: channelName(item.channel) }))} />}
      {link && <><QrCode value={link.url} label={t("shell.phone.scan", { channel: channelName(link.channel) })} /><a className="n-btn line big" href={link.url} target="_blank" rel="noreferrer">{t("shell.phone.openOn", { channel: channelName(link.channel) })}</a></>}
      <p className="n-lead">{t(link ? "shell.phone.orSend" : "shell.phone.send")}</p>
      <code className="n-pre">{challenge.command}</code>
      <div className="n-line"><Ring state="running" size={20} /><span role="status"><strong>{t("shell.phone.waiting")}</strong></span><span className="n-grey">{t("shell.phone.works", { time: clock(left) })}</span></div>
    </>);
}
