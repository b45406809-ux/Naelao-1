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

const TABS = [{ value: "bots", label: "Bots' computers" }, { value: "yours", label: "Your computers" }, { value: "builders", label: "For builders" }] as const;
type Tab = (typeof TABS)[number]["value"];

/** The computers bots work on: the ones Naelao runs and the person's own. */
export default function Computers({ spaceId, session, small, rest }: PanelProps) {
  const [tab, setTab] = React.useState<Tab>(() => TABS.find((item) => item.value === rest[0])?.value ?? "bots");
  return (
    <div className="n-stack">
      <PanelHead title="Computers">{!small && <Segment label="Show" value={tab} options={TABS} onChange={setTab} />}</PanelHead>
      {small || tab === "bots" ? <BotsComputers spaceId={spaceId} session={session} small={small} />
        : tab === "yours" ? <><YourComputers spaceId={spaceId} session={session} /><More title="What bots may do there"><FolderRules spaceId={spaceId} session={session} /></More></>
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
      {working.length > 0 && <Rows>{working.slice(0, small ? 4 : undefined).map((bot) => <Row key={bot.id} lead={<BotTile id={bot.id} name={bot.name} avatarKey={bot.avatar_key} size={30} />} title={bot.name} sub={liveRuns[bot.id]?.steps.at(-1)} onOpen={() => go(`bots/${bot.id}`)}><Pill tone="green">Working</Pill></Row>)}</Rows>}
      {live.open?.length === 0 && working.length === 0 && <span className="n-grey">No bot is on a computer right now. When one opens a website you can watch it here.</span>}
      {!small && <SpaceComputer spaceId={spaceId} session={session} />}
    </>
  );
}

function Builders({ spaceId, session }: Scope) {
  const { scoped, picker } = useBotScope(undefined, "first");
  const canManage = useCanManage();
  return (
    <>
      <span className="n-line"><strong>One bot's computer</strong><span className="n-push" />{picker}</span>
      {scoped && <div key={scoped.id}><BotRuntime spaceId={spaceId} botId={scoped.id} session={session} /><Later title="Rented computers"><Rented spaceId={spaceId} botId={scoped.id} session={session} /></Later></div>}
      <strong style={{ marginTop: 12 }}>Paid services</strong>
      <Services spaceId={spaceId} session={session} canManage={canManage} />
    </>
  );
}
