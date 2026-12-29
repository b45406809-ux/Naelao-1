"use client";

import * as React from "react";
import { listContainerInstallations, type Project } from "@/lib/api";
import { Icon } from "../icons";
import { Button, Dialog, Empty, IconButton, Loading, Note, PanelHead, Select, useLoad } from "../kit";
import { useSession } from "../shell/SessionContext";
import { AppFrame, appAddress } from "./machines/AppFrame";
import { AppSettings } from "./machines/AppSettings";
import { appChoices, type AppChoice } from "./machines/machines";
import { useBotScope } from "./machines/shared";
import { useBotWire } from "./machines/wire";
import type { PanelProps } from "./registry";

/** The page or app a bot made, as it looks now. */
export default function WebPreview({ spaceId, session, bot, small }: PanelProps) {
  const { scoped, picker } = useBotScope(bot);
  return (
    <div className="n-stack">
      <PanelHead title="Web preview">{!small && picker}</PanelHead>
      {scoped ? <Preview key={scoped.id} spaceId={spaceId} session={session} bot={scoped} small={small} /> : <Loading />}
    </div>
  );
}

function Preview({ spaceId, session, bot, small }: Pick<PanelProps, "spaceId" | "session" | "small"> & { bot: Project }) {
  const { draft } = useSession();
  const { send } = useBotWire(spaceId, session, bot);
  const [picked, setPicked] = React.useState("");
  const [turn, setTurn] = React.useState(0);
  const [settings, setSettings] = React.useState(false);
  const { data, error, reload } = useLoad(async () => {
    const own: AppChoice[] = [];
    let missing = false;
    const add = await listContainerInstallations(spaceId, session, bot.id).then((result) => appChoices(result.installations, bot.id), () => { missing = true; return []; });
    if (add.length === 0) own.push({ appId: String(bot.channel_config?.app_id ?? bot.id), oneBot: false, label: bot.name });
    // Asked the way the frame asks, so a frame never shows an error page. 404 means nothing was built.
    let closed = false;
    const apps = await Promise.all([...add, ...own].map(async (app) => { const page = await fetch(appAddress(spaceId, bot.id, app)); if (!page.ok && page.status !== 404) closed = true; return page.ok ? [app] : []; }));
    return { apps: apps.flat(), missing, closed };
  }, [spaceId, session, bot.id]);
  if (!data) return error ? <Note tone="bad"><span className="n-line">The preview did not load.<Button size="small" tone="line" onClick={() => void reload()}>Try again</Button></span></Note> : <Loading />;
  const app = data.apps.find((item) => item.appId === picked) ?? data.apps[0];
  if (!app) return (
    <>
      {data.missing && <Note tone="warn">Add-ons could not be checked just now.</Note>}
      {data.closed ? <Empty title="No page to show"><span>If {bot.name} made one, it cannot be opened here yet. A page that is on the web opens at its own address.</span></Empty> : <Empty title="No page yet"><span>When {bot.name} makes a web page or a small app, you see it here.</span>{!small && <Button tone="line" onClick={() => draft("Make a web page that ")}>Ask for a page</Button>}</Empty>}
    </>);
  const maySee = app.settings && app.capabilities?.includes("extension.settings.read");
  return (
    <>
      {!small && <span className="n-line">
        {data.apps.length > 1 ? <span style={{ width: "min(260px, 100%)" }}><Select aria-label="App" value={app.appId} onChange={(event) => setPicked(event.target.value)}>{data.apps.map((item) => <option key={item.appId} value={item.appId}>{item.label}</option>)}</Select></span> : <span className="n-grey">{app.label}</span>}
        <span className="n-push" />
        {maySee && <IconButton icon="gear" label="App settings" onClick={() => setSettings(true)} />}
        <IconButton icon="refresh" label="Load again" onClick={() => setTurn((now) => now + 1)} />
        <a className="n-icon" aria-label="Open in a new tab" title="Open in a new tab" href={appAddress(spaceId, bot.id, app)} target="_blank" rel="noreferrer"><Icon name="external" /></a>
      </span>}
      <AppFrame key={`${app.appId}:${turn}`} spaceId={spaceId} botId={bot.id} session={session} app={app} send={send} {...(small ? { height: 220 } : {})} />
      {settings && app.settings && app.install && <Dialog wide title="App settings" onClose={() => setSettings(false)}><AppSettings spaceId={spaceId} botId={bot.id} installId={app.install.id} schema={app.settings} mayChange={app.capabilities?.includes("extension.settings.configure") ?? false} session={session} /></Dialog>}
    </>
  );
}
