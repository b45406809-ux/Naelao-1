"use client";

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
  if (!open) return <span className="n-grey">Making videos with Higgsfield is not open yet.</span>;
  if (!account) return (
    <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void act("connect", async () => { await call("higgsfield-connect", { api_key: key }, true); setKey(""); await onChange(); }, "Connected"); }}>
      <Field label="Higgsfield key and secret" hint="From your own Higgsfield account. Higgsfield bills you directly."><Input type="password" autoComplete="off" placeholder="KEY_ID:KEY_SECRET" value={key} onChange={(event) => setKey(event.target.value)} /></Field>
      <Problem>{error}</Problem>
      <span><Button type="submit" tone="dark" busy={busy === "connect"} disabled={key.length < 16}>Connect</Button></span>
    </form>);
  const at = { account_id: account.id }, link = account.agentPortLinkStatus, shared = link === "active";
  const submit = async (of: Estimate) => {
    const idem = order || newKey();
    setOrder(idem);
    const result = await call<{ requiresConfirmation?: boolean; estimate?: Estimate; submitted?: boolean; request?: Made }>("higgsfield-submit", { ...at, estimate_id: of.id, confirmed_usd: of.amountUsd, idempotency_key: idem, request: { prompt } }, true);
    if (result.requiresConfirmation && result.estimate) { setEstimate(result.estimate); throw new Error(`The price changed to $${result.estimate.amountUsd}. Look at it, then try again.`); }
    setEstimate(null);
    if (result.submitted) { setPrompt(""); setOrder(""); say("Your video is being made"); } else if (result.request?.status === "unknown") say("Higgsfield has not confirmed it. Get the price again and send it again, it counts once.");
    await reload();
  };
  const change = (request: Made, what: "status" | "cancel" | "delete", done?: string) => act(request.id, async () => { await call(`higgsfield-${what}`, { ...at, request_id: request.id }, true); await reload(); }, done);
  return (
    <>
      <Row title="Your Higgsfield account" sub={shared ? "The Space bot may see prices and make videos" : link === "pending" || link === "revoking" ? "Being changed" : "Only you can make videos"}>
        <Pill tone="green">Connected</Pill>
        <Menu label="Higgsfield options" items={[
          shared ? { label: "Stop sharing with the Space bot", icon: "close", onSelect: () => confirm({ title: "Stop sharing Higgsfield?", text: "The Space bot can no longer make videos.", yes: "Stop sharing", red: true, run: async () => { await call("higgsfield-agentport-revoke", at, true); await onChange(); say("No longer shared"); } }) }
            : { label: link === "unknown" ? "Try sharing again" : "Share with the Space bot", icon: "link", disabled: link === "pending" || link === "revoking", onSelect: () => confirm({ title: "Let the Space bot make videos?", text: "It can see prices and order videos. Higgsfield charges your account. The bot never sees your key.", yes: "Let it", run: async () => { await call("higgsfield-agentport-share", at, true); await onChange(); say("Shared"); } }) },
          { label: "Disconnect", icon: "trash", bad: true, onSelect: () => confirm({ title: "Disconnect Higgsfield?", text: "Your key is deleted here. Videos you have not saved can no longer be opened from Naelao.", yes: "Disconnect", red: true, run: async () => { await call("higgsfield-disconnect", at, true); await onChange(); say("Disconnected"); } }) },
        ]} />
      </Row>
      <Field label="What should the video show?"><TextArea rows={4} maxLength={10_000} value={prompt} onChange={(event) => { setPrompt(event.target.value); setEstimate(null); setOrder(""); }} /></Field>
      <span className="n-line">{estimate ? <><strong>${estimate.amountUsd}</strong><span className="n-grey">until {moment(estimate.expiresAt)}</span><Button tone="dark" onClick={() => confirm({ title: `Make it for $${estimate.amountUsd}?`, text: "Higgsfield charges your account.", yes: "Make it", run: () => submit(estimate) })}>Make the video</Button></>
        : <Button tone="line" busy={busy === "price"} disabled={!prompt.trim()} onClick={() => void act("price", async () => setEstimate((await call<{ estimate: Estimate }>("higgsfield-estimate", { ...at, request: { prompt } }, true)).estimate))}>See the price</Button>}</span>
      <Problem>{error}</Problem>
      {made && made.length > 0 && <Rows label="Your videos">{made.map((item) => (
        <Row key={item.id} title={item.videoUrl ? <a href={item.videoUrl} target="_blank" rel="noreferrer">Open the video</a> : `Video ${item.id.slice(0, 8)}`} sub={`$${item.estimatedUsd}${item.expiresAt ? `. Save it before ${moment(item.expiresAt)}` : ""}`}>
          <span>{item.status === "nsfw" ? "Refused" : words(item.status)}</span>
          {OVER.includes(item.status) ? <Button size="small" busy={busy === item.id} onClick={() => confirm({ title: "Delete this video?", text: "It cannot be opened from here again.", yes: "Delete", red: true, run: async () => { await call("higgsfield-delete", { ...at, request_id: item.id }, true); await reload(); say("Deleted"); } })}>Delete</Button>
            : <><Button size="small" busy={busy === item.id} onClick={() => void change(item, "status")}>Check</Button>{item.status === "queued" && <Button size="small" tone="line" disabled={busy !== null} onClick={() => void change(item, "cancel", "Cancelled")}>Cancel</Button>}</>}
        </Row>))}</Rows>}
      {made && made.some((item) => item.status === "unknown") && <Note>One order is not confirmed yet. Do not order it again before you have checked it.</Note>}
    </>
  );
}
