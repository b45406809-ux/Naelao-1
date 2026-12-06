"use client";

// Sidebar → Connected apps, rebuilt from the V1 Connected apps board (V1Connectors).
//
// Connected apps lead as cards, followed by recommended apps you can connect in one tap. The full
// directory (several thousand apps across Composio and Pipedream, ordered by real usage) opens
// from "Browse apps". "Who can touch what" is derived from each connection's real scope: a
// business (space) connection is shared by every bot, a personal one only acts for you. There is
// no per-bot permission API yet, so the matrix never invents finer grants than that.
// Mailbox, website, managed services, aliases and custom OAuth stay reachable under "More".

import * as React from "react";
import { useToast, Toast } from "@naelao/ui";
import { useProductAuth } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import {
  getConnectorStatus,
  getConnectorDirectory,
  getTenantCustomOAuthRedirectUri,
  startTenantCustomOAuth,
  connectorProvider,
  listProjects,
  type ConnectorInfo,
  type DirectoryApp,
  type Project,
} from "@/lib/api";
import {
  startConnectorConnect,
  startDirectoryConnect,
  submitManualConnectorKey,
  consumeConnectorReturnMarker,
} from "@/lib/connectorActions";
import type { AppCardModel } from "@/components/AppCard";
import { AssistantMailboxPanel } from "@/components/AssistantMailboxPanel";
import { ManagedServicesPanel } from "@/components/ManagedServicesPanel";
import { UnifiedInboxSearchPanel } from "@/components/UnifiedInboxSearchPanel";
import { WebsiteConnections } from "@/components/WebsiteConnections";
import { ConnectorAliases } from "@/components/ConnectorAliases";
import { LiveBotAvatar, LiveChips, LivePage } from "@/components/live/LivePage";
import "@/app/live-content.css";
import "@/app/live-apps.css";

type Tab = "popular" | "connected" | "az";
type ProviderOverride = "auto" | "composio" | "pipedream";

const TABS: Array<{ key: Tab; label: string }> = [
  { key: "popular", label: "Most used" },
  { key: "connected", label: "Connected" },
  { key: "az", label: "A–Z" },
];

const PAGE_SIZE = 60;

export default function ConnectorsPage() {
  const { activeSpaceId } = useActiveSpace();
  const { session } = useProductAuth();
  const { toast, show } = useToast();
  const creds = React.useMemo(() => session ? { sessionToken: session.session_token, endUserId: session.end_user_id } : null, [session?.session_token, session?.end_user_id]);

  const [connectors, setConnectors] = React.useState<ConnectorInfo[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [query, setQuery] = React.useState("");
  const [tab, setTab] = React.useState<Tab>("popular");
  const [providerOverride, setProviderOverride] = React.useState<ProviderOverride>("auto");
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [manualKeyFor, setManualKeyFor] = React.useState<ConnectorInfo | null>(null);
  const [manualKeyValue, setManualKeyValue] = React.useState("");
  const [customOAuth, setCustomOAuth] = React.useState({ connector_id: "", display_name: "", client_id: "", client_secret: "", authorization_url: "", token_url: "", scopes: "", mcp_url: "" });
  const [customOAuthRedirectUri, setCustomOAuthRedirectUri] = React.useState("");

  const [directory, setDirectory] = React.useState<DirectoryApp[] | null>(null);
  const [directoryNote, setDirectoryNote] = React.useState<string | null>(null);
  const [directoryLoading, setDirectoryLoading] = React.useState(false);
  const [directoryCursor, setDirectoryCursor] = React.useState<string | null>(null);
  const [browsing, setBrowsing] = React.useState(false);
  const [bots, setBots] = React.useState<Project[]>([]);

  // The "Who can do what" columns are the space's real bots. A failure here only hides the matrix.
  React.useEffect(() => {
    if (!creds) return;
    let cancelled = false;
    listProjects(activeSpaceId, creds)
      .then((all) => { if (!cancelled) setBots(all.filter((p) => p.status !== "archived")); })
      .catch(() => { if (!cancelled) setBots([]); });
    return () => { cancelled = true; };
  }, [activeSpaceId, creds]);

  const refresh = React.useCallback(async () => {
    if (!creds) return;
    setLoading(true);
    try {
      setConnectors(await getConnectorStatus(activeSpaceId, creds));
    } catch {
      show("Couldn't load your connected apps");
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSpaceId, session]);

  React.useEffect(() => {
    void refresh();
  }, [refresh]);

  React.useEffect(() => {
    if (!creds || !/^[a-z][a-z0-9_]{1,31}$/.test(customOAuth.connector_id)) { setCustomOAuthRedirectUri(""); return; }
    const timer = setTimeout(() => {
      void getTenantCustomOAuthRedirectUri(activeSpaceId, creds, customOAuth.connector_id)
        .then((response) => setCustomOAuthRedirectUri(response.redirect_uri))
        .catch(() => setCustomOAuthRedirectUri(""));
    }, 250);
    return () => clearTimeout(timer);
  }, [activeSpaceId, creds, customOAuth.connector_id]);

  // Land back here after any redirect-based connect flow (hosted Composio/Pipedream, or a bespoke
  // OAuth app) — every flow marks `${id}_connected=1` / `${id}_oauth_error=` on return.
  React.useEffect(() => {
    if (connectors.length === 0) return;
    let touched = false;
    for (const c of connectors) {
      const marker = consumeConnectorReturnMarker(c.id);
      if (!marker) continue;
      touched = true;
      show(marker.error ? `${c.name} connection failed: ${marker.error}` : `${c.name} connected.`);
    }
    if (touched) void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectors.length]);

  /** `append` continues from the last cursor; otherwise this starts a fresh page or search. */
  const loadDirectory = React.useCallback(
    async (append = false) => {
      if (!creds) return;
      setDirectoryLoading(true);
      try {
        const page = await getConnectorDirectory(activeSpaceId, creds, {
          q: query.trim() || undefined,
          limit: PAGE_SIZE,
          sort: tab === "az" ? "name" : "popular",
          ...(append && directoryCursor ? { cursor: directoryCursor } : {}),
        });
        // Anything we already ship a purpose-built connector for is represented by that connector's
        // own card, which carries real declared operations — listing it twice would offer a generic
        // brokered connection alongside the better one.
        const fresh = page.apps.filter((a) => !a.curated_as);
        setDirectory((prev) => {
          if (!append || !prev) return fresh;
          // Both providers can offer the same app, and a later page can repeat one the merge
          // already emitted — dedupe on arrival rather than rendering it twice.
          const seen = new Set(prev.map((a) => a.slug));
          return [...prev, ...fresh.filter((a) => !seen.has(a.slug))];
        });
        setDirectoryCursor(page.next_cursor ?? null);
        const off = page.providers.filter((p) => !p.available);
        setDirectoryNote(
          off.length === page.providers.length
            ? "The app directory isn't switched on for this platform yet."
            : off.length > 0
              ? `${off.map((p) => p.provider).join(" and ")} is unavailable right now, so this list is incomplete.`
              : null
        );
      } catch (err) {
        if (!append) setDirectory([]);
        setDirectoryNote(err instanceof Error ? err.message : "Couldn't load the app directory.");
      } finally {
        setDirectoryLoading(false);
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [activeSpaceId, session, query, tab, directoryCursor]
  );

  // Deliberately NOT a dependency on `loadDirectory` itself: that callback closes over
  // `directoryCursor`, so depending on it would re-fire this every time a page was appended and
  // restart from the beginning. The ref keeps the latest implementation without the identity churn.
  const loadDirectoryRef = React.useRef(loadDirectory);
  loadDirectoryRef.current = loadDirectory;

  // The grid is directory-backed from the first render — there is no "browse" step to opt into.
  // A search re-runs it server-side (thousands of apps; a client-side filter over one page would
  // report "no results" for anything not on it), debounced so typing doesn't fire per keystroke.
  React.useEffect(() => {
    if (tab === "connected") return;
    const q = query.trim();
    const timer = setTimeout(
      () => {
        setDirectoryCursor(null);
        void loadDirectoryRef.current(false);
      },
      q ? 300 : 0
    );
    return () => clearTimeout(timer);
  }, [query, tab, activeSpaceId]);

  async function handleConnect(model: AppCardModel) {
    if (!creds) return;
    const curated = connectors.find((c) => c.id === model.id);
    setBusyId(model.id);
    try {
      if (curated) {
        const { needsManualKey } = await startConnectorConnect(activeSpaceId, creds, curated, window.location.href, providerOverride === "auto" ? undefined : providerOverride);
        if (needsManualKey) {
          setManualKeyFor(curated);
          setManualKeyValue("");
          setBusyId(null);
        }
      } else {
        await startDirectoryConnect(activeSpaceId, creds, model.id, window.location.href, providerOverride === "auto" ? undefined : providerOverride);
      }
      // Hosted/OAuth flows: the browser is already navigating away, leave the button busy.
    } catch (err) {
      show(err instanceof Error ? err.message : `Failed to start connecting ${model.name}`);
      setBusyId(null);
    }
  }

  async function handleManualSubmit() {
    if (!creds || !manualKeyFor || !manualKeyValue.trim()) return;
    const id = manualKeyFor.id;
    setBusyId(id);
    try {
      await submitManualConnectorKey(activeSpaceId, creds, id, manualKeyValue.trim());
      setManualKeyFor(null);
      setManualKeyValue("");
      await refresh();
    } catch (err) {
      show(err instanceof Error ? err.message : "Failed to connect");
    } finally {
      setBusyId(null);
    }
  }

  async function handleCustomOAuthSubmit() {
    if (!creds) return;
    setBusyId("custom-oauth");
    try {
      const { authorize_url } = await startTenantCustomOAuth(activeSpaceId, creds, {
        ...customOAuth,
        scopes: customOAuth.scopes.split(/[ ,]+/).map((scope) => scope.trim()).filter(Boolean),
      }, window.location.href);
      setCustomOAuth({ connector_id: "", display_name: "", client_id: "", client_secret: "", authorization_url: "", token_url: "", scopes: "", mcp_url: "" });
      window.location.href = authorize_url;
    } catch (err) {
      show(err instanceof Error ? err.message : "Could not start the custom OAuth connection");
      setBusyId(null);
    }
  }

  const available = connectors.filter((c) => c.status === "available");
  const comingSoon = connectors.filter((c) => c.status === "coming_soon");

  const curatedCards: AppCardModel[] = React.useMemo(
    () =>
      available.map((c) => ({
        id: c.id,
        name: c.name,
        description: c.summary,
        logo: c.logo,
        provider: connectorProvider(c),
        connected: Boolean(c.connected),
        recommended: true,
        personal: c.scope_model === "user",
      })),
    [available]
  );

  const directoryCards: AppCardModel[] = React.useMemo(
    () =>
      (directory ?? []).map((a) => ({
        id: a.id,
        name: a.name,
        description: a.description || a.categories.slice(0, 3).join(" · ") || "Connect it and your assistant can use it.",
        logo: a.logo,
        provider: a.provider,
        connected: Boolean(a.connected),
        recommended: false,
      })),
    [directory]
  );

  // A local filter over the curated cards only — the directory half is already filtered
  // server-side by the same query, so filtering it again here would do nothing but risk
  // disagreeing with what the server matched on.
  const q = query.trim().toLowerCase();
  const matchingCurated = q
    ? curatedCards.filter((c) => c.name.toLowerCase().includes(q) || c.description.toLowerCase().includes(q))
    : curatedCards;

  const cards: AppCardModel[] =
    tab === "connected"
      ? [...curatedCards.filter((c) => c.connected), ...directoryCards.filter((c) => c.connected)]
      : // Recommended and already-connected apps lead; the ranked directory follows. Both halves
        // are then rendered as one continuous grid, so the boundary isn't a visible wall.
        [...matchingCurated.filter((c) => c.connected), ...matchingCurated.filter((c) => !c.connected), ...directoryCards];

  const connectedCount = curatedCards.filter((c) => c.connected).length + directoryCards.filter((c) => c.connected).length;

  const connectedCards = [...curatedCards.filter((c) => c.connected), ...directoryCards.filter((c) => c.connected)];

  function browseAll() {
    setBrowsing(true);
    if (tab === "connected") setTab("popular");
    window.setTimeout(() => {
      const input = document.getElementById("lp-apps-search");
      input?.scrollIntoView({ behavior: "smooth", block: "center" });
      (input as HTMLInputElement | null)?.focus({ preventScroll: true });
    }, 0);
  }

  const suggested = curatedCards.filter((c) => !c.connected).slice(0, Math.max(0, 8 - connectedCards.length));
  // Columns are the space's bots (the space bot itself is the "Assistant" column).
  const assistantBot = bots.find((b) => b.role === "space") ?? null;
  const matrixColumns = bots.filter((b) => b.role !== "space").slice(0, 5);
  const matrixTemplate = `minmax(150px, 1.3fr) repeat(${matrixColumns.length + 1}, minmax(88px, 1fr))`;
  const topCards = [...connectedCards, ...suggested];
  const needle = query.trim().toLowerCase();
  const shownTop = needle && !browsing ? topCards.filter((c) => c.name.toLowerCase().includes(needle) || c.description.toLowerCase().includes(needle)) : topCards;

  function openCustomApp() {
    const details = document.getElementById("lca-more") as HTMLDetailsElement | null;
    if (details) details.open = true;
    window.setTimeout(() => {
      const form = document.getElementById("lca-custom-oauth");
      form?.scrollIntoView({ behavior: "smooth", block: "start" });
      (form?.querySelector("input") as HTMLInputElement | null)?.focus({ preventScroll: true });
    }, 0);
  }

  if (loading) return <LivePage className="lc-page lca-page"><p className="lc-empty" role="status">Loading…</p></LivePage>;

  return (
    <LivePage className="lc-page lca-page">
      <header className="lca-head">
        <div className="lca-head-text">
          <span className="lca-eyebrow">
            {connectedCount} app{connectedCount === 1 ? "" : "s"} connected · {suggested.length} suggested
          </span>
          <h1>Connected apps</h1>
        </div>
        <div className="lca-head-end">
          <form
            className="lca-ask"
            role="search"
            onSubmit={(event) => { event.preventDefault(); if (query.trim()) browseAll(); }}
          >
            <span className="lca-ask-icon" aria-hidden="true">✦</span>
            <input
              type="search"
              aria-label="Find an app"
              placeholder="Find an app, e.g. “Xero”"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <button type="submit" className="lca-ask-send" aria-label="Search all apps">↑</button>
          </form>
          <button type="button" className="lca-btn lca-btn-dark" onClick={browseAll}>
            <span aria-hidden="true">+</span> Browse apps
          </button>
        </div>
      </header>

      {shownTop.length === 0 ? (
        <p className="lc-empty">{needle ? `None of your apps match "${query.trim()}". Press ↑ to search every app.` : "Nothing connected yet. Browse apps to get started."}</p>
      ) : (
        <section className="lca-grid" aria-label="Your apps">
          {shownTop.map((c) => (
            <AppTile key={c.id} app={c} busy={busyId === c.id} onConnect={() => void handleConnect(c)} />
          ))}
        </section>
      )}

      {manualKeyFor && (
        <section className="lc-card" aria-label={`Connect ${manualKeyFor.name}`}>
          <div className="lc-card-head">
            <strong>Connect {manualKeyFor.name}</strong>
            <span className="lc-end lc-muted">This one needs a key from your own {manualKeyFor.name} account.</span>
          </div>
          <div className="lc-key-form">
            <input
              type="password"
              aria-label={`${manualKeyFor.name} API key`}
              placeholder={`${manualKeyFor.name} API key`}
              value={manualKeyValue}
              onChange={(e) => setManualKeyValue(e.target.value)}
            />
            <button type="button" className="lc-pill-btn lc-dark" onClick={() => void handleManualSubmit()} disabled={busyId === manualKeyFor.id || !manualKeyValue.trim()}>
              {busyId === manualKeyFor.id ? "Connecting…" : "Connect"}
            </button>
            <button type="button" className="lc-pill-btn" onClick={() => { setManualKeyFor(null); setManualKeyValue(""); }}>
              Cancel
            </button>
          </div>
        </section>
      )}

      <div className="lca-split">
        <section className="lca-card lca-who" aria-label="Who can touch what">
          <div className="lca-card-head">
            <strong>Who can touch what</strong>
            <span className="lca-note">Business accounts reach every bot; personal ones act only for you. Per-bot limits aren’t available yet.</span>
          </div>
          {connectedCards.length === 0 ? (
            <p className="lc-empty">Connect an app and it shows up here with the bots that can use it.</p>
          ) : (
            <div className="lca-matrix-scroll">
              <div className="lca-matrix" role="table" aria-label="App access by bot">
                <div className="lca-mrow lca-mhead" role="row" style={{ gridTemplateColumns: matrixTemplate }}>
                  <span role="columnheader" className="lca-sr">App</span>
                  {matrixColumns.map((b) => (
                    <span key={b.id} role="columnheader" className="lca-mbot" title={b.name}>
                      <LiveBotAvatar id={b.id} name={b.name} size={18} />
                      <span>{b.name}</span>
                    </span>
                  ))}
                  <span role="columnheader" className="lca-mbot" title={assistantBot?.name ?? "Assistant"}>
                    <span className="lca-assistant-dot" aria-hidden="true" />
                    <span>Assistant</span>
                  </span>
                </div>
                {connectedCards.map((c) => (
                  <div key={c.id} className="lca-mrow" role="row" style={{ gridTemplateColumns: matrixTemplate }}>
                    <span role="cell" className="lca-mapp">{c.name}</span>
                    {[...matrixColumns.map((b) => b.id), "assistant"].map((id) => (
                      <span key={id} role="cell" className={`lca-cell ${c.personal ? "lca-cell-own" : "lca-cell-use"}`}>
                        {c.personal ? "Only for you" : "Can use"}
                      </span>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          )}
          {bots.filter((b) => b.role !== "space").length > matrixColumns.length && (
            <p className="lca-foot">Showing {matrixColumns.length} of {bots.filter((b) => b.role !== "space").length} bots. Business connections apply to all of them.</p>
          )}
        </section>

        <aside className="lca-card lca-own" aria-label="Add your own">
          <div className="lca-card-head"><strong>Add your own</strong></div>
          <button type="button" className="lca-own-row" onClick={openCustomApp}>
            <span><strong>MCP server</strong><span>Add its address with your own OAuth app</span></span>
            <span className="lca-chev" aria-hidden="true">›</span>
          </button>
          <button type="button" className="lca-own-row" onClick={openCustomApp}>
            <span><strong>Custom OAuth app</strong><span>Bring your own client ID and secret</span></span>
            <span className="lca-chev" aria-hidden="true">›</span>
          </button>
          <button type="button" className="lca-own-row" onClick={browseAll}>
            <span><strong>From the catalogue</strong><span>Thousands of apps through Composio and Pipedream</span></span>
            <span className="lca-chev" aria-hidden="true">›</span>
          </button>
          <p className="lca-lock"><span aria-hidden="true">🔒</span> Keys stay in your Space’s encrypted vault. Bots never see the raw secret.</p>
        </aside>
      </div>

      {browsing && (
        <section className="lc-card" aria-label="All apps">
          <div className="lc-card-head">
            <strong>All apps</strong>
            <span className="lc-end lc-muted">Ordered by what people use most</span>
          </div>
          <div className="lc-toolbar">
            <label className="lc-search">
              <span className="lc-sr">Search apps</span>
              <input
                id="lp-apps-search"
                type="text"
                aria-label="Search apps"
                placeholder="Search thousands of apps — Gmail, Airtable, Shopify, Jira…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
          </div>
          <div className="lc-toolbar">
            <LiveChips
              label="Sort apps"
              value={tab}
              onChange={setTab}
              options={TABS.map((t) => ({ key: t.key, label: `${t.label}${t.key === "connected" && connectedCount > 0 ? ` · ${connectedCount}` : ""}` }))}
            />
            <select className="lc-select" aria-label="Connector provider" value={providerOverride} onChange={(event) => setProviderOverride(event.target.value as ProviderOverride)}>
              <option value="auto">Connect through: recommended</option>
              <option value="composio">Composio</option>
              <option value="pipedream">Pipedream</option>
            </select>
            {directoryLoading && <span className="lc-muted" role="status">Loading…</span>}
          </div>

          {directoryNote && tab !== "connected" && <p className="lc-card-note">{directoryNote}</p>}

          {cards.length === 0 ? (
            <p className="lc-empty">
              {tab === "connected"
                ? "Nothing connected yet. Pick an app from Most used to get started."
                : directoryLoading
                  ? "Searching…"
                  : `No apps match "${query.trim()}".`}
            </p>
          ) : (
            <div className="lc-apps-grid">
              {cards.map((c) => (
                <AppTile key={c.id} app={c} busy={busyId === c.id} onConnect={() => void handleConnect(c)} />
              ))}
            </div>
          )}

          {tab !== "connected" && directoryCursor && (
            <div className="lc-toolbar" style={{ justifyContent: "center" }}>
              <button type="button" className="lc-pill-btn" onClick={() => void loadDirectory(true)} disabled={directoryLoading}>
                {directoryLoading ? "Loading…" : "Show more apps"}
              </button>
            </div>
          )}

          {tab !== "connected" && comingSoon.length > 0 && (
            <>
              <div className="lc-label">Not ready yet</div>
              <div className="lc-apps-grid">
                {comingSoon.map((c) => (
                  <div key={c.id} className="lc-app" style={{ opacity: 0.55 }}>
                    <span className="lc-app-icon" aria-hidden="true">{c.name.slice(0, 1)}</span>
                    <span className="lc-app-text">
                      <strong>{c.name}</strong>
                      <span>{c.summary}</span>
                    </span>
                    <span className="lc-chip">Coming soon</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>
      )}

      <details className="lp-more" id="lca-more">
        <summary>More <span>Mail, website, services and custom apps</span></summary>
        <div className="lc-more-body">
          {creds && <ManagedServicesPanel spaceId={activeSpaceId} session={creds} />}
          {creds && <AssistantMailboxPanel spaceId={activeSpaceId} session={creds} />}
          {creds && <UnifiedInboxSearchPanel spaceId={activeSpaceId} session={creds} />}
          {creds && <WebsiteConnections spaceId={activeSpaceId} session={creds} />}
          {creds && <ConnectorAliases spaceId={activeSpaceId} session={creds} connectors={connectors} onError={show} />}

          <section className="lc-card" id="lca-custom-oauth" aria-label="Connect a custom OAuth app">
            <div className="lc-card-head"><strong>Connect a custom OAuth app</strong></div>
            <p className="lc-card-note">Use an OAuth app owned by your organization. Add this callback URL to that app, and approve the OAuth and MCP hosts in this space&apos;s egress settings. The client secret and resulting tokens are stored in the encrypted space vault.</p>
            {customOAuthRedirectUri && <p className="lc-card-note">OAuth redirect URI: <code>{customOAuthRedirectUri}</code></p>}
            <div className="lc-oauth-grid">
              <input aria-label="Connector id" placeholder="Connector id (e.g. port_edi)" value={customOAuth.connector_id} onChange={(e) => setCustomOAuth({ ...customOAuth, connector_id: e.target.value })} />
              <input aria-label="Display name" placeholder="Display name" value={customOAuth.display_name} onChange={(e) => setCustomOAuth({ ...customOAuth, display_name: e.target.value })} />
              <input aria-label="OAuth client ID" placeholder="OAuth client ID" value={customOAuth.client_id} onChange={(e) => setCustomOAuth({ ...customOAuth, client_id: e.target.value })} />
              <input aria-label="OAuth client secret" type="password" placeholder="OAuth client secret" value={customOAuth.client_secret} onChange={(e) => setCustomOAuth({ ...customOAuth, client_secret: e.target.value })} />
              <input aria-label="Authorization URL" placeholder="Authorization URL (HTTPS)" value={customOAuth.authorization_url} onChange={(e) => setCustomOAuth({ ...customOAuth, authorization_url: e.target.value })} />
              <input aria-label="Token URL" placeholder="Token URL (HTTPS)" value={customOAuth.token_url} onChange={(e) => setCustomOAuth({ ...customOAuth, token_url: e.target.value })} />
              <input aria-label="MCP endpoint" placeholder="MCP endpoint (HTTPS)" value={customOAuth.mcp_url} onChange={(e) => setCustomOAuth({ ...customOAuth, mcp_url: e.target.value })} />
              <input aria-label="Scopes" placeholder="Scopes separated by spaces or commas" value={customOAuth.scopes} onChange={(e) => setCustomOAuth({ ...customOAuth, scopes: e.target.value })} />
            </div>
            <div className="lc-toolbar">
              <button type="button" className="lc-pill-btn lc-dark lc-sm" onClick={() => void handleCustomOAuthSubmit()} disabled={busyId === "custom-oauth" || !Object.entries(customOAuth).filter(([key]) => key !== "scopes").every(([, value]) => value.trim())}>
                {busyId === "custom-oauth" ? "Starting…" : "Seal credentials & authorize"}
              </button>
              <span className="lc-muted">Owner/admin access and explicit space egress grants are required.</span>
            </div>
          </section>
        </div>
      </details>

      <Toast toast={toast} />
    </LivePage>
  );
}

function AppTile({ app, busy, onConnect }: { app: AppCardModel; busy: boolean; onConnect: () => void }) {
  return (
    <div className="lca-app">
      <div className="lca-app-top">
        <span className="lca-app-icon" aria-hidden="true">
          {app.logo ? <img src={app.logo} alt="" loading="lazy" /> : app.name.slice(0, 1).toUpperCase()}
        </span>
        <span className="lca-app-text">
          <strong>{app.name}</strong>
          <span>{app.connected ? (app.personal ? "Your own account" : "Business account · every bot") : app.description || "Not connected"}</span>
        </span>
      </div>
      <div className="lca-app-foot">
        {app.connected ? (
          <span className="lca-pill lca-pill-good">Connected</span>
        ) : (
          <>
            <span className="lca-pill lca-pill-off">Not connected</span>
            <button type="button" className="lca-btn lca-btn-sm" onClick={onConnect} disabled={busy} aria-label={`Connect ${app.name}`}>
              {busy ? "Connecting…" : "Connect"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
