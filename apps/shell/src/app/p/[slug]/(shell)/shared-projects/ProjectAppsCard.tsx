"use client";

// P24.09c: accounts connected for this Project only. Its full-access bots can use them when someone here asks.

import * as React from "react";
import { getConnectorDirectory, type DirectoryApp, type SessionCredentials } from "@/lib/api";
import { connectProjectApp, listProjectApps, removeProjectApp, type ProjectApp } from "@/lib/api/shared-projects";

export function ProjectAppsCard({ spaceId, session, projectId }: { spaceId: string; session: SessionCredentials; projectId: string }) {
  const [apps, setApps] = React.useState<ProjectApp[] | null>(null);
  const [manage, setManage] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [found, setFound] = React.useState<DirectoryApp[]>([]);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const load = React.useCallback(() => listProjectApps(spaceId, session, projectId)
    .then((listed) => { setApps(listed.data); setManage(listed.manage); })
    .catch(() => setError("Could not load this Project's apps.")),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [spaceId, projectId, session.sessionToken]);
  React.useEffect(() => { void load(); }, [load]);

  React.useEffect(() => {
    const q = query.trim();
    if (!q) { setFound([]); return; }
    let cancelled = false;
    const timer = setTimeout(() => {
      void getConnectorDirectory(spaceId, session, { q, limit: 6 })
        .then((page) => { if (!cancelled) setFound(page.apps.filter((app) => app.provider === "composio")); })
        .catch(() => { if (!cancelled) setError("Could not search apps."); });
    }, 250);
    return () => { cancelled = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, spaceId, session.sessionToken]);

  const connect = (slug: string) => {
    setBusy(slug); setError(null);
    void connectProjectApp(spaceId, session, projectId, slug, window.location.href.split("?")[0]!)
      .then((started) => { window.location.assign(started.connect_url); })
      .catch((err: unknown) => { setError(err instanceof Error ? err.message : "Could not connect that app."); setBusy(null); });
  };
  const remove = (app: string) => {
    setBusy(app); setError(null);
    void removeProjectApp(spaceId, session, projectId, app).then(load)
      .catch(() => setError("Could not disconnect that app."))
      .finally(() => setBusy(null));
  };

  return (
    <div className="lp-cv-members">
      {apps?.length === 0 && <p className="lp-cv-note">No apps connected to this Project.</p>}
      {apps?.map((item) => <p key={item.app} className="lp-cv-note">
        <strong>{item.app}</strong>{" "}
        {manage && <button type="button" className="btn btn-ghost" disabled={busy !== null} onClick={() => remove(item.app)}>Disconnect</button>}
      </p>)}
      {manage && <>
        <input aria-label="Find an app for this Project" placeholder="Find an app to connect" value={query} onChange={(event) => setQuery(event.target.value)} />
        {found.map((app) => <p key={app.id} className="lp-cv-note">
          {app.name}{" "}
          <button type="button" className="btn btn-ghost" disabled={busy !== null} onClick={() => connect(app.slug)}>{busy === app.slug ? "Opening…" : "Connect"}</button>
        </p>)}
        <p className="lp-cv-note">Full-access bots here can use these when a member asks.</p>
      </>}
      {error && <p className="lp-cv-note" role="alert">{error}</p>}
    </div>
  );
}
