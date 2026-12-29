"use client";

import * as React from "react";
import { getConnectorStatus, getCustomAppsNeedingReconnect } from "@/lib/api";
import { Button, Empty, Failed, Loading, Note, PanelHead, Row, Rows, Segment, useLoad } from "../kit";
import { useSession } from "../shell/SessionContext";
import { useShell } from "../shell/ShellData";
import type { PanelProps } from "./registry";
import { words } from "./reach/common";
import { BotAccess, useAccess } from "./reach/apps/Access";
import { whoUses } from "./reach/apps/apps";
import { Catalogue, useConnect } from "./reach/apps/Catalogue";
import { OwnApps } from "./reach/apps/OwnApps";
import { ProjectApps } from "./reach/apps/ProjectApps";
import { Websites } from "./reach/apps/Websites";

type Tab = "apps" | "websites" | "own";

export default function Apps(props: PanelProps) {
  if (props.project) return <div className="n-stack"><PanelHead title="Apps" lead="Accounts connected for this project only." /><ProjectApps spaceId={props.spaceId} session={props.session} projectId={props.project.id} small={props.small} /></div>;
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
        <PanelHead title="Apps"><span className="n-actions"><Button size="small" onClick={() => go("connectors")}>Open</Button></span></PanelHead>
        {list.error || access.error ? <Failed onRetry={() => { void list.reload(); void access.reload(); }}>{list.error ?? access.error}</Failed> : !list.data || !access.ready ? <Loading />
          : apps.length === 0 ? <Empty title="No apps connected yet">Bots can use an app once you connect it.</Empty>
            : <Rows>{apps.map((app) => <Row key={app.key} title={app.name} sub={whoUses(app, bots, access.grants)} />)}</Rows>}
      </div>
    );
  }
  return (
    <div className="n-stack">
      <PanelHead title="Connected apps"><Segment<Tab> label="Kind" value={tab} onChange={setTab} options={[{ value: "apps", label: "Apps" }, { value: "websites", label: "Websites" }, { value: "own", label: "Your own" }]} /></PanelHead>
      {tab !== "websites" && broken?.map((id) => <Note key={id} tone="warn"><span className="n-line">{words(id)} no longer accepts its sign-in.<Button size="small" tone="line" aria-label={`Sign in again to ${words(id)}`} onClick={() => { setAgain(id); setTab("own"); }}>Sign in again</Button></span></Note>)}
      {tab === "websites" ? <Websites spaceId={spaceId} session={session} bots={bots} small={false} />
        : list.error && !list.data ? <Failed onRetry={() => void list.reload()}>{list.error}</Failed> : !list.data ? <Loading rows={5} />
          : tab === "apps" ? <Catalogue spaceId={spaceId} session={session} connectors={list.data} access={access} bots={bots} connect={connect} />
            : <OwnApps spaceId={spaceId} session={session} connectors={list.data} bots={bots} again={again} onChange={async () => { await Promise.all([list.reload(), access.reload()]); }} />}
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
      <PanelHead title="Apps">{small ? <span className="n-actions"><Button size="small" onClick={() => openPanel("apps")}>Open</Button></span>
        : <Segment label="Kind" value={tab} onChange={setTab} options={[{ value: "apps", label: "Apps" }, { value: "websites", label: "Websites" }]} />}</PanelHead>
      {tab === "websites" ? <Websites spaceId={spaceId} session={session} projectId={bot.id} bots={bots} small={false} />
        : list.error || access.error ? <Failed onRetry={() => { void list.reload(); void access.reload(); }}>{list.error ?? access.error}</Failed>
          : !list.data || !access.ready ? <Loading />
            : apps.length === 0 ? <Empty title="No apps connected yet">Connect one and choose what {bot.name} may do with it.<Button tone="line" onClick={() => go("connectors")}>Connect an app</Button></Empty>
              : <><BotAccess access={access} bot={bot} apps={apps} />{!small && <Button tone="line" icon="plus" style={{ alignSelf: "flex-start" }} onClick={() => go("connectors")}>Connect another app</Button>}</>}
    </div>
  );
}
