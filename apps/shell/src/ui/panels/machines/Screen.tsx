"use client";

import * as React from "react";
import { t } from "@/lib/i18n/screens/machines";
import type { SessionCredentials } from "@/lib/api";
import { computerScreen, type ScreenPicture, type ScreenReply } from "@/lib/api/businesses";
import { Button, Input, Loading, Note } from "../../kit";
import { pointOnScreen, screenProblem } from "./machines";

const REFRESH_MS = 1_200;
const KEYS = [["machines.keyEnter", "Return"], ["machines.keyTab", "Tab"], ["machines.keyEsc", "Escape"], ["machines.keyDelete", "BackSpace"]] as const;

/** The screen of a person's own computer, one picture at a time, with mouse and keys. Only while it is open. */
export function MachineScreen({ spaceId, botId, machineId, name, control, session, onClose, call, problemText = screenProblem }: { spaceId: string; botId: string; machineId: string; name: string; control: boolean; session: SessionCredentials; onClose?: (() => void) | undefined;
  /** Where pictures come from and inputs go, when it is not a connected computer. Keep it stable. */
  call?: ((input?: Record<string, unknown>) => Promise<ScreenReply>) | undefined; problemText?: (error: string | undefined) => string }) {
  const reach = React.useCallback((input?: Record<string, unknown>) => call ? call(input)
    : computerScreen(spaceId, machineId, session, { projectId: botId, ...(input ? { input } : {}) }), [call, spaceId, machineId, botId, session]);
  const [picture, setPicture] = React.useState<ScreenPicture | null>(null);
  const [problem, setProblem] = React.useState("");
  const [text, setText] = React.useState("");
  React.useEffect(() => {
    let open = true, timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      if (document.visibilityState !== "hidden") {
        const reply = await reach().catch(() => ({ ok: false as const, error: "screen_unavailable", result: undefined }));
        if (!open) return;
        if (reply.ok && reply.result?.image) { setPicture(reply.result as ScreenPicture); setProblem(""); } else setProblem(problemText(reply.error));
      }
      if (open) timer = setTimeout(() => void look(), REFRESH_MS);
    };
    void look();
    return () => { open = false; clearTimeout(timer); };
  }, [reach, problemText]);

  const send = async (input: Record<string, unknown>) => {
    const reply = await reach(input).catch(() => ({ ok: false as const, error: "screen_unavailable" }));
    setProblem(reply.ok ? "" : problemText(reply.error));
  };
  const click = (event: React.MouseEvent<HTMLImageElement>, type: "click" | "right_click" | "double_click") => {
    if (!control || !picture) return;
    event.preventDefault();
    void send({ type, ...pointOnScreen({ x: event.clientX, y: event.clientY }, event.currentTarget.getBoundingClientRect(), picture) });
  };
  return (
    <section aria-label={t("machines.screenOf", { name })} className="n-stack" style={{ gap: 10 }}>
      <span className="n-line">{!call && <strong>{name}</strong>}{!control && <span className="n-grey">{t("machines.watchNotClick")}</span>}{onClose && <Button size="small" tone="line" className="n-push" onClick={onClose}>{t("machines.closeScreen")}</Button>}</span>
      {picture
        // eslint-disable-next-line @next/next/no-img-element -- a live picture from the person's own computer
        ? <img src={`data:${picture.mime};base64,${picture.image}`} alt={t("machines.currentScreenOf", { name })} draggable={false} onClick={(event) => click(event, "click")} onDoubleClick={(event) => click(event, "double_click")} onContextMenu={(event) => click(event, "right_click")} style={{ width: "100%", height: "auto", borderRadius: 14, border: "1px solid var(--line)", cursor: control ? "crosshair" : "default" }} />
        : !problem && <Loading rows={2} />}
      {problem && <Note role="status">{problem}</Note>}
      {control && picture && <form className="n-line" onSubmit={(event) => { event.preventDefault(); if (text) { void send({ type: "type", text }); setText(""); } }}>
        <span style={{ flex: "1 1 180px" }}><Input aria-label={t("machines.typeAria")} placeholder={t("machines.typePlaceholder")} value={text} maxLength={2000} onChange={(event) => setText(event.target.value)} /></span>
        <Button type="submit" tone="line" disabled={!text}>{t("machines.type")}</Button>
        {KEYS.map(([label, key]) => <Button key={key} size="small" tone="soft" onClick={() => void send({ type: "key", key })}>{t(label)}</Button>)}
        {(["up", "down"] as const).map((direction) => <Button key={direction} size="small" tone="soft" onClick={() => void send({ type: "scroll", direction })}>{direction === "up" ? t("machines.scrollUp") : t("machines.scrollDown")}</Button>)}
      </form>}
    </section>
  );
}
