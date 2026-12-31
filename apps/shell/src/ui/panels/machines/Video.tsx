"use client";

import { t } from "@/lib/i18n/translator";
import { t as st } from "@/lib/i18n/screens/machines";
import * as React from "react";
import type { ManagedServiceDashboard, SessionCredentials } from "@/lib/api";
import { Button, Field, Input, Menu, Note, Pill, Row, Rows, TextArea, useFeedback, useLoad } from "../../kit";
import { Problem, moment, useAct, useCall, words } from "../reach/common";

type Account = ManagedServiceDashboard["accounts"][number];
interface Made { id: string; status: string; estimatedUsd: string; videoUrl?: string; expiresAt?: string | null }
interface Estimate { id: string; amountUsd: string; expiresAt: string }
const OVER = ["completed", "failed", "nsfw", "canceled"];
const newKey = () => crypto.randomUUID().replaceAll("-", "");

/** Short videos from words, on the person's own Higgsfield account. */
export function Video({ spaceId, session, board, onChange }: { spaceId: string; session: SessionCredentials; board: ManagedServiceDashboard; onChange: () => Promise<void> }) {
  const { say, confirm } = useFeedback();
  const service = board.capabilities.find((item) => item.provider === "higgsfield" && item.serviceId === "kling-video-v4-text-to-video");
  const open = board.higgsfieldByoEnabled && service?.state === "verified" && service.accountModes.includes("user_connected") && service.regions.includes("global") && ["estimate", "generate", "status", "cancel", "delete"].every((item) => service.operations.includes(item));
  const account: Account | undefined = board.accounts.find((item) => item.provider === "higgsfield" && item.status === "active");
  const call = useCall({ spaceId, session, projectId: account?.projectId ?? undefined });
  const { busy, error, act } = useAct();
  const [key, setKey] = React.useState("");
  const [prompt, setPrompt] = React.useState("");
  const [estimate, setEstimate] = React.useState<Estimate | null>(null);
  // The same order sent twice makes one video.
  const [order, setOrder] = React.useState("");
  const id = account?.id;
  const { data: made, reload } = useLoad(async () => id && open ? (await call<{ requests: Made[] }>("higgsfield-requests", { account_id: id }, true)).requests : [], [call, id, open]);
  if (!open) return <span className="n-grey">{st("machines.videoNotOpen")}</span>;
  if (!account) return (
    <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void act("connect", async () => { await call("higgsfield-connect", { api_key: key }, true); setKey(""); await onChange(); }, st("machines.connected")); }}>
      <Field label={st("machines.higgKey")} hint={st("machines.higgKeyHint")}><Input type="password" autoComplete="off" placeholder="KEY_ID:KEY_SECRET" value={key} onChange={(event) => setKey(event.target.value)} /></Field>
      <Problem>{error}</Problem>
      <span><Button type="submit" tone="dark" busy={busy === "connect"} disabled={key.length < 16}>{st("machines.connect")}</Button></span>
    </form>);
  const at = { account_id: account.id }, link = account.agentPortLinkStatus, shared = link === "active";
  const submit = async (of: Estimate) => {
    const idem = order || newKey();
    setOrder(idem);
    const result = await call<{ requiresConfirmation?: boolean; estimate?: Estimate; submitted?: boolean; request?: Made }>("higgsfield-submit", { ...at, estimate_id: of.id, confirmed_usd: of.amountUsd, idempotency_key: idem, request: { prompt } }, true);
    if (result.requiresConfirmation && result.estimate) { setEstimate(result.estimate); throw new Error(st("machines.priceChanged", { amount: result.estimate.amountUsd })); }
    setEstimate(null);
    if (result.submitted) { setPrompt(""); setOrder(""); say(t("t.videoMaking")); } else if (result.request?.status === "unknown") say(t("t.videoUnconfirmed"));
    await reload();
  };
  const change = (request: Made, what: "status" | "cancel" | "delete", done?: string) => act(request.id, async () => { await call(`higgsfield-${what}`, { ...at, request_id: request.id }, true); await reload(); }, done);
  return (
    <>
      <Row title={st("machines.yourHiggAccount")} sub={shared ? st("machines.spaceBotMay") : link === "pending" || link === "revoking" ? st("machines.beingChanged") : st("machines.onlyYouVideos")}>
        <Pill tone="green">{st("machines.connected")}</Pill>
        <Menu label={st("machines.higgOptions")} items={[
          shared ? { label: st("machines.stopSharingSpace"), icon: "close", onSelect: () => confirm({ title: st("machines.stopHiggTitle"), text: st("machines.stopHiggText"), yes: st("machines.stopSharing"), red: true, run: async () => { await call("higgsfield-agentport-revoke", at, true); await onChange(); say(t("t.unshared")); } }) }
            : { label: link === "unknown" ? st("machines.trySharingAgain") : st("machines.shareSpaceBot"), icon: "link", disabled: link === "pending" || link === "revoking", onSelect: () => confirm({ title: st("machines.letSpaceTitle"), text: st("machines.letSpaceText"), yes: st("machines.letIt"), run: async () => { await call("higgsfield-agentport-share", at, true); await onChange(); say(t("t.shared")); } }) },
          { label: st("machines.disconnect"), icon: "trash", bad: true, onSelect: () => confirm({ title: st("machines.disconnectHiggTitle"), text: st("machines.disconnectHiggText"), yes: st("machines.disconnect"), red: true, run: async () => { await call("higgsfield-disconnect", at, true); await onChange(); say(t("t.disconnected")); } }) },
        ]} />
      </Row>
      <Field label={st("machines.videoPrompt")}><TextArea rows={4} maxLength={10_000} value={prompt} onChange={(event) => { setPrompt(event.target.value); setEstimate(null); setOrder(""); }} /></Field>
      <span className="n-line">{estimate ? <><strong>${estimate.amountUsd}</strong><span className="n-grey">{st("machines.untilTime", { time: moment(estimate.expiresAt) })}</span><Button tone="dark" onClick={() => confirm({ title: st("machines.makeForTitle", { amount: estimate.amountUsd }), text: st("machines.higgCharges"), yes: st("machines.makeIt"), run: () => submit(estimate) })}>{st("machines.makeVideo")}</Button></>
        : <Button tone="line" busy={busy === "price"} disabled={!prompt.trim()} onClick={() => void act("price", async () => setEstimate((await call<{ estimate: Estimate }>("higgsfield-estimate", { ...at, request: { prompt } }, true)).estimate))}>{st("machines.seePrice")}</Button>}</span>
      <Problem>{error}</Problem>
      {made && made.length > 0 && <Rows label={st("machines.yourVideos")}>{made.map((item) => (
        <Row key={item.id} title={item.videoUrl ? <a href={item.videoUrl} target="_blank" rel="noreferrer">{st("machines.openVideo")}</a> : st("machines.videoId", { id: item.id.slice(0, 8) })} sub={item.expiresAt ? st("machines.saveBefore", { amount: item.estimatedUsd, time: moment(item.expiresAt) }) : `$${item.estimatedUsd}`}>
          <span>{item.status === "nsfw" ? st("machines.videoRefused") : words(item.status)}</span>
          {OVER.includes(item.status) ? <Button size="small" busy={busy === item.id} onClick={() => confirm({ title: st("machines.deleteVideoTitle"), text: st("machines.deleteVideoText"), yes: st("machines.delete"), red: true, run: async () => { await call("higgsfield-delete", { ...at, request_id: item.id }, true); await reload(); say(t("t.deleted")); } })}>{st("machines.delete")}</Button>
            : <><Button size="small" busy={busy === item.id} onClick={() => void change(item, "status")}>{st("machines.check")}</Button>{item.status === "queued" && <Button size="small" tone="line" disabled={busy !== null} onClick={() => void change(item, "cancel", st("machines.cancelled"))}>{st("machines.cancel")}</Button>}</>}
        </Row>))}</Rows>}
      {made && made.some((item) => item.status === "unknown") && <Note>{st("machines.orderUnconfirmed")}</Note>}
    </>
  );
}
