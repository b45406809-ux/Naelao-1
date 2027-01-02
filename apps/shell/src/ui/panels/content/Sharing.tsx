"use client";

import * as React from "react";
import { getExtensionSharing, setExtensionSharing } from "@/lib/api";
import { Failed, Loading, Note, Row, Rows, Switch, useLoad } from "../../kit";
import { useAct, type Scope } from "../bots/parts";
import { niceName } from "./addons";
import { t as st } from "@/lib/i18n/screens/content";

/** One switch for each add-on this one shares data with. Off stops the sharing; both stay added. */
export function Sharing({ spaceId, session, botId, installId, name }: Scope & { botId: string; installId: string; name: string }) {
  const { busy, error, act } = useAct();
  const { data, error: failed, reload } = useLoad(() => getExtensionSharing(spaceId, botId, installId, session), [spaceId, session, botId, installId]);
  if (!data) return failed ? <Failed onRetry={() => void reload()}>{failed}</Failed> : <Loading rows={1} />;
  if (!data.sources.length) return null;
  return <>
    <Rows label={st("content.sharing.title")}>{data.sources.map(({ source, on }) => { const other = niceName(source); return (
      <Row key={source} title={other} sub={on ? undefined : st("content.sharing.off")}>
        <Switch label={st("content.sharing.with", { name, other })} on={on} disabled={Boolean(busy)} onChange={(next) => void act(source, async () => {
          await setExtensionSharing(spaceId, botId, installId, source, next, session); await reload();
        }, st(next ? "content.sharing.turnedOn" : "content.sharing.turnedOff", { name, other }))} />
      </Row>); })}</Rows>
    {error && <Note tone="bad">{error}</Note>}
  </>;
}
