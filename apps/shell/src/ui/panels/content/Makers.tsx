"use client";

import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { getExtensionPublisherRevocation, listExtensionPublisherKeys, registerExtensionPublisherKey, revokeExtensionPublisherKey } from "@/lib/api";
import { Button, Failed, Field, Input, Loading, Note, Row, Rows, useFeedback, useLoad } from "../../kit";
import { useAct, type Scope } from "../bots/parts";
import { shortDate } from "../work/format";
import { t as st } from "@/lib/i18n/screens/content";

/** Makers whose sealed add-ons this Space accepts. */
export function Makers({ spaceId, session }: Scope) {
  const { confirm, say } = useFeedback();
  const { busy, error, act } = useAct();
  const { data, error: failed, reload } = useLoad(() => listExtensionPublisherKeys(spaceId, session), [spaceId, session]);
  const [name, setName] = React.useState(""), [key, setKey] = React.useState("");
  if (failed) return <Failed onRetry={() => void reload()}>{failed}</Failed>;
  if (!data) return <Loading rows={2} />;
  const check = (id: string) => act(id, async () => { const now = await getExtensionPublisherRevocation(spaceId, session, id); say(now.status === "drained" ? t("t.makerStopped") : t("t.stillFinishing", { count: now.active_work_count })); });
  return <>
    <p className="n-grey">{st("content.makers.intro")}</p>
    {data.publishers.length > 0 && <Rows>{data.publishers.map((item) => <Row key={item.key_id} title={item.publisher_id} sub={item.status === "active" ? st("content.makers.since", { date: shortDate(item.created_at) }) : st("content.makers.notSince", { date: shortDate(item.revoked_at ?? item.created_at) })}>
      {item.status === "active" ? <Button size="small" onClick={() => confirm({ title: st("content.makers.stopTitle", { name: item.publisher_id }), text: st("content.makers.stopText"), yes: st("content.makers.stop"), red: true, run: async () => {
        const done = await revokeExtensionPublisherKey(spaceId, session, item.key_id); await reload(); say(t("t.addonsStopped", { count: done.disabled_installation_count })); } })}>{st("content.makers.stop")}</Button>
        : <Button size="small" busy={busy === item.key_id} onClick={() => void check(item.key_id)}>{st("content.makers.stopped")}</Button>}
    </Row>)}</Rows>}
    <form className="n-stack" onSubmit={(event) => { event.preventDefault(); confirm({ title: st("content.makers.trustTitle", { name: name.trim() }), text: st("content.makers.trustText"), yes: st("content.makers.trust"), run: async () => { await registerExtensionPublisherKey(spaceId, session, name.trim(), key.trim()); setName(""); setKey(""); await reload(); say(t("t.trusted")); } }); }}>
      <Field label={st("content.makers.maker")}><Input required value={name} placeholder="acme-tools" onChange={(event) => setName(event.target.value)} /></Field>
      <Field label={st("content.makers.publicKey")}><Input required value={key} onChange={(event) => setKey(event.target.value)} /></Field>
      {error && <Note tone="bad">{error}</Note>}
      <span><Button type="submit" tone="line" disabled={!name.trim() || !key.trim()}>{st("content.makers.trustThis")}</Button></span>
    </form>
  </>;
}
