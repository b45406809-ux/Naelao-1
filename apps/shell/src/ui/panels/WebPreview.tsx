"use client";

import { t } from "@/lib/i18n/screens/panels-b";
import * as React from "react";
import { LiveWork } from "../live";
import { getAppPreview, listContainerInstallations, type Project } from "@/lib/api";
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
      <PanelHead title={t("panelsB.web.title")}>{!small && picker}</PanelHead>
      {scoped && <Running key={`run:${scoped.id}`} spaceId={spaceId} session={session} bot={scoped} small={small} />}
      {scoped ? <Preview key={scoped.id} spaceId={spaceId} session={session} bot={scoped} small={small} /> : <Loading />}
    </div>
  );
}

/** An app the bot left running on its cloud computer, shown from its own address. Nothing when none runs. */
function Running({ spaceId, session, bot, small }: Pick<PanelProps, "spaceId" | "session" | "small"> & { bot: Project }) {
  const worked = React.useContext(LiveWork);
  const [turn, setTurn] = React.useState(0);
  // A link holds for ten minutes, so it is asked for again when the panel is opened, after work, and on reload.
  const { data } = useLoad(() => getAppPreview(spaceId, bot.id, session).catch(() => ({ running: false as const })), [spaceId, session, bot.id, worked, turn]);
  const url = data?.running && "url" in data ? data.url : undefined;
  if (!url) return null;
  return (
    <>
      {!small && <span className="n-line"><span className="n-grey">{t("panelsB.web.running")}</span><span className="n-push" />
        <IconButton icon="refresh" label={t("panelsB.web.reload")} onClick={() => setTurn((now) => now + 1)} />
        <a className="n-icon" aria-label={t("panelsB.web.newTab")} title={t("panelsB.web.newTab")} href={url} target="_blank" rel="noreferrer"><Icon name="external" /></a>
      </span>}
      <iframe key={url} title={t("panelsB.web.running")} src={url} sandbox="allow-scripts allow-forms" referrerPolicy="same-origin" style={{ display: "block", width: "100%", height: small ? 220 : "min(68vh, 640px)", border: "1px solid var(--line)", borderRadius: 22, background: "#fff" }} />
    </>
  );
}

function Preview({ spaceId, session, bot, small }: Pick<PanelProps, "spaceId" | "session" | "small"> & { bot: Project }) {
  const { draft } = useSession();
  const { send } = useBotWire(spaceId, session, bot);
  const [picked, setPicked] = React.useState("");
  const [turn, setTurn] = React.useState(0);
  // The page is opened again after a reply that did some work.
  const worked = React.useContext(LiveWork);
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
  if (!data) return error ? <Note tone="bad"><span className="n-line">{t("panelsB.web.loadFail")}<Button size="small" tone="line" onClick={() => void reload()}>{t("panelsB.web.tryAgain")}</Button></span></Note> : <Loading />;
  const app = data.apps.find((item) => item.appId === picked) ?? data.apps[0];
  if (!app) return (
    <>
      {data.missing && <Note tone="warn">{t("panelsB.web.addonsUnchecked")}</Note>}
      {data.closed ? <Empty title={t("panelsB.web.noShow")}><span>{t("panelsB.web.cannotOpen", { name: bot.name })}</span></Empty> : <Empty title={t("panelsB.web.noPage")}><span>{t("panelsB.web.whenMakes", { name: bot.name })}</span>{!small && <Button tone="line" onClick={() => draft("Make a web page that ")}>{t("panelsB.web.askPage")}</Button>}</Empty>}
    </>);
  const maySee = app.settings && app.capabilities?.includes("extension.settings.read");
  return (
    <>
      {!small && <span className="n-line">
        {data.apps.length > 1 ? <span style={{ width: "min(260px, 100%)" }}><Select aria-label={t("panelsB.web.app")} value={app.appId} onChange={(event) => setPicked(event.target.value)}>{data.apps.map((item) => <option key={item.appId} value={item.appId}>{item.label}</option>)}</Select></span> : <span className="n-grey">{app.label}</span>}
        <span className="n-push" />
        {maySee && <IconButton icon="gear" label={t("panelsB.web.appSettings")} onClick={() => setSettings(true)} />}
        <IconButton icon="refresh" label={t("panelsB.web.reload")} onClick={() => setTurn((now) => now + 1)} />
        <a className="n-icon" aria-label={t("panelsB.web.newTab")} title={t("panelsB.web.newTab")} href={appAddress(spaceId, bot.id, app)} target="_blank" rel="noreferrer"><Icon name="external" /></a>
      </span>}
      <AppFrame key={`${app.appId}:${turn}:${worked}`} spaceId={spaceId} botId={bot.id} session={session} app={app} send={send} {...(small ? { height: 220 } : {})} />
      {settings && app.settings && app.install && <Dialog wide title={t("panelsB.web.appSettings")} onClose={() => setSettings(false)}><AppSettings spaceId={spaceId} botId={bot.id} installId={app.install.id} schema={app.settings} mayChange={app.capabilities?.includes("extension.settings.configure") ?? false} session={session} /></Dialog>}
    </>
  );
}
