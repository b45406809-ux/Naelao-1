"use client";
import * as React from "react";
import type { SessionCredentials } from "@/lib/api";
import { computerScreen, type ScreenPicture } from "@/lib/api/businesses";

const REFRESH_MS = 1_200;

/** D16.M12: the computer's screen, a picture at a time, with click, typing and a few keys. Only while this is open. */
export function ComputerScreen({ spaceId, projectId, machineId, name, control, session, onClose }: {
  spaceId: string; projectId: string; machineId: string; name: string; control: boolean; session: SessionCredentials; onClose: () => void;
}) {
  const [picture, setPicture] = React.useState<ScreenPicture | null>(null);
  const [problem, setProblem] = React.useState("");
  const [text, setText] = React.useState("");
  const creds = React.useMemo(() => ({ sessionToken: session.sessionToken, endUserId: session.endUserId }), [session.sessionToken, session.endUserId]);

  React.useEffect(() => {
    let open = true, timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      // A hidden tab stops asking.
      if (document.visibilityState !== "hidden") {
        const reply = await computerScreen(spaceId, machineId, creds, { projectId }).catch(() => ({ ok: false as const, error: "screen_unavailable" }));
        if (!open) return;
        if (reply.ok && reply.result?.image) { setPicture(reply.result as ScreenPicture); setProblem(""); }
        else setProblem(explain(reply.error));
      }
      if (open) timer = setTimeout(() => void look(), REFRESH_MS);
    };
    void look();
    return () => { open = false; clearTimeout(timer); };
  }, [spaceId, machineId, projectId, creds]);

  const send = async (input: Record<string, unknown>) => {
    const reply = await computerScreen(spaceId, machineId, creds, { projectId, input }).catch(() => ({ ok: false as const, error: "screen_unavailable" }));
    setProblem(reply.ok ? "" : explain(reply.error));
  };
  const click = (event: React.MouseEvent<HTMLImageElement>, type: "click" | "right_click" | "double_click") => {
    if (!control || !picture) return;
    event.preventDefault();
    const box = event.currentTarget.getBoundingClientRect();
    void send({ type, x: Math.min(picture.width - 1, Math.max(0, Math.round((event.clientX - box.left) / box.width * picture.width))),
      y: Math.min(picture.height - 1, Math.max(0, Math.round((event.clientY - box.top) / box.height * picture.height))) });
  };

  return (
    <section aria-label={`Screen of ${name}`} style={{ marginTop: 8, display: "grid", gap: 8 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <strong style={{ flex: 1 }}>{name}{control ? "" : " (view only)"}</strong>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>Close screen</button>
      </div>
      {picture
        // eslint-disable-next-line @next/next/no-img-element -- a live picture from the person's own computer
        ? <img src={`data:${picture.mime};base64,${picture.image}`} alt={`Current screen of ${name}`} draggable={false}
          onClick={(event) => click(event, "click")} onDoubleClick={(event) => click(event, "double_click")} onContextMenu={(event) => click(event, "right_click")}
          style={{ width: "100%", height: "auto", cursor: control ? "crosshair" : "default", borderRadius: 8 }} />
        : !problem && <p role="status">Asking the computer for its screen…</p>}
      {problem && <p role="status">{problem}</p>}
      {control && <form onSubmit={(event) => { event.preventDefault(); if (text) { void send({ type: "type", text }); setText(""); } }} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <label style={{ display: "grid", gap: 4, flex: 1, minWidth: 200 }}>Text to type
          <input value={text} onChange={(event) => setText(event.target.value)} maxLength={2000} />
        </label>
        <button type="submit" className="btn btn-secondary btn-sm" disabled={!text} style={{ alignSelf: "end" }}>Type</button>
        {[["Enter", "Return"], ["Tab", "Tab"], ["Esc", "Escape"], ["Delete", "BackSpace"]].map(([label, key]) =>
          <button key={key} type="button" className="btn btn-ghost btn-sm" style={{ alignSelf: "end" }} onClick={() => void send({ type: "key", key })}>{label}</button>)}
        {(["up", "down"] as const).map((direction) =>
          <button key={direction} type="button" className="btn btn-ghost btn-sm" style={{ alignSelf: "end" }} onClick={() => void send({ type: "scroll", direction })}>Scroll {direction}</button>)}
      </form>}
    </section>
  );
}

function explain(error: string | undefined): string {
  if (error === "local_machine_offline") return "The computer is not connected.";
  if (error === "tunnel_machine_grant_denied") return "This computer was added without screen access.";
  if (error?.startsWith("bridge_screen_consent") || error?.startsWith("bridge_control_consent")) return "The program on the computer was not started with screen access.";
  if (error?.startsWith("bridge_screen_tool_missing")) return `The computer is missing a tool it needs: ${error.slice("bridge_screen_tool_missing: ".length)}.`;
  return "The screen could not be read.";
}
