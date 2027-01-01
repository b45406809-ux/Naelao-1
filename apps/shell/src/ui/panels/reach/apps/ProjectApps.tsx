"use client";

import { t as st } from "@/lib/i18n/screens/bots";
import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { getConnectorDirectory, type DirectoryApp, type SessionCredentials } from "@/lib/api";
import { connectProjectApp, listProjectApps, removeProjectApp } from "@/lib/api/shared-projects";
import { Button, Empty, Failed, Loading, Row, Rows, SearchField, useFeedback, useLoad } from "../../../kit";
import { Letter, Problem, useAct, words } from "../common";

/** Accounts connected for one project only. */
export function ProjectApps({ spaceId, session, projectId, small }: { spaceId: string; session: SessionCredentials; projectId: string; small: boolean }) {
  const { confirm, say } = useFeedback();
  const { data, error, loading, reload } = useLoad(() => listProjectApps(spaceId, session, projectId), [spaceId, session, projectId]);
  const [query, setQuery] = React.useState("");
  const [found, setFound] = React.useState<DirectoryApp[] | null>(null);
  const { busy, error: problem, setError, act } = useAct();
  React.useEffect(() => {
    const q = query.trim();
    setFound(null);
    if (!q) return;
    let stale = false;
    const timer = window.setTimeout(() => {
      getConnectorDirectory(spaceId, session, { q, limit: 6 }).then((page) => { if (!stale) { setFound(page.apps.filter((app) => app.provider === "composio")); setError(null); } }).catch(() => { if (!stale) setError(st("bots.pa.searchFail")); });
    }, 250);
    return () => { stale = true; window.clearTimeout(timer); };
  }, [query, spaceId, session, setError]);
  if (error) return <Failed onRetry={() => void reload()}>{error}</Failed>;
  if (!data) return loading ? <Loading /> : null;
  const apps = small ? data.data.slice(0, 5) : data.data;
  return (
    <>
      {apps.length === 0 ? <Empty title={st("bots.pa.none")}>{data.manage ? st("bots.pa.none.can") : st("bots.pa.none.cant")}</Empty>
        : <Rows>{apps.map((item) => (
          <Row key={item.app} lead={<Letter name={words(item.app)} />} title={words(item.app)} sub={st("bots.pa.only")}>
            {data.manage && !small && <Button size="small" busy={busy === item.app} onClick={() => confirm({ title: st("bots.disconnectQ", { name: words(item.app) }), text: st("bots.pa.lose"), yes: st("bots.disconnect"), red: true, run: async () => { await removeProjectApp(spaceId, session, projectId, item.app); await reload(); say(t("t.isDisconnected", { name: words(item.app) })); } })}>{st("bots.disconnect")}</Button>}
          </Row>
        ))}</Rows>}
      {data.manage && !small && (
        <>
          <SearchField value={query} onChange={setQuery} placeholder={st("bots.pa.find")} />
          {found?.length === 0 && <p className="n-grey">{st("bots.pa.noMatch", { name: query.trim() })}</p>}
          {found && found.length > 0 && <Rows>{found.map((app) => (
            <Row key={app.id} lead={<Letter name={app.name} logo={app.logo} />} title={app.name} sub={app.description}>
              <Button tone="line" size="small" busy={busy === app.slug} onClick={() => void act(app.slug, async () => { window.location.assign((await connectProjectApp(spaceId, session, projectId, app.slug, window.location.href.split("?")[0]!)).connect_url); })}>{st("bots.connect")}</Button>
            </Row>
          ))}</Rows>}
          <Problem>{problem}</Problem>
          <p className="n-small n-grey">{st("bots.pa.full")}</p>
        </>
      )}
    </>
  );
}
