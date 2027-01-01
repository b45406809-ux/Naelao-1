"use client";

import * as React from "react";
import { t } from "@/lib/i18n/screens/machines";
import { normalizeAppToolResult, parseCanvasMessage, type AppToolResult } from "@naelao/agent-sdk";
import {
  callProjectExtensionBusinessAction, callProjectExtensionCanvasGadgetRead, callProjectExtensionCanvasGadgetSave, callProjectExtensionSettings, callSpaceSharedExtensionApi, callSpaceSharedExtensionBusinessAction, callSpaceSharedExtensionOperation, type SessionCredentials,
} from "@/lib/api";
import { registerAppTools } from "@/lib/app-tools";
import { Button, Dialog, Note } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { isUncertainBusinessActionFailure, parseBusinessActionList } from "../work/app-actions";
import { actionAnswer, asMessage, prepareReview, readActionAsk, readOldAction, readServerAsk, readSpaceAsk, readTableAsk, readTableSave, type ActionAsk, type Review, type TableGrant, type TableWriteGrant } from "./bridge";

export interface AppSource {
  appId: string;
  /** Set for an app installed for one bot. */
  install?: { id: string; canvasId: string; tables: TableGrant[]; writes?: TableWriteGrant[] } | undefined;
  oneBot: boolean;
  /** Apps whose actions this one may ask for; itself when left out. */
  actionApps?: string[] | undefined;
  capabilities?: string[] | undefined;
}
export const appAddress = (spaceId: string, botId: string, app: AppSource) =>
  // Through the shell's own API path: any other address answers with Naelao's own pages.
  `/api/naelao/v1/spaces/${encodeURIComponent(spaceId)}${app.oneBot ? `/projects/${encodeURIComponent(botId)}` : ""}/apps/${encodeURIComponent(app.appId)}/app`;

const reason = (cause: unknown, fallback: string) => cause instanceof Error ? cause.message.slice(0, 300) : fallback;
type Send = (action: string, payload?: Record<string, unknown>, requestId?: string) => void;

/** An app a bot made or an add-on brought, walled off from Naelao. It asks by message; changes to business data wait for a yes. Give it a `key` per app. */
export function AppFrame({ spaceId, botId, session, app, send, height = "min(68vh, 640px)" }: { spaceId: string; botId: string; session: SessionCredentials; app: AppSource; send: Send; height?: string | number }) {
  const { botById } = useShell();
  const frame = React.useRef<HTMLIFrameElement>(null);
  const [review, setReview] = React.useState<(Review & { requestId: string }) | null>(null);
  const [wish, setWish] = React.useState<{ title: string; text: string; yes: string; run: () => void; no: () => void } | null>(null);
  const [unsure, setUnsure] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const reviewing = React.useRef(false);
  const open = React.useRef(new Set<string>());
  const live = React.useRef(true);
  const post = React.useCallback((message: Record<string, unknown>) => frame.current?.contentWindow?.postMessage(message, "*"), []);
  const answer = React.useCallback((id: string, ok: boolean, value: unknown) => {
    open.current.delete(id);
    post({ type: "naelao.extension.business-action.result", id, ...actionAnswer(ok, value) });
  }, [post]);
  const runAction = (appId: string, request: { actionId?: string; input?: unknown }) => app.oneBot
    ? callProjectExtensionBusinessAction(spaceId, botId, appId, session, request) : callSpaceSharedExtensionBusinessAction(spaceId, appId, session, request);
  const name = (id: string) => botById(id)?.name ?? t("machines.thisBot");

  const onAction = async (ask: ActionAsk, allowed: string[]) => {
    if (open.current.has(ask.id)) return;
    if (open.current.size >= 4) return answer(ask.id, false, "business_action_concurrency_limit");
    if (!ask.list && reviewing.current) return answer(ask.id, false, "business_action_review_in_progress");
    open.current.add(ask.id);
    if (!ask.list) reviewing.current = true;
    try {
      const actions = parseBusinessActionList(await runAction(ask.appId, {}));
      if (!live.current) return;
      if (ask.list) return answer(ask.id, true, actions);
      setUnsure(false);
      setReview({ ...prepareReview(ask.appId, ask.actionId, ask.input, allowed, actions), requestId: ask.id });
    } catch (cause) { if (!ask.list) reviewing.current = false; answer(ask.id, false, reason(cause, "business_action_request_failed")); }
  };
  const settle = (ok: boolean, value: unknown) => {
    if (review) answer(review.requestId, ok, value);
    reviewing.current = false; setReview(null); setUnsure(false);
  };
  const go = async () => {
    if (!review || busy) return;
    setBusy(true);
    try { settle(true, await runAction(review.appId, { actionId: review.action.id, input: review.input })); }
    catch (cause) {
      // No answer came back: it may have gone through, so the same request can be sent again and nothing is reported as failed.
      if (review.action.effects === "transactional_write" && isUncertainBusinessActionFailure(cause)) setUnsure(true);
      else settle(false, reason(cause, "business_action_request_failed"));
    } finally { if (live.current) setBusy(false); }
  };

  const receive = (event: MessageEvent, tools: { offer: (list: unknown) => void; result: (message: Record<string, unknown>) => void }) => {
    // The app has no address of its own (origin "null"), so the window it came from is what identifies it.
    if (event.source !== frame.current?.contentWindow || event.origin !== "null") return;
    const data = asMessage(event.data);
    if (!data) return;
    const reply = (id: string, work: Promise<unknown>, fallback: string) => void work
      .then((result) => post({ type: "naelao.extension.rpc.result", id, ok: true, result }), (cause: unknown) => post({ type: "naelao.extension.rpc.result", id, ok: false, error: reason(cause, fallback) }));
    switch (data.type) {
      case "naelao.app-tools.register": return tools.offer(data.tools);
      case "naelao.app-tool.result": return tools.result(data);
      case "naelao.extension.business-action": { const allowed = app.actionApps ?? [app.appId], ask = readActionAsk(data, allowed); if (ask) void onAction(ask, allowed); return; }
      case "naelao.extension.gadget.read": {
        const ask = app.install && app.oneBot ? readTableAsk(data, app.install.tables) : null;
        if (ask && app.install) reply(ask.id, callProjectExtensionCanvasGadgetRead(spaceId, botId, app.install.id, app.install.canvasId, ask.gadgetId, session, ask.query), "Reading failed");
        return;
      }
      case "naelao.extension.gadget.write": {
        const save = app.install && app.oneBot ? readTableSave(data, app.install.writes ?? []) : null;
        if (save && app.install) reply(save.id, callProjectExtensionCanvasGadgetSave(spaceId, botId, app.install.id, app.install.canvasId, save.gadgetId, session, save.body), "Saving failed");
        return;
      }
      case "naelao.extension.operation": {
        const ask = app.oneBot ? null : readSpaceAsk(data, app.capabilities ?? []);
        if (!ask) return;
        const run = () => reply(ask.id, callSpaceSharedExtensionOperation(spaceId, session, ask.capability, ask.input), "It did not work");
        if (!ask.confirm) return run();
        const asked = ask.confirm, no = () => post({ type: "naelao.extension.rpc.result", id: ask.id, ok: false, error: "Cancelled" });
        setWish(asked.kind === "wake" ? { title: asked.on ? t("machines.wakeOnTitle", { name: name(asked.botId) }) : t("machines.wakeOffTitle", { name: name(asked.botId) }), text: t("machines.wakeText"), yes: asked.on ? t("machines.letIt") : t("machines.stopIt"), run, no }
          : { title: t("machines.shareTitle", { name: name(asked.botId) }), text: t("machines.shareText", { peers: asked.peers.map(name).join(", ") || t("machines.nobody"), count: asked.dailyLimit, n: String(asked.dailyLimit) }), yes: t("machines.letIt"), run, no });
        return;
      }
      case "naelao.extension.rpc": {
        const ask = readServerAsk(data, { oneBot: app.oneBot, ownSettings: Boolean(app.install), capabilities: app.capabilities ?? [] });
        if (!ask) return;
        const { id, method, body } = ask;
        reply(id, app.oneBot && app.install ? callProjectExtensionSettings(spaceId, botId, app.install.id, session, { method: method as "GET" | "PATCH", ...(body !== undefined ? { body } : {}) })
          : callSpaceSharedExtensionApi(spaceId, app.appId, session, { method, path: ask.path, ...(ask.query ? { query: ask.query } : {}), ...(body !== undefined ? { body } : {}) }), "It did not work");
        return;
      }
    }
    try { const message = parseCanvasMessage(data, botId); if (message.type === "canvas.action") send(message.action, message.payload, message.requestId); return; } catch { /* an older app: checked below */ }
    const old = readOldAction(data, botId);
    if (old) send(old.action, old.payload);
  };
  const receiveRef = React.useRef(receive);
  receiveRef.current = receive;

  React.useEffect(() => {
    live.current = true;
    let forget: () => void = () => undefined;
    const calls = new Map<string, (result: AppToolResult) => void>();
    const run = (tool: string, args: Record<string, unknown>) => new Promise<AppToolResult>((resolve) => { const id = crypto.randomUUID(); calls.set(id, resolve); post({ type: "naelao.app-tool.call", id, name: tool, args }); });
    const tools = {
      offer: (list: unknown) => {
        forget(); forget = () => undefined;
        try { forget = registerAppTools(`micro-app:${app.appId}`, list, run); post({ type: "naelao.app-tools.registered", ok: true }); }
        catch (cause) { post({ type: "naelao.app-tools.registered", ok: false, error: reason(cause, "app_tools_invalid") }); }
      },
      result: (message: Record<string, unknown>) => {
        const done = typeof message.id === "string" ? calls.get(message.id) : undefined;
        if (!done) return;
        calls.delete(message.id as string);
        try { done(normalizeAppToolResult({ ok: message.ok, output: message.output, error: message.error })); } catch { done({ ok: false, error: "The app sent a result that could not be read." }); }
      },
    };
    const onMessage = (event: MessageEvent) => receiveRef.current(event, tools);
    const onResult = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      try { const message = parseCanvasMessage(detail, botId); if (message.type === "canvas.state") post(message as unknown as Record<string, unknown>); return; } catch { /* not a state update */ }
      const result = asMessage(detail);
      if (!result || typeof result.type !== "string" || !result.type.startsWith("mcp.ui_action.") || typeof result.request_id !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(result.request_id)) return;
      const state = result.type.slice("mcp.ui_action.".length);
      post({ type: "naelao.extension.action.result", id: result.request_id, result: { status: ["queued", "completed", "accepted"].includes(state) ? state : "failed", ...(typeof result.error === "string" ? { error: result.error } : {}), ...(typeof result.run_id === "string" ? { run_id: result.run_id } : {}) } });
    };
    window.addEventListener("message", onMessage);
    window.addEventListener("naelao:mcp-ui-result", onResult);
    return () => {
      live.current = false;
      window.removeEventListener("message", onMessage);
      window.removeEventListener("naelao:mcp-ui-result", onResult);
      forget();
      for (const done of calls.values()) done({ ok: false, error: "The app was closed before it answered." });
    };
  }, [app.appId, botId, post]);

  return (
    <>
      <iframe ref={frame} title={t("machines.webPreview")} src={appAddress(spaceId, botId, app)} sandbox="allow-forms allow-modals allow-popups allow-scripts" style={{ display: "block", width: "100%", height, border: "1px solid var(--line)", borderRadius: 22, background: "var(--card)" }} />
      {wish && (
        <Dialog title={wish.title} onClose={() => { wish.no(); setWish(null); }}>
          <p className="n-lead">{wish.text}</p>
          <div className="n-dialog-end"><Button size="big" onClick={() => { wish.no(); setWish(null); }}>{t("machines.notNow")}</Button><Button size="big" tone="dark" onClick={() => { wish.run(); setWish(null); }}>{wish.yes}</Button></div>
        </Dialog>)}
      {review && (
        <Dialog title={t("machines.question", { name: review.action.name })} onClose={() => { if (!busy) settle(false, unsure ? "business_action_outcome_uncertain" : "business_action_cancelled"); }}>
          <p className="n-lead">{review.action.description} {review.action.effects === "read_only" ? t("machines.readsOnly") : t("machines.changesData")}</p>
          <pre className="n-pre">{JSON.stringify(review.input, null, 2)}</pre>
          {unsure && <Note tone="warn">{t("machines.maybeDone")}</Note>}
          <div className="n-dialog-end">
            <Button size="big" disabled={busy} onClick={() => settle(false, unsure ? "business_action_outcome_uncertain" : "business_action_cancelled")}>{unsure ? t("machines.leaveIt") : t("machines.notNow")}</Button>
            <Button size="big" tone="dark" busy={busy} onClick={() => void go()}>{unsure ? t("machines.sendAgain") : t("machines.goAhead")}</Button>
          </div>
        </Dialog>)}
    </>
  );
}
