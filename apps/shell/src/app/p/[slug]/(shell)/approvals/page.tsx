"use client";


// Approvals — the things your agents are waiting on you for.
//
// A gated action opens a request and does NOT run: the agent parks it, carries on with the rest
// of the task, and picks that action back up the moment it's answered. Until this page existed
// there was no way to answer one from the product, so every parked action simply sat there until
// it expired — the whole feature was real end to end except the one step that needs a person.

import * as React from "react";
import { useToast, Toast } from "@naelao/ui";
import "@/app/live-pages-core-lists.css";
import { LiveBotAvatar, LiveCard, LivePage, LivePageHeader, LivePill, liveTime } from "@/components/live/LivePage";
import { useProductAuth } from "@/lib/auth-provider";
import { useProduct } from "@/lib/product-context";
import { useActiveSpace } from "@/lib/active-space-context";
import { InlineQuestionCard } from "@/components/InlineQuestionCard";
import { ApprovalDecisionControls } from "@/components/ApprovalDecisionControls";
import { toRunPendingQuestion } from "@/lib/approval-question";
import { useIsMobile } from "@/components/live/MobileChrome";
import {
  listAllApprovals,
  listMySpaces,
  approveAction,
  rejectAction,
  alwaysApproveAction,
  type PendingApprovalWithSpace,
} from "@/lib/api";

/** Arguments are shown, not hidden behind a name: approving "commerce.payout" without seeing the
 *  amount and destination is not an informed decision. */
function readableParams(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const entries = Object.entries(parsed);
    if (entries.length === 0) return "";
    return entries.map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`).join("\n");
  } catch {
    return raw;
  }
}

function timeLeft(expiresAt: number): string {
  const ms = expiresAt - Date.now();
  if (ms <= 0) return "expired";
  const hours = Math.floor(ms / 3_600_000);
  if (hours >= 1) return `${hours}h left`;
  const mins = Math.max(1, Math.floor(ms / 60_000));
  return `${mins}m left`;
}

export default function ApprovalsPage() {
  const { session } = useProductAuth();
  const product = useProduct();
  // Kept for "jump to this space" on an item card — no longer used to SCOPE the list itself.
  // See listAllApprovals's own header: an approval is per-space, and only checking whichever
  // one happens to be active is the exact bug this page exists to not have.
  const { setActiveSpace } = useActiveSpace();
  const { toast, show } = useToast();
  const [items, setItems] = React.useState<PendingApprovalWithSpace[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [failed, setFailed] = React.useState(false);
  const [busyId, setBusyId] = React.useState<string | null>(null);

  const creds = session ? { sessionToken: session.session_token, endUserId: session.end_user_id } : null;

  const refresh = React.useCallback(async () => {
    if (!creds) return;
    setLoading(true);
    try {
      const spaces = await listMySpaces(product.space_id, creds);
      setItems(await listAllApprovals(product.space_id, product.product_name, spaces, creds));
      setFailed(false);
    } catch {
      // Distinct from "nothing pending" — telling someone there's nothing to approve when the
      // list simply failed to load is how a payout quietly never happens.
      setFailed(true);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [product.space_id, product.product_name, session]);

  React.useEffect(() => {
    void refresh();
  }, [refresh]);

  async function decide(approval: PendingApprovalWithSpace, approve: boolean) {
    if (!creds) return;
    setBusyId(approval.id);
    try {
      // The approval's OWN space, not whatever happens to be active in the switcher right now
      // — see listAllApprovals's header for why that distinction is the whole point of this page.
      if (approve) await approveAction(approval.space_id, approval.id, creds);
      else await rejectAction(approval.space_id, approval.id, "Declined by the owner", creds);
      show(approve ? "Approved — the agent is picking it back up now." : "Declined.");
      await refresh();
    } catch (err) {
      show(err instanceof Error ? err.message : "Couldn't record that");
    } finally {
      setBusyId(null);
    }
  }

  async function alwaysApprove(approval: PendingApprovalWithSpace) {
    if (!creds) return;
    setBusyId(approval.id);
    try {
      await approveAction(approval.space_id, approval.id, creds);
    } catch (err) {
      show(err instanceof Error ? err.message : "Couldn't record that");
      setBusyId(null);
      return;
    }
    try {
      await alwaysApproveAction(approval.space_id, approval.tool_name, creds);
      show(`Approved — won't ask for ${approval.tool_name} again.`);
    } catch {
      show("Approved, but couldn't update the always-approve list (needs a business admin).");
    }
    try {
      await refresh();
    } finally {
      setBusyId(null);
    }
  }

  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const selected = items.find((a) => a.id === selectedId) ?? items[0] ?? null;
  const isPhone = useIsMobile();

  // The decision panel for one request. Desktop shows it beside the list; on a phone (MApprovals
  // board) it opens inline under the tapped request.
  const renderDetail = (a: (typeof items)[number], inline: boolean) => {
            const params = readableParams(a.tool_input);
            return (
              <LiveCard key={a.id} className={inline ? "lp-cl-approval-detail lp-cl-approval-inline" : "lp-cl-approval-detail"}>
                <div className="lp-card-head">
                  <LiveBotAvatar id={a.space_id} name={a.space_name} size={36} />
                  <div style={{ minWidth: 0 }}>
                    <button
                      type="button"
                      className="lp-cl-space-link"
                      onClick={() => setActiveSpace(a.space_id, a.space_name)}
                      title="Switch to this space"
                    >
                      {a.space_name}
                    </button>
                    <h2 className="lp-card-title">{a.tool_name}</h2>
                    <div className="lp-card-sub">Asked {liveTime(a.created_at)} · {timeLeft(a.expires_at)}</div>
                  </div>
                </div>
                {a.action_description ? <p className="lp-cl-reason">{a.action_description}</p> : null}

                {params && a.kind !== "question" && (
                  <pre className="lp-cl-params">{params}</pre>
                )}

                <div className="lp-cl-decide">
                  {a.kind === "question" && creds ? (
                    <InlineQuestionCard
                      spaceId={a.space_id}
                      question={toRunPendingQuestion(a)}
                      session={creds}
                      onAnswered={() => { show("Answers sent — the agent will continue."); void refresh(); }}
                    />
                  ) : (
                    <ApprovalDecisionControls
                      approval={a}
                      busy={busyId === a.id}
                      onApprove={() => void decide(a, true)}
                      onAlwaysApprove={() => void alwaysApprove(a)}
                      onDecline={() => void decide(a, false)}
                    />
                  )}
                </div>
              </LiveCard>
            );
  };

  return (
    <LivePage className="lp-approvals">
      <LivePageHeader
        title="Approvals"
        sub="Actions your agents have paused on until you say yes. Nothing here has run."
        actions={!loading && !failed ? <LivePill tone={items.length ? "warn" : "muted"}>Waiting · {items.length}</LivePill> : null}
      />

      {loading ? (
        <LiveCard><output className="lp-empty">Loading…</output></LiveCard>
      ) : failed ? (
        <div className="lp-alert">
          <span role="alert">
            Couldn&rsquo;t load your approvals — this is a loading problem, not an empty list.
          </span>
          <button type="button" className="lp-btn lp-btn-sm" onClick={() => void refresh()}>
            Retry
          </button>
        </div>
      ) : items.length === 0 ? (
        <LiveCard>
          <p className="lp-empty">
            Nothing waiting on you. Your agents will ask here before doing anything that spends money
            or touches the outside world.
          </p>
        </LiveCard>
      ) : (
        <div className="lp-grid lp-cl-approvals">
          <LiveCard className="lp-cl-approval-list" title="Waiting on you" sub="Oldest requests expire first">
            <div className="lp-list">
              {items.map((a) => (
                <React.Fragment key={a.id}>
                <button
                  type="button"
                  className={`lp-row${selected?.id === a.id ? " is-active" : ""}`}
                  aria-current={selected?.id === a.id ? "true" : undefined}
                  onClick={() => setSelectedId(a.id)}
                >
                  <LiveBotAvatar id={a.space_id} name={a.space_name} />
                  <span className="lp-row-text">
                    <strong>{a.action_description || a.tool_name}</strong>
                    <span>{a.space_name} · {a.kind === "question" ? "Question" : a.tool_name}</span>
                  </span>
                  <span className="lp-row-time">{timeLeft(a.expires_at)}</span>
                </button>
                {isPhone && selected?.id === a.id ? renderDetail(a, true) : null}
                </React.Fragment>
              ))}
            </div>
          </LiveCard>

          {selected && !isPhone ? renderDetail(selected, false) : null}
        </div>
      )}
      <Toast toast={toast} />
    </LivePage>
  );
}
