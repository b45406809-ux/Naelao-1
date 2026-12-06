"use client";

// Home — a start-here page, not a chat window. Typing a line and pressing Enter mints a session
// and opens it, exactly like claude.com/new; recent conversations sit underneath so returning
// lands you back in your work rather than staring at an empty box.
//
// A session is still only created on a real submit — never from opening this page — which is what
// keeps the "nothing exists until the user actually does something" rule the
// gating depends on.

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useProduct } from "@/lib/product-context";
import { useProductAuth } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import { botChatHref, botHref } from "@/lib/bot-routes";
import { ensureSpaceBot, listApprovals, listThreads, startSpaceBotThread, type PendingApproval, type ThreadSummary } from "@/lib/api";
import { relativeTime } from "@/lib/relativeTime";
import { ComposerDock } from "@/components/ComposerDock";
import { getPreferredModel, storePreferredModel, getPreferredEffort, storePreferredEffort } from "@/lib/modelPreference";
import { LiveBotAvatar, LiveCard } from "@/components/live/LivePage";
import "@/app/live-pages-core-dash.css";
import { DEFAULT_WORKING_MODEL, nativeReasoningForEffort, isValidEffortLevel, type EffortLevel } from "@naelao/billing-core";

/** Openers for the active Space's work and projects, grounded in what the assistant can access. */
/** Recent conversations shown on Home. This is the landing page, so the list is the main way back
 *  into yesterday's work — eight was short enough to hide a conversation from one busy morning. */
const HOME_RECENT_SESSIONS = 20;

const STARTERS = [
  "What's happening in this Space right now?",
  "What should I work on first this week?",
  "Draft a message to my customers",
  "Find something I could be doing better",
];

/** Icon quick-chips (launchpad mockup's insertPrompt row) — PREFILL the input rather than send
 *  immediately, unlike the full-sentence STARTERS above. A real, distinct affordance (fill-then-
 *  edit) rather than a second row that does the same thing a different way. */
const QUICK_PROMPTS: Array<{ label: string; prompt: string; icon: React.ReactNode }> = [
  {
    label: "Run agent",
    prompt: "Run an agent to ",
    icon: (
      <svg viewBox="0 0 16 16" fill="none" strokeWidth={1.5} stroke="currentColor"><rect x="3" y="3" width="10" height="10" rx="2" /><path d="M6 6L10 8L6 10V6Z" /></svg>
    ),
  },
  {
    label: "Web search",
    prompt: "Search the web for ",
    icon: (
      <svg viewBox="0 0 16 16" fill="none" strokeWidth={1.5} stroke="currentColor"><circle cx="7" cy="7" r="4.5" /><line x1="10.5" y1="10.5" x2="14" y2="14" /></svg>
    ),
  },
  {
    label: "Help me write",
    prompt: "Help me write ",
    icon: (
      <svg viewBox="0 0 16 16" fill="none" strokeWidth={1.5} stroke="currentColor"><path d="M11 2L14 5L5 14H2V11L11 2Z" /></svg>
    ),
  },
  {
    label: "Analyze data",
    prompt: "Analyze this data: ",
    icon: (
      <svg viewBox="0 0 16 16" fill="none" strokeWidth={1.5} stroke="currentColor"><rect x="2" y="10" width="3" height="4" /><rect x="6.5" y="6" width="3" height="8" /><rect x="11" y="2" width="3" height="12" /></svg>
    ),
  },
];

export default function HomePage() {
  const product = useProduct();
  const router = useRouter();
  const { activeSpaceId, activeSpaceName, isChildSpace } = useActiveSpace();
  const { session } = useProductAuth();

  const [input, setInput] = React.useState("");
  // Recent chats are the Space bot's threads this person can see (their private chats plus any
  // shared ones). The Space bot replaced the projectless Space Assistant sessions.
  const [sessions, setSessions] = React.useState<ThreadSummary[]>([]);
  const [spaceBotId, setSpaceBotId] = React.useState<string | null>(null);
  const [spaceBotName, setSpaceBotName] = React.useState<string | null>(null);
  // Open approvals in this space — the "Needs you" column. Read-only; deciding happens on /approvals.
  const [approvals, setApprovals] = React.useState<PendingApproval[]>([]);
  const [starting, setStarting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // The model choice made here is the same per-space preference the chat itself reads, so picking
  // one before the first message carries straight into the session it mints.
  const [dockModel, setDockModel] = React.useState<string>(() => getPreferredModel(activeSpaceId) ?? DEFAULT_WORKING_MODEL);
  const [dockEffort, setDockEffort] = React.useState<EffortLevel>(() => {
    const model = getPreferredModel(activeSpaceId) ?? DEFAULT_WORKING_MODEL;
    const stored = getPreferredEffort(activeSpaceId, model);
    return stored && isValidEffortLevel(model, stored) ? (stored as EffortLevel) : "low";
  });
  const dockReasoning = React.useMemo(() => nativeReasoningForEffort(dockModel, dockEffort), [dockModel, dockEffort]);
  const [dockNotice, setDockNotice] = React.useState<string | null>(null);
  const inputRef = React.useRef<HTMLTextAreaElement>(null);

  function insertPrompt(prompt: string) {
    setInput(prompt);
    inputRef.current?.focus();
  }

  const creds = session ? { sessionToken: session.session_token, endUserId: session.end_user_id } : null;

  React.useEffect(() => {
    if (!creds) return;
    let cancelled = false;
    ensureSpaceBot(activeSpaceId, creds)
      .then(async (bot) => {
        if (cancelled) return;
        setSpaceBotId(bot.id);
        setSpaceBotName(bot.name);
        const threads = await listThreads(activeSpaceId, creds, { projectId: bot.id });
        if (!cancelled) setSessions([...threads].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, HOME_RECENT_SESSIONS));
      })
      .catch(() => { if (!cancelled) setSessions([]); });
    listApprovals(activeSpaceId, creds)
      .then((items) => { if (!cancelled) setApprovals(items); })
      .catch(() => { if (!cancelled) setApprovals([]); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSpaceId, session]);

  async function start(text: string) {
    const trimmed = text.trim();
    if (!trimmed || !creds || starting) return;
    setStarting(true);
    setError(null);
    try {
      // Title the session from its opening line — SpaceDO has no title column, so this rides in
      // metadata and is what makes the sidebar/recent list readable instead of a wall of ids.
      const { project, thread } = await startSpaceBotThread(activeSpaceId, creds, trimmed.slice(0, 80));
      window.dispatchEvent(new CustomEvent("naelao:session-created", { detail: { spaceId: activeSpaceId, sessionId: thread.id, projectId: project.id } }));
      router.push(botChatHref(product.slug, project.id, thread.id, { q: trimmed }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't start a conversation");
      setStarting(false);
    }
  }

  if (!session) return null;

  const greeting = isChildSpace && activeSpaceName ? activeSpaceName : product.product_name;
  const now = new Date();
  const hour = now.getHours();
  const partOfDay = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const dateLine = now.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });

  // `.home-view` stays the root: browser tests and the mobile chrome key off `.home-view h1` and
  // `.home-mobile-menu-btn`. `lp-new` swaps its centred layout for the Live plan page layout.
  return (
    <div className="home-view lp-page lp-new">
      <button
        type="button"
        className="home-mobile-menu-btn"
        aria-label="Open menu"
        title="Open menu"
        onClick={() => window.dispatchEvent(new CustomEvent("naelao:toggle-mobile-nav"))}
      >
        <svg viewBox="0 0 16 16" fill="none" strokeWidth={1.5} stroke="currentColor">
          <line x1="2" y1="4" x2="14" y2="4" />
          <line x1="2" y1="8" x2="14" y2="8" />
          <line x1="2" y1="12" x2="14" y2="12" />
        </svg>
      </button>
      <div className="lp-new-inner">
        <div className="lp-new-hero">
          <span className="lp-label">{dateLine}{approvals.length > 0 ? ` · ${approvals.length} waiting on you` : ""}</span>
          <h1>{partOfDay}</h1>
          <p>{greeting} · What do you want to get done?</p>
        </div>

        <LiveCard className="lp-new-composer" aria-label="Ask the crew">
          <span className="lp-label" style={{ display: "block", marginBottom: 10 }}>Ask the crew</span>
          {creds && (
            <div style={{ width: "100%", display: "flex", justifyContent: "center" }}>
              <ComposerDock
                spaceId={activeSpaceId}
                session={creds}
                model={dockModel}
                reasoningLevel={dockReasoning}
                onModelChange={(m) => {
                  setDockModel(m);
                  storePreferredModel(activeSpaceId, m);
                  const stored = getPreferredEffort(activeSpaceId, m);
                  setDockEffort(stored && isValidEffortLevel(m, stored) ? (stored as EffortLevel) : "low");
                }}
                effort={dockEffort}
                onEffortChange={(effort) => {
                  setDockEffort(effort);
                  storePreferredEffort(activeSpaceId, dockModel, effort);
                }}
                spaceName={activeSpaceName ?? undefined}
                isChildSpace={isChildSpace}
                onNotice={(msg) => {
                  setDockNotice(msg);
                  window.setTimeout(() => setDockNotice((cur) => (cur === msg ? null : cur)), 4000);
                }}
                onUseTip={(text) => insertPrompt(text)}
                onDictation={(text) => setInput((current) => `${current}${current && !/\s$/.test(current) ? " " : ""}${text}`)}
              >
                <div className="input-container">
                  <div className="input-top">
                    <textarea
                      ref={inputRef}
                      className="msg-input"
                      placeholder="Ask your assistant anything…"
                      value={input}
                      disabled={starting}
                      autoFocus
                      rows={1}
                      onChange={(e) => setInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          void start(input);
                        }
                      }}
                    />
                    <button className="send-btn" type="button" aria-label="Send" disabled={starting || !input.trim()} onClick={() => void start(input)}>
                      <svg viewBox="0 0 24 24" fill="none" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                        <path d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
                      </svg>
                    </button>
                  </div>
                </div>
              </ComposerDock>
            </div>
          )}
          {dockNotice && <p className="lp-note" style={{ marginTop: 8 }}>{dockNotice}</p>}
          {error && (
            <p role="alert" className="lp-tone-bad" style={{ fontSize: 12.5, margin: "10px 0 0" }}>
              {error}
            </p>
          )}

          <div className="lp-chips" style={{ marginTop: 14 }}>
            {QUICK_PROMPTS.map((q) => (
              <button key={q.label} type="button" className="lp-chip" disabled={starting} onClick={() => insertPrompt(q.prompt)}>
                <span style={{ width: 13, height: 13, display: "flex" }}>{q.icon}</span>
                {q.label}
              </button>
            ))}
          </div>
          <div className="lp-chips" style={{ marginTop: 8 }}>
            {STARTERS.map((s) => (
              <button key={s} type="button" className="lp-chip" style={{ background: "transparent", boxShadow: "inset 0 0 0 1px var(--lp-line)" }} disabled={starting} onClick={() => void start(s)}>
                {s}
              </button>
            ))}
          </div>
        </LiveCard>

        <div className="lp-grid lp-grid-2">
          <LiveCard
            title={`Needs you${approvals.length ? ` · ${approvals.length}` : ""}`}
            action={<Link className="lp-link" href={`/p/${product.slug}/approvals`}>All approvals →</Link>}
          >
            {approvals.length === 0 ? (
              <div className="lp-empty">Nothing is waiting on you.</div>
            ) : (
              <div className="lp-list">
                {approvals.slice(0, 5).map((a) => (
                  <Link key={a.id} className="lp-row" href={`/p/${product.slug}/approvals`}>
                    <span className="lp-row-text">
                      <span className="lp-label">{a.kind === "question" ? "Question" : a.tool_name.replace(/_/g, " ")}</span>
                      <strong>{a.kind === "question" && a.question ? a.question : a.action_description || a.tool_name}</strong>
                    </span>
                    <span className="lp-row-end lp-row-sub">{relativeTime(a.created_at)}</span>
                  </Link>
                ))}
              </div>
            )}
          </LiveCard>

          <LiveCard
            title="Pick up where you left off"
            action={
              <Link className="lp-link" href={spaceBotId ? botHref(product.slug, spaceBotId) : `/p/${product.slug}/projects/all`}>
                All sessions →
              </Link>
            }
          >
            {sessions.length === 0 ? (
              <div className="lp-empty">No conversations yet. Ask the crew above to start one.</div>
            ) : (
              <div className="lp-list">
                {sessions.map((s) => {
                  const botId = s.viewer_group_bot_ids?.[0] ?? s.project_id ?? spaceBotId;
                  const isSpaceBot = botId !== null && botId === spaceBotId;
                  return (
                    <Link
                      key={s.id}
                      className="lp-row"
                      href={botId ? botChatHref(product.slug, String(botId), s.id) : `/p/${product.slug}/threads/${encodeURIComponent(s.id)}`}
                    >
                      <LiveBotAvatar id={botId} name={isSpaceBot ? spaceBotName ?? greeting : s.title} size={28} />
                      <span className="lp-row-text">
                        <strong>{s.title ?? "Untitled conversation"}</strong>
                        {isSpaceBot && spaceBotName ? <span>{spaceBotName}</span> : null}
                      </span>
                      <span className="lp-row-end lp-row-sub">{relativeTime(s.updated_at)}</span>
                    </Link>
                  );
                })}
              </div>
            )}
          </LiveCard>
        </div>
      </div>
    </div>
  );
}
