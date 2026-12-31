"use client";

import * as React from "react";
import { BotTile } from "../avatar";
import { More, PanelHead, Pill, Row, Rows, Segment } from "../kit";
import { useShell } from "../shell/ShellData";
import { BotRuntime } from "./machines/BotRuntime";
import { FolderRules } from "./machines/FolderRules";
import { useEngine } from "../shell/SessionContext";
import { LiveBrowsers, useLiveBrowsers } from "./machines/LiveBrowser";
import { Rented } from "./machines/Rented";
import { Services } from "./machines/Services";
import { Later, useBotScope, useCanManage } from "./machines/shared";
import { SpaceComputer } from "./machines/SpaceComputer";
import { YourComputers } from "./machines/YourComputers";
import type { PanelProps } from "./registry";
import { t } from "@/lib/i18n/screens/panels-a";

const TABS = [{ value: "bots", label: "panelsA.computers.bots" }, { value: "yours", label: "panelsA.computers.yours" }, { value: "builders", label: "panelsA.computers.builders" }] as const;
type Tab = (typeof TABS)[number]["value"];

/** The computers bots work on: the ones Naelao runs and the person's own. */
export default function Computers({ spaceId, session, small, rest }: PanelProps) {
  const [tab, setTab] = React.useState<Tab>(() => TABS.find((item) => item.value === rest[0])?.value ?? "bots");
  return (
    <div className="n-stack">
      <PanelHead title={t("panelsA.computers.title")}>{!small && <Segment label={t("panelsA.show")} value={tab} options={TABS.map((item) => ({ value: item.value, label: t(item.label) }))} onChange={setTab} />}</PanelHead>
      {small || tab === "bots" ? <BotsComputers spaceId={spaceId} session={session} small={small} />
        : tab === "yours" ? <><YourComputers spaceId={spaceId} session={session} /><More title={t("panelsA.computers.mayDo")}><FolderRules spaceId={spaceId} session={session} /></More></>
          : <Builders spaceId={spaceId} session={session} />}
    </div>
  );
}

type Scope = Pick<PanelProps, "spaceId" | "session">;
function BotsComputers({ spaceId, session, small }: Scope & { small: boolean }) {
  const { bots, liveRuns, go } = useShell();
  const live = useLiveBrowsers(spaceId, session, useEngine().chatSessionId);
  const working = bots.filter((bot) => liveRuns[bot.id]?.running);
  return (
    <>
      <LiveBrowsers spaceId={spaceId} session={session} live={live} />
      {working.length > 0 && <Rows>{working.slice(0, small ? 4 : undefined).map((bot) => <Row key={bot.id} lead={<BotTile id={bot.id} name={bot.name} avatarKey={bot.avatar_key} size={30} />} title={bot.name} sub={liveRuns[bot.id]?.steps.at(-1)} onOpen={() => go(`bots/${bot.id}`)}><Pill tone="green">{t("panelsA.working")}</Pill></Row>)}</Rows>}
      {live.open?.length === 0 && working.length === 0 && <span className="n-grey">{t("panelsA.computers.idle")}</span>}
      {!small && <SpaceComputer spaceId={spaceId} session={session} />}
    </>
  );
}

function Builders({ spaceId, session }: Scope) {
  const { scoped, picker } = useBotScope(undefined, "first");
  const canManage = useCanManage();
  return (
    <>
      <span className="n-line"><strong>{t("panelsA.computers.oneBot")}</strong><span className="n-push" />{picker}</span>
      {scoped && <div key={scoped.id}><BotRuntime spaceId={spaceId} botId={scoped.id} session={session} /><Later title={t("panelsA.computers.rented")}><Rented spaceId={spaceId} botId={scoped.id} session={session} /></Later></div>}
      <strong style={{ marginTop: 12 }}>{t("panelsA.computers.paid")}</strong>
      <Services spaceId={spaceId} session={session} canManage={canManage} />
    </>
  );
}
