"use client";

// Approvals (Live plan LPApprovals / MApprovals) — the things your agents are waiting on you for.
//
// A gated action opens a request and does NOT run: the agent parks it, carries on with the rest
// of the task, and picks that action back up the moment it's answered.
//
// Layout from the board: Waiting / Decided / Rules segmented tabs in the header; a 400px column
// of request cards (selected = green outline) with the "Your rules" switches under them; the
// detail card on the right (what it wants, the arguments as line items, total, Approve / Change
// something / Decline). On a phone the selected request expands inline under its own card.
//
// Data: Waiting = pending requests across every Space you can access (listAllApprovals). Decided
// = the same inbox's answered/expired requests. Rules = the active Space's approval policy
// (auto-approved and always-ask actions), editable by Space admins.

import * as React from "react";
import Link from "next/link";
import { useToast, Toast } from "@naelao/ui";
import { useProductAuth } from "@/lib/auth-provider";
import { useProduct } from "@/lib/product-context";
import { useActiveSpace } from "@/lib/active-space-context";
import { InlineQuestionCard } from "@/components/InlineQuestionCard";
import { toRunPendingQuestion } from "@/lib/approval-question";
import { useIsMobile } from "@/components/live/MobileChrome";
import { liveTime } from "@/components/live/LivePage";
import { botColor, initialOf } from "@/lib/bot-color";
import {
  apiFetch,
  listAllApprovals,
  listMySpaces,
  approveAction,
  rejectAction,
  alwaysApproveAction,
  getAssistantPolicy,
  updateAssistantPolicy,
  type AssistantPolicy,
  type PendingApproval,
  type PendingApprovalWithSpace,
  type SpaceSummary,
} from "@/lib/api";
import "@/app/live-lists.css";

type Tab = "waiting" | "decided" | "rules";

/** Arguments are shown, not hidden behind a name: approving "commerce.payout" without seeing the
 *  amount and destination is not an informed decision. */
function paramEntries(raw: string): Array<[string, string]> {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return raw ? [["input", raw]] : [];
    return Object.entries(parsed).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v, null, 1)]);
  } catch {
    return raw ? [["input", raw]] : [];
  }
}

function humanize(name: string): string {
  const text = name.replace(/[._-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : name;
}

const MONEY_KEYS = ["total", "amount", "price", "cost", "sum", "value_usd", "amount_usd"];
function moneyOf(entries: Array<[string, string]>): string | null {
  const hit = entries.find(([k]) => MONEY_KEYS.includes(k.toLowerCase()));
  if (!hit) return null;
  const currency = entries.find(([k]) => k.toLowerCase() === "currency")?.[1];
  return currency ? `${hit[1]} ${currency}` : hit[1];
}

function isPayment(toolName: string): boolean {
  return /pay|payout|checkout|purchase|charge|order|commerce|invoice/i.test(toolName);
}

function age(iso: string): string {
  const t = Date.parse(iso.endsWith("Z") || iso.includes("+") ? iso : `${iso}Z`);
  if (Number.isNaN(t)) return "";
  const mins = Math.max(0, Math.floor((Date.now() - t) / 60_000));
  if (mins < 60) return `${Math.max(1, mins)} min`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h`;
  return `${Math.floor(hours / 24)} d`;
}

function timeLeft(expiresAt: number): string {
  const ms = expiresAt - Date.now();
  if (ms <= 0) return "expired";
  const hours = Math.floor(ms / 3_600_000);
  if (hours >= 1) return `${hours}h left`;
  return `${Math.max(1, Math.floor(ms / 60_000))}m left`;
}

function Avatar({ id, name, size = 28 }: { id: string; name: string; size?: number }) {
  return (
    <span
      className="lpl-av"
      aria-hidden="true"
      style={{ width: size, height: size, background: botColor(id).hex, fontSize: Math.max(10, Math.round(size * 0.43)) }}
    >
      {initialOf(name)}
    </span>
  );
}

function Switch({
  checked,
  disabled,
  onChange,
  children,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <label className="lpl-switch">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <span className="lpl-switch-track" aria-hidden="true" />
      <span>{children}</span>
    </label>
  );
}

const STATUS_LABEL: Record<PendingApproval["status"], { label: string; tone: string }> = {
  pending: { label: "Waiting", tone: "warn" },
  approved: { label: "Approved", tone: "good" },
  rejected: { label: "Declined", tone: "bad" },
  timeout: { label: "Expired", tone: "muted" },
  expired: { label: "Expired", tone: "muted" },
};

export default function ApprovalsPage() {
  const { session } = useProductAuth();
  const product = useProduct();
  // Used for "switch to this space" on a request; the list itself covers every Space (an approval
  // is per-space, and only checking the active one is the bug this page exists to avoid).
  const { activeSpaceId, activeSpaceName, setActiveSpace } = useActiveSpace();
  const { toast, show } = useToast();
  const isPhone = useIsMobile();
  const [tab, setTab] = React.useState<Tab>("waiting");
  const [items, setItems] = React.useState<PendingApprovalWithSpace[]>([]);
  const [decided, setDecided] = React.useState<PendingApprovalWithSpace[]>([]);
  const [spaces, setSpaces] = React.useState<SpaceSummary[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [failed, setFailed] = React.useState(false);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [policy, setPolicy] = React.useState<AssistantPolicy | null>(null);
  const [policyState, setPolicyState] = React.useState<"loading" | "ready" | "failed">("loading");
  const [policyBusy, setPolicyBusy] = React.useState(false);

  const creds = session ? { sessionToken: session.session_token, endUserId: session.end_user_id } : null;

  const refresh = React.useCallback(async () => {
    if (!creds) return;
    setLoading(true);
    try {
      const mySpaces = await listMySpaces(product.space_id, creds);
      setSpaces(mySpaces);
      setItems(await listAllApprovals(product.space_id, product.product_name, mySpaces, creds));
      setFailed(false);
      // Decided history: the same per-space inbox, keeping what's been answered or expired.
      const history = await Promise.allSettled(
        mySpaces.map(async (space) => {
          const res = await apiFetch<{ approvals: PendingApproval[] }>(`/v1/spaces/${space.id}/sessions/inbox/approvals?state=decided`, { session: creds });
          return (res.approvals ?? []).filter((a) => a.status !== "pending").map((a) => ({ ...a, space_id: space.id, space_name: space.name }));
        })
      );
      setDecided(
        history
          .flatMap((r) => (r.status === "fulfilled" ? r.value : []))
          .sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""))
      );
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

  React.useEffect(() => {
    if (!creds || !activeSpaceId) return;
    let live = true;
    setPolicyState("loading");
    getAssistantPolicy(activeSpaceId, creds)
      .then((p) => {
        if (!live) return;
        setPolicy(p);
        setPolicyState("ready");
      })
      .catch(() => {
        if (live) setPolicyState("failed");
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSpaceId, session]);

  async function decide(approval: PendingApprovalWithSpace, approve: boolean) {
    if (!creds) return;
    setBusyId(approval.id);
    try {
      // The approval's OWN space, not whichever one is active in the switcher.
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
      const next = await alwaysApproveAction(approval.space_id, approval.tool_name, creds);
      if (approval.space_id === activeSpaceId) setPolicy(next);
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

  async function setRule(list: "auto_approved_actions" | "ask_before_actions", action: string, on: boolean) {
    if (!creds || !policy) return;
    const current = policy[list] ?? [];
    const nextList = on ? [...new Set([...current, action])] : current.filter((a) => a !== action);
    setPolicyBusy(true);
    try {
      setPolicy(await updateAssistantPolicy(activeSpaceId, creds, { [list]: nextList }));
    } catch {
      show("Couldn't change that rule. Only a Space admin can edit approval rules.");
    } finally {
      setPolicyBusy(false);
    }
  }

  const list = tab === "decided" ? decided : items;
  const selected = list.find((a) => a.id === selectedId) ?? (isPhone && selectedId === "" ? null : list[0]) ?? null;
  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime();
  const decidedThisMonth = decided.filter((a) => Date.parse(a.created_at) >= monthStart).length;
  const autoRules = policy?.auto_approved_actions ?? [];
  const askRules = policy?.ask_before_actions ?? [];
  const ruleSpaceName = activeSpaceName ?? spaces.find((s) => s.id === activeSpaceId)?.name ?? "this space";

  const ruleSwitches = (limit?: number) => {
    const rows = [
      ...autoRules.map((action) => ({ key: `auto:${action}`, list: "auto_approved_actions" as const, action, label: `Auto-approve ${humanize(action).toLowerCase()}` })),
      ...askRules.map((action) => ({ key: `ask:${action}`, list: "ask_before_actions" as const, action, label: `Always ask before ${humanize(action).toLowerCase()}` })),
    ];
    return limit ? rows.slice(0, limit) : rows;
  };

  const renderDetail = (a: PendingApprovalWithSpace, inline: boolean) => {
    const entries = a.kind === "question" ? [] : paramEntries(a.tool_input);
    const money = moneyOf(entries);
    const pending = a.status === "pending";
    const status = STATUS_LABEL[a.status];
    const payment = isPayment(a.tool_name);
    return (
      <section key={`detail:${a.id}`} className={`lpl-card${inline ? " lpl-detail-inline" : ""}`} aria-label={`Request: ${a.action_description || a.tool_name}`}>
        <div className="lpl-detail-head">
          <Avatar id={a.space_id} name={a.space_name} size={36} />
          <span>
            <strong>{a.action_description || humanize(a.tool_name)}</strong>
            <span className="lpl-muted">
              <button type="button" className="lpl-space-link" onClick={() => setActiveSpace(a.space_id, a.space_name)} title="Switch to this space">
                {a.space_name}
              </button>
              {" · "}
              {a.kind === "question" ? "Question" : humanize(a.tool_name)} · asked {liveTime(a.created_at)}
            </span>
          </span>
          {pending ? (
            <span className="lpl-pill lpl-pill-warn">{timeLeft(a.expires_at)}</span>
          ) : (
            <span className={`lpl-pill lpl-pill-${status.tone}`}>{status.label}</span>
          )}
        </div>

        <div className="lpl-reason">
          <strong>{a.kind === "question" ? "The question. " : "What it wants to do. "}</strong>
          {a.kind === "question" ? (a.question ?? a.action_description) : a.action_description || `Run ${a.tool_name} with the values below.`}
          {a.reject_reason ? <> Declined: {a.reject_reason}</> : null}
        </div>

        {entries.length > 0 ? (
          <div className="lpl-items">
            {entries.map(([key, value], index) => (
              <div key={key} className="lpl-item">
                <span className="lpl-item-badge">{index + 1}</span>
                <span className="lpl-item-name">{humanize(key)}</span>
                <span className="lpl-item-value">{value}</span>
              </div>
            ))}
          </div>
        ) : null}

        {money ? (
          <div className="lpl-total">
            <span className="lpl-muted">Total</span>
            <strong>{money}</strong>
          </div>
        ) : null}

        {pending && a.kind === "question" && creds ? (
          <div className="lpl-question">
            <InlineQuestionCard
              spaceId={a.space_id}
              question={toRunPendingQuestion(a)}
              session={creds}
              onAnswered={() => {
                show("Answers sent — the agent will continue.");
                void refresh();
              }}
            />
          </div>
        ) : null}

        {/* Only gated actions can be approved or added to the standing allow-list; AskUser
            questions need answers (same rule as ApprovalDecisionControls). */}
        {pending && a.kind !== "question" ? (
          <div className="lpl-actions" style={money ? undefined : { marginTop: 18 }}>
            <button type="button" className="lpl-btn lpl-btn-dark" onClick={() => void decide(a, true)} disabled={busyId === a.id}>
              {busyId === a.id ? "Saving…" : payment ? "Approve and pay" : "Approve"}
            </button>
            <Link className="lpl-btn" href={`/p/${product.slug}/sessions/${encodeURIComponent(a.session_id)}`}>
              Change something
            </Link>
            <button type="button" className="lpl-btn" onClick={() => void decide(a, false)} disabled={busyId === a.id}>
              Decline
            </button>
            <button type="button" className="lpl-btn lpl-btn-sm" onClick={() => void alwaysApprove(a)} disabled={busyId === a.id}>
              Always approve
            </button>
            <span className="lpl-actions-note">Only you and space admins can approve{payment ? " payments" : " this"}.</span>
          </div>
        ) : null}
      </section>
    );
  };

  const rulesBox = (
    <div className="lpl-rules">
      <span className="lpl-label">Your rules</span>
      {policyState === "loading" ? (
        <p className="lpl-rules-note">Loading rules…</p>
      ) : policyState === "failed" ? (
        <p className="lpl-rules-note">Couldn&rsquo;t load the rules for {ruleSpaceName}.</p>
      ) : ruleSwitches().length === 0 ? (
        <p className="lpl-rules-note">No rules yet. Choose Always approve on a request to stop being asked about it.</p>
      ) : (
        ruleSwitches(3).map((rule) => (
          <Switch key={rule.key} checked onChange={(on) => void setRule(rule.list, rule.action, on)} disabled={policyBusy}>
            {rule.label}
          </Switch>
        ))
      )}
      {ruleSwitches().length > 3 ? (
        <button type="button" className="lpl-space-link" onClick={() => setTab("rules")}>
          All {ruleSwitches().length} rules →
        </button>
      ) : null}
    </div>
  );

  return (
    <div className="lpl-page">
      <div className="lpl-inner">
        <header className="lpl-head">
          <h1>Approvals</h1>
          <span className="lpl-head-sub">
            {loading ? "Actions your agents paused until you say yes" : `${items.length} waiting · ${decidedThisMonth} decided this month`}
          </span>
          <div className="lpl-head-right">
            <div className="lpl-tabs" role="tablist" aria-label="Approvals view">
              {(
                [
                  ["waiting", `Waiting · ${items.length}`],
                  ["decided", "Decided"],
                  ["rules", "Rules"],
                ] as Array<[Tab, string]>
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  className="lpl-chip"
                  aria-selected={tab === key}
                  onClick={() => {
                    setTab(key);
                    setSelectedId(null);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </header>

        {loading ? (
          <section className="lpl-card">
            <output className="lpl-empty">Loading…</output>
          </section>
        ) : failed ? (
          <div className="lpl-alert">
            <span role="alert">Couldn&rsquo;t load your approvals — this is a loading problem, not an empty list.</span>
            <button type="button" className="lpl-btn lpl-btn-sm" onClick={() => void refresh()}>
              Retry
            </button>
          </div>
        ) : tab === "rules" ? (
          <section className="lpl-card" aria-label="Approval rules">
            <h2 className="lpl-card-title">Rules for {ruleSpaceName}</h2>
            <p className="lpl-rules-note">
              {policy
                ? `Mode: ${policy.approval_mode === "yolo" ? "agents act without asking, except the actions below" : policy.approval_mode === "always_ask" ? "agents ask before every gated action" : "agents ask before gated actions unless listed below"}. Turning a rule off makes agents ask again.`
                : "Rules decide which actions agents may take without asking you."}
            </p>
            {policyState === "loading" ? (
              <output className="lpl-empty">Loading…</output>
            ) : policyState === "failed" ? (
              <p className="lpl-empty">Couldn&rsquo;t load the rules for this space.</p>
            ) : ruleSwitches().length === 0 ? (
              <p className="lpl-empty">No rules yet. Choose Always approve on a request to stop being asked about it.</p>
            ) : (
              <div>
                {ruleSwitches().map((rule) => (
                  <div key={rule.key} className="lpl-rule-row">
                    <span>
                      <strong>{rule.label}</strong>
                      <small>{rule.list === "auto_approved_actions" ? "Runs without asking you" : "Always waits for you, even when other actions don't"} · {rule.action}</small>
                    </span>
                    <Switch checked onChange={(on) => void setRule(rule.list, rule.action, on)} disabled={policyBusy}>
                      <span className="lpl-sr">{rule.label}</span>
                    </Switch>
                  </div>
                ))}
              </div>
            )}
          </section>
        ) : list.length === 0 ? (
          <div className="lpl-approvals">
            <div className="lpl-req-col">
              <section className="lpl-card">
                <p className="lpl-empty">
                  {tab === "decided"
                    ? "Nothing decided yet."
                    : "Nothing waiting on you. Your agents ask here before doing anything that spends money or touches the outside world."}
                </p>
              </section>
              {tab === "waiting" && !isPhone ? rulesBox : null}
            </div>
          </div>
        ) : (
          <div className="lpl-approvals">
            <div className="lpl-req-col">
              {list.map((a) => {
                const entries = paramEntries(a.tool_input);
                const money = moneyOf(entries);
                const isSelected = selected?.id === a.id;
                return (
                  <React.Fragment key={a.id}>
                    <button
                      type="button"
                      className="lpl-req"
                      aria-current={isSelected ? "true" : undefined}
                      aria-expanded={isPhone ? isSelected : undefined}
                      onClick={() => setSelectedId(isPhone && isSelected ? "" : a.id)}
                    >
                      <Avatar id={a.space_id} name={a.space_name} />
                      <span className="lpl-req-text">
                        <strong>{a.action_description || humanize(a.tool_name)}</strong>
                        <span>
                          {a.space_name} · {a.kind === "question" ? "Question" : humanize(a.tool_name)}
                          {money ? ` · ${money}` : ""}
                          {tab === "decided" ? ` · ${STATUS_LABEL[a.status].label}` : ""}
                        </span>
                      </span>
                      <span className="lpl-req-age">{age(a.created_at)}</span>
                    </button>
                    {isPhone && isSelected ? renderDetail(a, true) : null}
                  </React.Fragment>
                );
              })}
              {tab === "waiting" && !isPhone ? rulesBox : null}
            </div>
            {selected && !isPhone ? renderDetail(selected, false) : null}
          </div>
        )}
      </div>
      <Toast toast={toast} />
    </div>
  );
}
