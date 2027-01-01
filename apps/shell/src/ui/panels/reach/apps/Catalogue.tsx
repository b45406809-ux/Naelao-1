"use client";

import { t as st } from "@/lib/i18n/screens/bots";
import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { getConnectorDirectory, startProviderConnect, type ConnectorInfo, type DirectoryApp, type SessionCredentials } from "@/lib/api";
import { consumeConnectorReturnMarker, startConnectorConnect, startDirectoryConnect, submitManualConnectorKey } from "@/lib/connectorActions";
import { Button, Dialog, Empty, Field, Input, Loading, More, Note, Row, Rows, SearchField, Segment, useFeedback } from "../../../kit";
import { errorText, Letter, Problem, useAct } from "../common";
import { AppAccounts } from "./Accounts";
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
  // Another account beside the one already connected, not in its place.
  const addAccount = async (app: AppItem) => {
    setBusy(app.id);
    try { window.location.href = (await startProviderConnect(spaceId, session, app.id, window.location.href, "composio", true)).connect_url; }
    catch (cause) { say(errorText(cause, t("t.connectStart", { name: app.name }))); setBusy(null); }
  };
  const connect = async (app: AppItem) => {
    setBusy(app.id);
    try {
      if (!app.curated) { await startDirectoryConnect(spaceId, session, app.id, window.location.href); return; }
      const { needsManualKey } = await startConnectorConnect(spaceId, session, app.curated, window.location.href);
      if (needsManualKey) { setKeyFor(app); setBusy(null); }
    } catch (cause) { say(errorText(cause, t("t.connectStart", { name: app.name }))); setBusy(null); }
  };
  const dialog = keyFor && <KeyDialog app={keyFor} onClose={() => setKeyFor(null)} save={async (key) => { await submitManualConnectorKey(spaceId, session, keyFor.id, key); say(t("t.isConnected", { name: keyFor.name })); setKeyFor(null); await reload(); }} />;
  return { busy, connect, addAccount, dialog };
}
export type Connect = ReturnType<typeof useConnect>;

function KeyDialog({ app, save, onClose }: { app: AppItem; save: (key: string) => Promise<void>; onClose: () => void }) {
  const [key, setKey] = React.useState("");
  const { busy, error, act } = useAct();
  return (
    <Dialog title={st("bots.connectX", { name: app.name })} onClose={onClose}>
      <form className="n-stack" onSubmit={(event) => { event.preventDefault(); if (key.trim()) void act("save", () => save(key.trim())); }}>
        <Field label={st("bots.oa.keyFrom")} hint={st("bots.findIn", { name: app.name })}><Input type="password" autoComplete="off" value={key} onChange={(event) => setKey(event.target.value)} /></Field>
        <p className="n-small n-grey">{st("bots.oa.locked")}</p>
        <Problem>{error}</Problem>
        <div className="n-dialog-end"><Button size="big" onClick={onClose}>{st("bots.notNow")}</Button><Button size="big" tone="dark" type="submit" busy={busy !== null} disabled={!key.trim()}>{st("bots.connect")}</Button></div>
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
    } catch { if (mine === turn.current) setState((now) => ({ apps: cursor ? now.apps : [], next: null, note: st("bots.cg.fail"), loading: false })); }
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
      {app.expired ? <Button tone="line" size="small" busy={busy} aria-label={st("bots.cg.againTo", { name: app.name })} onClick={onConnect}>{st("bots.cg.again")}</Button>
        : app.connected ? <strong className="n-small" style={{ color: "var(--t-green)" }}>{st("bots.on")}</strong>
          : <Button tone="line" size="small" busy={busy} aria-label={st("bots.connectX", { name: app.name })} onClick={onConnect}>{st("bots.connect")}</Button>}
    </div>
  );
}
export const tiles: React.CSSProperties = { gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 250px), 1fr))" };

export function Catalogue({ spaceId, session, connectors, access, bots, connect, reload }: { spaceId: string; session: SessionCredentials; connectors: ConnectorInfo[]; access: Access; bots: AccessBot[]; connect: Connect; reload: () => Promise<void> }) {
  const [query, setQuery] = React.useState("");
  const [sort, setSort] = React.useState<"popular" | "name">("popular");
  const [open, setOpen] = React.useState<AppItem | null>(null);
  const directory = useDirectory(spaceId, session, query, sort);
  const { connected, more } = appList(connectors, directory.apps, query, sort);
  const soon = connectors.filter((item) => item.status === "coming_soon");
  const grantOf = (app: AppItem) => access.apps.find((item) => item.key === app.id);
  const subOf = (app: AppItem) => {
    if (app.expired) return st("bots.cg.stopped");
    const grant = grantOf(app);
    const who = grant ? whoUses(grant, bots, access.grants) : st("bots.cg.connected");
    return app.personal ? st("bots.cg.own", { who }) : who;
  };
  const tile = (app: AppItem) => <Tile key={app.id} app={app} sub={app.connected || app.expired ? subOf(app) : app.about || st("bots.cg.connectIt")} busy={connect.busy === app.id} onConnect={() => void connect.connect(app)} onOpen={app.connected || app.expired ? () => setOpen(app) : undefined} />;
  return (
    <>
      <SearchField value={query} onChange={setQuery} placeholder={st("bots.cg.find")} />
      {connected.length > 0 && <div className="n-grid" style={tiles}>{connected.map(tile)}</div>}
      {connected.length > 0 && !query && <AccessTable access={access} bots={bots} />}
      <div className="n-line"><strong>{query ? st("bots.cg.found") : connected.length ? st("bots.cg.another") : st("bots.cg.firstApp")}</strong><span className="n-push" /><Segment label={st("bots.cg.order")} value={sort} onChange={setSort} options={[{ value: "popular", label: st("bots.cg.popular") }, { value: "name", label: st("bots.cg.az") }]} /></div>
      {directory.note && <Note>{directory.note}</Note>}
      {more.length > 0 && <div className="n-grid" style={tiles}>{more.map(tile)}</div>}
      {directory.loading ? <Loading rows={3} /> : more.length === 0 && query && connected.length === 0 ? <Empty title={st("bots.cg.noApp", { name: query.trim() })}>{st("bots.cg.another.w")}</Empty> : null}
      {directory.next && !directory.loading && <Button tone="line" onClick={directory.more}>{st("bots.cg.more")}</Button>}
      {soon.length > 0 && !query && <More title={st("bots.cg.soon")}><Rows>{soon.map((app) => <Row key={app.id} lead={<Letter name={app.name} logo={app.logo} size={30} />} title={app.name} sub={app.summary} />)}</Rows></More>}
      {open && (
        <Dialog title={open.name} onClose={() => setOpen(null)}>
          <p className="n-lead">{open.expired ? st("bots.cg.gone") : open.personal ? st("bots.cg.ownOnly") : st("bots.cg.biz")}</p>
          <AppAccounts spaceId={spaceId} session={session} app={open.id} onChange={reload} />
          {grantOf(open) && bots.length > 0 && <Rows>{bots.map((bot) => <Row key={bot.id} title={bot.name}><LevelSelect access={access} app={grantOf(open)!} bot={bot} /></Row>)}</Rows>}
          <div className="n-dialog-end"><Button size="big" busy={connect.busy === open.id} onClick={() => void (open.expired ? connect.connect(open) : connect.addAccount(open))}>{open.expired ? st("bots.cg.again") : st("bots.cg.otherAcct")}</Button><Button size="big" tone="dark" onClick={() => setOpen(null)}>{st("bots.ph.done")}</Button></div>
        </Dialog>
      )}
    </>
  );
}
