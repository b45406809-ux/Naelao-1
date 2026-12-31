"use client";

import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { getConnectorDirectory, type ConnectorInfo, type DirectoryApp, type SessionCredentials } from "@/lib/api";
import { consumeConnectorReturnMarker, startConnectorConnect, startDirectoryConnect, submitManualConnectorKey } from "@/lib/connectorActions";
import { Button, Dialog, Empty, Field, Input, Loading, More, Note, Row, Rows, SearchField, Segment, useFeedback } from "../../../kit";
import { errorText, Letter, Problem, useAct } from "../common";
import { AccessTable, LevelSelect, type Access, type AccessBot } from "./Access";
import { appList, catalogueNote, whoUses, type AppItem } from "./apps";

/** Sign-in happens on the app's own page; it comes back here with a mark in the address. */
export function useConnect(spaceId: string, session: SessionCredentials, connectors: ConnectorInfo[] | null, reload: () => Promise<void>) {
  const { say } = useFeedback();
  const [busy, setBusy] = React.useState<string | null>(null);
  const [keyFor, setKeyFor] = React.useState<AppItem | null>(null);
  React.useEffect(() => {
    const back = (connectors ?? []).flatMap((item) => { const mark = consumeConnectorReturnMarker(item.id); return mark ? [{ item, mark }] : []; });
    const last = back[back.length - 1];
    if (!last) return;
    say(last.mark.error ? t("t.notConnected", { name: last.item.name }) : t("t.isConnected", { name: last.item.name }));
    void reload();
  }, [connectors, reload, say]);
  const connect = async (app: AppItem) => {
    setBusy(app.id);
    try {
      if (!app.curated) { await startDirectoryConnect(spaceId, session, app.id, window.location.href); return; }
      const { needsManualKey } = await startConnectorConnect(spaceId, session, app.curated, window.location.href);
      if (needsManualKey) { setKeyFor(app); setBusy(null); }
    } catch (cause) { say(errorText(cause, t("t.connectStart", { name: app.name }))); setBusy(null); }
  };
  const dialog = keyFor && <KeyDialog app={keyFor} onClose={() => setKeyFor(null)} save={async (key) => { await submitManualConnectorKey(spaceId, session, keyFor.id, key); say(t("t.isConnected", { name: keyFor.name })); setKeyFor(null); await reload(); }} />;
  return { busy, connect, dialog };
}
export type Connect = ReturnType<typeof useConnect>;

function KeyDialog({ app, save, onClose }: { app: AppItem; save: (key: string) => Promise<void>; onClose: () => void }) {
  const [key, setKey] = React.useState("");
  const { busy, error, act } = useAct();
  return (
    <Dialog title={`Connect ${app.name}`} onClose={onClose}>
      <form className="n-stack" onSubmit={(event) => { event.preventDefault(); if (key.trim()) void act("save", () => save(key.trim())); }}>
        <Field label="Key from the app" hint={`Find it in ${app.name}, usually under Settings, then API or Developers.`}><Input type="password" autoComplete="off" value={key} onChange={(event) => setKey(event.target.value)} /></Field>
        <p className="n-small n-grey">Keys stay locked away. Bots never see them.</p>
        <Problem>{error}</Problem>
        <div className="n-dialog-end"><Button size="big" onClick={onClose}>Not now</Button><Button size="big" tone="dark" type="submit" busy={busy !== null} disabled={!key.trim()}>Connect</Button></div>
      </form>
    </Dialog>
  );
}

const PAGE = 60;
function useDirectory(spaceId: string, session: SessionCredentials, query: string, sort: "popular" | "name") {
  const [state, setState] = React.useState<{ apps: DirectoryApp[]; next: string | null; note: string | null; loading: boolean }>({ apps: [], next: null, note: null, loading: true });
  const turn = React.useRef(0);
  const load = React.useCallback(async (cursor?: string) => {
    const mine = ++turn.current;
    setState((now) => ({ ...now, loading: true }));
    try {
      const page = await getConnectorDirectory(spaceId, session, { q: query.trim() || undefined, limit: PAGE, sort, cursor });
      if (mine === turn.current) setState((now) => ({ apps: cursor ? [...now.apps, ...page.apps] : page.apps, next: page.next_cursor ?? null, note: catalogueNote(page.providers), loading: false }));
    } catch { if (mine === turn.current) setState((now) => ({ apps: cursor ? now.apps : [], next: null, note: "The full list of apps can't be loaded right now. Try again in a minute.", loading: false })); }
  }, [spaceId, session, query, sort]);
  React.useEffect(() => {
    const timer = window.setTimeout(() => void load(), query.trim() ? 300 : 0);
    return () => { window.clearTimeout(timer); turn.current++; };
  }, [load, query]);
  return { ...state, more: () => state.next && void load(state.next) };
}

function Tile({ app, sub, busy, onConnect, onOpen }: { app: AppItem; sub: string; busy: boolean; onConnect: () => void; onOpen?: (() => void) | undefined }) {
  return (
    <div className="n-box n-line" style={{ flexWrap: "nowrap", gap: 12, minHeight: 74, padding: "12px 14px" }}>
      <Letter name={app.name} logo={app.logo} />
      <span className="n-row-text">
        {onOpen ? <button type="button" className="n-row-title" onClick={onOpen}>{app.name}</button> : <span className="n-row-title">{app.name}</span>}
        <span className="n-row-sub" style={{ display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{sub}</span>
      </span>
      {app.expired ? <Button tone="line" size="small" busy={busy} aria-label={`Sign in again to ${app.name}`} onClick={onConnect}>Sign in again</Button>
        : app.connected ? <strong className="n-small" style={{ color: "var(--t-green)" }}>On</strong>
          : <Button tone="line" size="small" busy={busy} aria-label={`Connect ${app.name}`} onClick={onConnect}>Connect</Button>}
    </div>
  );
}
export const tiles: React.CSSProperties = { gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 250px), 1fr))" };

export function Catalogue({ spaceId, session, connectors, access, bots, connect }: { spaceId: string; session: SessionCredentials; connectors: ConnectorInfo[]; access: Access; bots: AccessBot[]; connect: Connect }) {
  const [query, setQuery] = React.useState("");
  const [sort, setSort] = React.useState<"popular" | "name">("popular");
  const [open, setOpen] = React.useState<AppItem | null>(null);
  const directory = useDirectory(spaceId, session, query, sort);
  const { connected, more } = appList(connectors, directory.apps, query, sort);
  const soon = connectors.filter((item) => item.status === "coming_soon");
  const grantOf = (app: AppItem) => access.apps.find((item) => item.key === app.id);
  const subOf = (app: AppItem) => {
    if (app.expired) return "The sign-in stopped working";
    const grant = grantOf(app);
    return `${app.personal ? "Your own account, " : ""}${grant ? whoUses(grant, bots, access.grants) : "Connected"}`;
  };
  const tile = (app: AppItem) => <Tile key={app.id} app={app} sub={app.connected || app.expired ? subOf(app) : app.about || "Connect it and your bots can use it"} busy={connect.busy === app.id} onConnect={() => void connect.connect(app)} onOpen={app.connected || app.expired ? () => setOpen(app) : undefined} />;
  return (
    <>
      <SearchField value={query} onChange={setQuery} placeholder="Find an app" />
      {connected.length > 0 && <div className="n-grid" style={tiles}>{connected.map(tile)}</div>}
      {connected.length > 0 && !query && <AccessTable access={access} bots={bots} />}
      <div className="n-line"><strong>{query ? "Found" : connected.length ? "Add another app" : "Connect your first app"}</strong><span className="n-push" /><Segment label="Order" value={sort} onChange={setSort} options={[{ value: "popular", label: "Popular" }, { value: "name", label: "A to Z" }]} /></div>
      {directory.note && <Note>{directory.note}</Note>}
      {more.length > 0 && <div className="n-grid" style={tiles}>{more.map(tile)}</div>}
      {directory.loading ? <Loading rows={3} /> : more.length === 0 && query && connected.length === 0 ? <Empty title={`No app called "${query.trim()}"`}>Try another word, or connect it yourself under Your own.</Empty> : null}
      {directory.next && !directory.loading && <Button tone="line" onClick={directory.more}>Show more apps</Button>}
      {soon.length > 0 && !query && <More title="Coming soon"><Rows>{soon.map((app) => <Row key={app.id} lead={<Letter name={app.name} logo={app.logo} size={30} />} title={app.name} sub={app.summary} />)}</Rows></More>}
      {open && (
        <Dialog title={open.name} onClose={() => setOpen(null)}>
          <p className="n-lead">{open.expired ? "The app no longer accepts the saved sign-in. Sign in again to keep using it." : open.personal ? "This is your own account. Only bots working for you can use it." : "Shared by the business. Choose which bots may use it."}</p>
          {grantOf(open) && bots.length > 0 && <Rows>{bots.map((bot) => <Row key={bot.id} title={bot.name}><LevelSelect access={access} app={grantOf(open)!} bot={bot} /></Row>)}</Rows>}
          <div className="n-dialog-end"><Button size="big" busy={connect.busy === open.id} onClick={() => void connect.connect(open)}>{open.expired ? "Sign in again" : "Use another account"}</Button><Button size="big" tone="dark" onClick={() => setOpen(null)}>Done</Button></div>
        </Dialog>
      )}
    </>
  );
}
