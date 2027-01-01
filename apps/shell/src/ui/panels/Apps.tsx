"use client";

import * as React from "react";
import { getConnectorStatus, getCustomAppsNeedingReconnect } from "@/lib/api";
import { Button, Empty, Failed, Loading, Note, PanelHead, Row, Rows, Segment, useLoad } from "../kit";
import { useSession } from "../shell/SessionContext";
import { useShell } from "../shell/ShellData";
import type { PanelProps } from "./registry";
import { words } from "./reach/common";
import { BotAccess, useAccess } from "./reach/apps/Access";
import { Accounts } from "./reach/apps/Accounts";
import { whoUses } from "./reach/apps/apps";
import { Catalogue, useConnect } from "./reach/apps/Catalogue";
import { OwnApps } from "./reach/apps/OwnApps";
import { ProjectApps } from "./reach/apps/ProjectApps";
import { Websites } from "./reach/apps/Websites";
import { t } from "@/lib/i18n/screens/panels-a";

type Tab = "apps" | "websites" | "own";

export default function Apps(props: PanelProps) {
  if (props.project) return <div className="n-stack"><PanelHead title={t("panelsA.apps.title")} lead={t("panelsA.apps.projectLead")} /><ProjectApps spaceId={props.spaceId} session={props.session} projectId={props.project.id} small={props.small} /></div>;
  return props.bot && props.bot.role !== "space" ? <BotApps {...props} bot={props.bot} /> : <SpaceApps {...props} />;
}

function useApps({ spaceId, session }: PanelProps) {
  const list = useLoad(() => getConnectorStatus(spaceId, session), [spaceId, session]);
  const access = useAccess(spaceId, session, list.data ?? []);
  const connect = useConnect(spaceId, session, list.data, async () => { await Promise.all([list.reload(), access.reload()]); });
  return { list, access, connect };
}

function SpaceApps(props: PanelProps) {
  const { spaceId, session, small, rest } = props;
  const { bots } = useShell();
  const { list, access, connect } = useApps(props);
  const [tab, setTab] = React.useState<Tab>(rest[0] === "websites" || rest[0] === "own" ? rest[0] : "apps");
  const { go } = useShell();
  const { data: broken } = useLoad(() => getCustomAppsNeedingReconnect(spaceId, session), [spaceId, session]);
  const [again, setAgain] = React.useState("");
  if (small) {
    const apps = access.apps.slice(0, 5);
    return (
      <div className="n-stack">
        <PanelHead title={t("panelsA.apps.title")}><span className="n-actions"><Button size="small" onClick={() => go("connectors")}>{t("panelsA.open")}</Button></span></PanelHead>
        {list.error || access.error ? <Failed onRetry={() => { void list.reload(); void access.reload(); }}>{list.error ?? access.error}</Failed> : !list.data || !access.ready ? <Loading />
          : apps.length === 0 ? <Empty title={t("panelsA.apps.none")}>{t("panelsA.apps.noneText")}</Empty>
            : <Rows>{apps.map((app) => <Row key={app.key} title={app.name} sub={whoUses(app, bots, access.grants)} />)}</Rows>}
      </div>
    );
  }
  return (
    <div className="n-stack">
      <PanelHead title={t("panelsA.apps.connected")}><Segment<Tab> label={t("panelsA.apps.kind")} value={tab} onChange={setTab} options={[{ value: "apps", label: t("panelsA.apps.title") }, { value: "websites", label: t("panelsA.apps.websites") }, { value: "own", label: t("panelsA.apps.own") }]} /></PanelHead>
      {tab !== "websites" && broken?.map((id) => <Note key={id} tone="warn"><span className="n-line">{t("panelsA.apps.broken", { name: words(id) })}<Button size="small" tone="line" aria-label={t("panelsA.apps.signInTo", { name: words(id) })} onClick={() => { setAgain(id); setTab("own"); }}>{t("panelsA.apps.signIn")}</Button></span></Note>)}
      {tab === "websites" ? <Websites spaceId={spaceId} session={session} bots={bots} small={false} />
        : list.error && !list.data ? <Failed onRetry={() => void list.reload()}>{list.error}</Failed> : !list.data ? <Loading rows={5} />
          : tab === "apps" ? <Catalogue spaceId={spaceId} session={session} connectors={list.data} access={access} bots={bots} connect={connect} reload={async () => { await Promise.all([list.reload(), access.reload()]); }} />
            : <OwnApps spaceId={spaceId} session={session} connectors={list.data} bots={bots} again={again} onChange={async () => { await Promise.all([list.reload(), access.reload()]); }} />}
      {tab === "apps" && <Accounts spaceId={spaceId} session={session} />}
      {connect.dialog}
    </div>
  );
}

function BotApps({ bot, ...props }: PanelProps & { bot: NonNullable<PanelProps["bot"]> }) {
  const { spaceId, session, small } = props;
  const { bots, go } = useShell();
  const { openPanel } = useSession();
  const { list, access } = useApps(props);
  const [tab, setTab] = React.useState<"apps" | "websites">("apps");
  const apps = small ? access.apps.slice(0, 4) : access.apps;
  return (
    <div className="n-stack">
      <PanelHead title={t("panelsA.apps.title")}>{small ? <span className="n-actions"><Button size="small" onClick={() => openPanel("apps")}>{t("panelsA.open")}</Button></span>
        : <Segment label={t("panelsA.apps.kind")} value={tab} onChange={setTab} options={[{ value: "apps", label: t("panelsA.apps.title") }, { value: "websites", label: t("panelsA.apps.websites") }]} />}</PanelHead>
      {tab === "websites" ? <Websites spaceId={spaceId} session={session} projectId={bot.id} bots={bots} small={false} />
        : list.error || access.error ? <Failed onRetry={() => { void list.reload(); void access.reload(); }}>{list.error ?? access.error}</Failed>
          : !list.data || !access.ready ? <Loading />
            : apps.length === 0 ? <Empty title={t("panelsA.apps.none")}>{t("panelsA.apps.connectOne", { name: bot.name })}<Button tone="line" onClick={() => go("connectors")}>{t("panelsA.apps.connect")}</Button></Empty>
              : <><BotAccess access={access} bot={bot} apps={apps} />{!small && <Button tone="line" icon="plus" style={{ alignSelf: "flex-start" }} onClick={() => go("connectors")}>{t("panelsA.apps.connectAnother")}</Button>}</>}
    </div>
  );
}
