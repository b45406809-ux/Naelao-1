"use client";

import * as React from "react";
import { Button, Empty, Loading, PanelHead, Row, Rows } from "../kit";
import { useEngine } from "../shell/SessionContext";
import { useShell } from "../shell/ShellData";
import { LiveBrowsers, useLiveBrowsers } from "./machines/LiveBrowser";
import { machineState, screenGrant } from "./machines/machines";
import { MachineScreen } from "./machines/Screen";
import { useNow } from "./machines/shared";
import { useMachines } from "./machines/YourComputers";
import type { PanelProps } from "./registry";

/** What a bot sees on its screen, with a way to take over. */
export default function ComputerView({ spaceId, session, bot, small }: PanelProps) {
  const engine = useEngine();
  const { go } = useShell();
  const own = bot && bot.role !== "space" ? bot : undefined;
  const live = useLiveBrowsers(spaceId, session, engine.chatSessionId);
  const machines = useMachines(spaceId, session, own?.id);
  const [viewing, setViewing] = React.useState<string | null>(null);
  const now = useNow();
  const stream = typeof bot?.channel_config?.desktop_stream_url === "string" && bot.channel_config.desktop_stream_url.startsWith("https://") ? bot.channel_config.desktop_stream_url : null;
  const mine = (machines.data ?? []).flatMap((machine) => { const grant = screenGrant(machine, session.endUserId, own?.id); const botId = grant?.projectId ?? bot?.id; return grant && botId && machineState(machine, now) === "online" ? [{ machine, grant, botId }] : []; });
  const loading = live.open === null || (!machines.data && !machines.error);
  const nothing = !loading && !live.open?.length && !stream && mine.length === 0;
  return (
    <div className="n-stack">
      <PanelHead title="Computer view" />
      <LiveBrowsers spaceId={spaceId} session={session} live={live} big={!small} />
      {stream && <iframe title={`Screen of ${bot?.name ?? "the bot"}`} src={stream} referrerPolicy="no-referrer" allow="clipboard-read; clipboard-write" style={{ display: "block", width: "100%", height: small ? 220 : "min(68vh, 640px)", border: "1px solid var(--line)", borderRadius: 22 }} />}
      {mine.length > 0 && <Rows label="Your computers">{mine.map(({ machine, grant, botId }) => (
        <React.Fragment key={machine.machineId}>
          <Row title={machine.name} sub={grant.screen === "control" ? "Watch, or use mouse and keyboard" : "Watch"}><Button size="small" tone="line" onClick={() => setViewing(viewing === machine.machineId ? null : machine.machineId)}>{viewing === machine.machineId ? "Close" : "See screen"}</Button></Row>
          {viewing === machine.machineId && <div style={{ padding: "12px 0" }}><MachineScreen spaceId={spaceId} botId={botId} machineId={machine.machineId} name={machine.name} control={grant.screen === "control"} session={session} /></div>}
        </React.Fragment>))}</Rows>}
      {loading && !live.open?.length && <Loading />}
      {nothing && <Empty title="No screen to watch"><span>When a bot opens a website or uses a computer, you can watch it here and take over.</span>{!small && <Button tone="line" onClick={() => go("computers")}>See computers</Button>}</Empty>}
    </div>
  );
}
