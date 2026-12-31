"use client";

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
      getConnectorDirectory(spaceId, session, { q, limit: 6 }).then((page) => { if (!stale) { setFound(page.apps.filter((app) => app.provider === "composio")); setError(null); } }).catch(() => { if (!stale) setError("Couldn't search apps. Try again in a minute."); });
    }, 250);
    return () => { stale = true; window.clearTimeout(timer); };
  }, [query, spaceId, session, setError]);
  if (error) return <Failed onRetry={() => void reload()}>{error}</Failed>;
  if (!data) return loading ? <Loading /> : null;
  const apps = small ? data.data.slice(0, 5) : data.data;
  return (
    <>
      {apps.length === 0 ? <Empty title="No apps in this project yet">{data.manage ? "Connect one and the bots here can use it when someone asks." : "The project's owner can connect some."}</Empty>
        : <Rows>{apps.map((item) => (
          <Row key={item.app} lead={<Letter name={words(item.app)} />} title={words(item.app)} sub="Only for this project">
            {data.manage && !small && <Button size="small" busy={busy === item.app} onClick={() => confirm({ title: `Disconnect ${words(item.app)}?`, text: "Everyone in this project loses it. You can connect it again later.", yes: "Disconnect", red: true, run: async () => { await removeProjectApp(spaceId, session, projectId, item.app); await reload(); say(t("t.isDisconnected", { name: words(item.app) })); } })}>Disconnect</Button>}
          </Row>
        ))}</Rows>}
      {data.manage && !small && (
        <>
          <SearchField value={query} onChange={setQuery} placeholder="Find an app to connect" />
          {found?.length === 0 && <p className="n-grey">No app called "{query.trim()}" can be connected to a project.</p>}
          {found && found.length > 0 && <Rows>{found.map((app) => (
            <Row key={app.id} lead={<Letter name={app.name} logo={app.logo} />} title={app.name} sub={app.description}>
              <Button tone="line" size="small" busy={busy === app.slug} onClick={() => void act(app.slug, async () => { window.location.assign((await connectProjectApp(spaceId, session, projectId, app.slug, window.location.href.split("?")[0]!)).connect_url); })}>Connect</Button>
            </Row>
          ))}</Rows>}
          <Problem>{problem}</Problem>
          <p className="n-small n-grey">Bots with full access in this project can use these when someone here asks.</p>
        </>
      )}
    </>
  );
}
