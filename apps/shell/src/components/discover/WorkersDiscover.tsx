"use client";

// The agent library for whichever space is currently active.
//
// Two things were wrong here before: it listed `product.space_id` — the product ROOT — so someone
// inside a business saw a different space's agents (or none), and it declared configuring an agent
// "a builder capability", which stopped being true once the per-agent policy routes gained a
// business-membership floor. Each card now opens that agent's own settings page.
//
// Naelao Agent Templates: instead of every project agent being the same generic identity with
// different config bolted on by hand, a real, distinct configuration (tool list, autonomy,
// vertical instructions) can be instantiated here directly — created space-wide (not bound to any
// one project yet), so it immediately shows up as a choice in every project's "Default agent"
// picker and can be added to a project's own switcher from that project's own page.

import * as React from "react";
import { DiscoverNav } from "@/components/discover/DiscoverNav";
import Link from "next/link";
import { botColor } from "@/lib/bot-color";
import "@/app/live-pages.css";
import "@/app/live-bots.css";
import { LiveBotAvatar } from "@/components/live/LivePage";
import { LiveIcon } from "@/components/live/icons";
import { useProduct } from "@/lib/product-context";
import { useProductAuth } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import { listAgentDefinitions, type AgentDefinitionSummary } from "@/lib/api";

/** Discover → Workers (formerly the /agents page). */
export function WorkersDiscover() {
  const product = useProduct();
  const { session } = useProductAuth();
  const { activeSpaceId } = useActiveSpace();
  const [agents, setAgents] = React.useState<AgentDefinitionSummary[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [failed, setFailed] = React.useState(false);

  const creds = session ? { sessionToken: session.session_token, endUserId: session.end_user_id } : null;

  const refresh = React.useCallback(() => {
    if (!creds) return;
    setLoading(true);
    setFailed(false);
    listAgentDefinitions(activeSpaceId, creds)
      .then((a) => setAgents(a))
      // A load failure must never render as "you have no agents" — that reads as a fact about the
      // business rather than a fact about this request.
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSpaceId, session]);

  React.useEffect(() => { refresh(); }, [refresh]);

  const newWorkerHref = `/p/${product.slug}/agents/new`;

  return (
    <div className="page-view lp-page lp-bx lp-workers">
      <div className="lp-bx-inner">
        <header className="lp-bx-head">
          <h1>Workers</h1>
          <span className="lp-bx-tagline">
            The specialist workers in this space, alongside your assistant. Open one to set what it may do on its own.
          </span>
          <div className="lp-bx-actions">
            <Link className="lp-bx-btn" href={`${newWorkerHref}?mode=domain`}>Create domain worker</Link>
            <Link className="lp-bx-btn lp-bx-btn-dark" href={newWorkerHref}>
              <LiveIcon name="plus" size={16} />
              Create custom worker
            </Link>
          </div>
        </header>
        <DiscoverNav />

        {loading ? (
          <div className="lp-bx-card lp-bx-empty"><output>Loading…</output></div>
        ) : failed ? (
          <div className="lp-bx-card lp-bx-alert" role="alert">
            <span>Couldn&apos;t load the agent list just now.</span>
            <button type="button" className="lp-bx-btn lp-bx-btn-sm" onClick={() => window.location.reload()}>Try again</button>
          </div>
        ) : (
          <div className="lp-bx-grid">
            {agents.map((a) => {
              const color = botColor(a.id);
              return (
                <Link
                  key={a.id}
                  href={`/p/${product.slug}/agents/${encodeURIComponent(a.id)}`}
                  className="lp-bx-card lp-bx-bot lp-wk-card"
                  style={{ ["--lp-bot" as string]: color.hex, ["--lp-bot-rgb" as string]: color.rgb }}
                >
                  <div className="lp-bx-bot-head">
                    <LiveBotAvatar id={a.id} name={a.name ?? a.id} size={44} />
                    <span className="lp-bx-bot-name">
                      <strong>{a.name ?? a.id}</strong>
                      <span>Worker</span>
                    </span>
                  </div>
                  <p className="lp-wk-desc">{a.description || "No description yet."}</p>
                  <span className="lp-bx-link lp-wk-open">Configure →</span>
                </Link>
              );
            })}
            <Link className="lp-bx-hire" href={newWorkerHref}>
              <span className="lp-bx-hire-icon" aria-hidden="true"><LiveIcon name="plus" size={20} /></span>
              <strong>Create a worker</strong>
              <span>{agents.length === 0 ? "No workers here yet. Your Space Assistant can delegate work; create a reusable worker here when you need one." : "Give it instructions, tools and how much it may do on its own."}</span>
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
