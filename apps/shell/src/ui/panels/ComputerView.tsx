"use client";

import * as React from "react";
import { Button, Empty, Loading, PanelHead, Row, Rows } from "../kit";
import { useEngine } from "../shell/SessionContext";
import { useShell } from "../shell/ShellData";
import { CloudDesktop } from "./machines/CloudDesktop";
import { LiveBrowsers, useLiveBrowsers } from "./machines/LiveBrowser";
import { machineState, screenGrant } from "./machines/machines";
import { MachineScreen } from "./machines/Screen";
import { useNow } from "./machines/shared";
import { useMachines } from "./machines/YourComputers";
import type { PanelProps } from "./registry";
import { t } from "@/lib/i18n/screens/panels-a";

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
  const nothing = !loading && !own && !live.open?.length && !stream && mine.length === 0;
  return (
    <div className="n-stack">
      <PanelHead title={t("panelsA.view.title")} />
      <LiveBrowsers spaceId={spaceId} session={session} live={live} big={!small} />
      {own && <CloudDesktop spaceId={spaceId} projectId={own.id} session={session} />}
      {stream && <iframe title={bot?.name ? t("panelsA.view.screenOf", { name: bot.name }) : t("panelsA.view.screenOfBot")} src={stream} referrerPolicy="no-referrer" allow="clipboard-read; clipboard-write" style={{ display: "block", width: "100%", height: small ? 220 : "min(68vh, 640px)", border: "1px solid var(--line)", borderRadius: 22 }} />}
      {mine.length > 0 && <Rows label={t("panelsA.computers.yours")}>{mine.map(({ machine, grant, botId }) => (
        <React.Fragment key={machine.machineId}>
          <Row title={machine.name} sub={grant.screen === "control" ? t("panelsA.view.control") : t("panelsA.view.watch")}><Button size="small" tone="line" onClick={() => setViewing(viewing === machine.machineId ? null : machine.machineId)}>{viewing === machine.machineId ? t("panelsA.close") : t("panelsA.view.see")}</Button></Row>
          {viewing === machine.machineId && <div style={{ padding: "12px 0" }}><MachineScreen spaceId={spaceId} botId={botId} machineId={machine.machineId} name={machine.name} control={grant.screen === "control"} session={session} /></div>}
        </React.Fragment>))}</Rows>}
      {loading && !live.open?.length && <Loading />}
      {nothing && <Empty title={t("panelsA.view.noneTitle")}><span>{t("panelsA.view.none")}</span>{!small && <Button tone="line" onClick={() => go("computers")}>{t("panelsA.view.seeComputers")}</Button>}</Empty>}
    </div>
  );
}
