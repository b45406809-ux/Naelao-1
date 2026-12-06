"use client";

// New session (Live plan LPNew / MNew boards, docs/research/live-plan-ui-plan.md).
//
// A start-here page, not a chat window: typing a line and sending mints a chat with the chosen bot
// and opens it. A chat is only created on a real submit — never from opening this page — which is
// what keeps the "nothing exists until the user actually does something" rule the gating depends on.
//
// Test hooks kept on the new markup: `.home-view h1` (root + greeting), `.home-mobile-menu-btn`
// (phone menu) and the composer's `textarea.msg-input` / `button.send-btn`.

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useProduct } from "@/lib/product-context";
import { useProductAuth } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import { botChatHref } from "@/lib/bot-routes";
import { botColor, initialOf } from "@/lib/bot-color";
import {
  createThread,
  ensureSpaceBot,
  getMe,
  listApprovals,
  listProjects,
  listThreads,
  type PendingApproval,
  type Project,
  type ThreadSummary,
} from "@/lib/api";
import { relativeTime } from "@/lib/relativeTime";
import { getPreferredModel, storePreferredModel } from "@/lib/modelPreference";
import { modelLabel } from "@/components/ModelSelector";
import { LiveComposer, LiveComposerChip } from "@/components/live/LiveComposer";
import { ALLOWED_MODELS, DEFAULT_WORKING_MODEL } from "@naelao/billing-core";
import "@/app/live-new.css";

/** "Working" = a chat this bot is in moved in the last 15 minutes. */
const WORKING_WINDOW_MS = 15 * 60_000;
const RECENT_LIMIT = 8;

/** Openers for a first-time space with no chats yet. */
const STARTERS = [
  "What's happening in this Space right now?",
  "What should I work on first this week?",
  "Draft a message to my customers",
  "Find something I could be doing better",
];

function Avatar({ id, name, size }: { id: string | null | undefined; name: string | null | undefined; size: number }) {
  return (
    <span className="lnw-av" aria-hidden="true" style={{ width: size, height: size, background: botColor(id ?? name ?? "").hex, fontSize: Math.max(10, Math.round(size * 0.43)) }}>
      {initialOf(name)}
    </span>
  );
}

function Icon({ d, size = 16 }: { d: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" aria-hidden="true" style={{ flex: "none" }}>
      <g fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
        <path d={d} />
      </g>
    </svg>
  );
}

function threadBotId(thread: ThreadSummary): string | null {
  return thread.viewer_group_bot_ids?.[0] ?? thread.group_host_bot_id ?? thread.project_id ?? null;
}

function approvalLabel(a: PendingApproval): string {
  if (a.kind === "question") return "QUESTION";
  return a.tool_name.replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").toUpperCase();
}

export default function NewSessionPage() {
  const product = useProduct();
  const router = useRouter();
  const { activeSpaceId, activeSpaceName, isChildSpace } = useActiveSpace();
  const { session } = useProductAuth();
  const creds = React.useMemo(
    () => (session ? { sessionToken: session.session_token, endUserId: session.end_user_id } : null),
    [session]
  );

  const [input, setInput] = React.useState("");
  const [bots, setBots] = React.useState<Project[]>([]);
  const [spaceBotId, setSpaceBotId] = React.useState<string | null>(null);
  const [botId, setBotId] = React.useState<string | null>(null);
  const [threads, setThreads] = React.useState<ThreadSummary[]>([]);
  const [approvals, setApprovals] = React.useState<PendingApproval[]>([]);
  const [starting, setStarting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [model, setModel] = React.useState<string>(() => getPreferredModel(activeSpaceId) ?? DEFAULT_WORKING_MODEL);
  const inputRef = React.useRef<HTMLTextAreaElement>(null);
  const [now, setNow] = React.useState(() => new Date());
  const [displayName, setDisplayName] = React.useState<string>("");

  React.useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  React.useEffect(() => {
    setModel(getPreferredModel(activeSpaceId) ?? DEFAULT_WORKING_MODEL);
  }, [activeSpaceId]);

  React.useEffect(() => {
    if (!creds) return;
    let cancelled = false;
    ensureSpaceBot(activeSpaceId, creds)
      .then((bot) => {
        if (cancelled) return;
        setSpaceBotId(bot.id);
        setBotId((current) => current ?? bot.id);
      })
      .catch(() => undefined);
    getMe(product.space_id, creds)
      .then((me) => {
        if (!cancelled) setDisplayName(me.display_name ?? "");
      })
      .catch(() => undefined);
    listProjects(activeSpaceId, creds)
      .then((items) => {
        if (!cancelled) setBots(items.filter((p) => p.status !== "archived"));
      })
      .catch(() => {
        if (!cancelled) setBots([]);
      });
    listThreads(activeSpaceId, creds)
      .then((items) => {
        if (!cancelled) setThreads([...items].filter((t) => t.status !== "archived" && !t.system_internal).sort((a, b) => b.updated_at.localeCompare(a.updated_at)));
      })
      .catch(() => {
        if (!cancelled) setThreads([]);
      });
    listApprovals(activeSpaceId, creds)
      .then((items) => {
        if (!cancelled) setApprovals(items.filter((a) => a.status === "pending"));
      })
      .catch(() => {
        if (!cancelled) setApprovals([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSpaceId, creds, product.space_id]);

  const botsById = React.useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  // Space bot first, then the rest in their listed order.
  const orderedBots = React.useMemo(
    () => [...bots].sort((a, b) => Number(b.id === spaceBotId || b.role === "space") - Number(a.id === spaceBotId || a.role === "space")),
    [bots, spaceBotId]
  );
  const selected = (botId ? botsById.get(botId) : undefined) ?? (spaceBotId ? botsById.get(spaceBotId) : undefined) ?? null;
  const selectedName = selected?.name ?? "Space bot";
  const selectedPaused = Boolean(selected?.bot_paused);

  const threadBySession = React.useMemo(() => {
    const map = new Map<string, ThreadSummary>();
    for (const t of threads) if (t.session_id) map.set(t.session_id, t);
    return map;
  }, [threads]);

  const workingBots = React.useMemo(() => {
    const ids = new Set<string>();
    for (const t of threads) {
      const id = threadBotId(t);
      if (id && now.getTime() - new Date(t.updated_at).getTime() < WORKING_WINDOW_MS) ids.add(id);
    }
    return ids.size;
  }, [threads, now]);

  const sinceYesterday = React.useMemo(() => {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
    return threads.filter((t) => new Date(t.updated_at).getTime() >= start).length;
  }, [threads, now]);

  async function start(text: string) {
    const trimmed = text.trim();
    if (!trimmed || !creds || starting) return;
    const target = selected?.id ?? spaceBotId;
    setStarting(true);
    setError(null);
    try {
      // Title the chat from its opening line — the recent list and sidebar read it.
      const project = target ? (botsById.get(target) ?? null) : null;
      const bot = project ?? (await ensureSpaceBot(activeSpaceId, creds));
      const thread = await createThread(activeSpaceId, creds, { project_id: bot.id, title: trimmed.slice(0, 80) });
      window.dispatchEvent(new CustomEvent("naelao:session-created", { detail: { spaceId: activeSpaceId, sessionId: thread.id, projectId: bot.id } }));
      router.push(botChatHref(product.slug, bot.id, thread.id, { q: trimmed }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't start a conversation");
      setStarting(false);
    }
  }

  if (!session) return null;

  const firstName = displayName.trim().split(/\s+/)[0] ?? "";
  const hour = now.getHours();
  const partOfDay = hour < 12 ? "Morning" : hour < 18 ? "Afternoon" : "Evening";
  const greeting = firstName ? `${partOfDay}, ${firstName}` : `Good ${partOfDay.toLowerCase()}`;
  const spaceLabel = isChildSpace && activeSpaceName ? activeSpaceName : (activeSpaceName ?? product.product_name);
  const dateLine = `${now.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })} · ${now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })}`;
  const needsLine =
    approvals.length === 0 ? "Nothing needs you right now." : `${approvals.length} ${approvals.length === 1 ? "thing needs" : "things need"} you.`;
  const summary =
    sinceYesterday > 0
      ? `${sinceYesterday} ${sinceYesterday === 1 ? "chat" : "chats"} moved since yesterday in ${spaceLabel}. ${needsLine}`
      : `${spaceLabel} · ${needsLine}`;

  const modelOptions = Array.from(new Set<string>([model, ...ALLOWED_MODELS]));
  const recent = threads.slice(0, RECENT_LIMIT);
  const color = botColor(selected?.id ?? spaceBotId ?? "");

  const botChip = (bot: Project, compact: boolean) => {
    const c = botColor(bot.id);
    const isSelected = bot.id === (selected?.id ?? spaceBotId);
    return (
      <LiveComposerChip
        key={bot.id}
        {...(isSelected ? { color: c.rgb } : {})}
        pressed={isSelected}
        onClick={() => {
          setBotId(bot.id);
          inputRef.current?.focus();
        }}
        ariaLabel={`Ask ${bot.name}`}
      >
        <Avatar id={bot.id} name={bot.name} size={18} />
        {compact || !bot.description ? bot.name : `${bot.name} · ${bot.description.slice(0, 24)}`}
      </LiveComposerChip>
    );
  };

  const chips = (
    <>
      {orderedBots.slice(0, 4).map((bot) => botChip(bot, true))}
      {orderedBots.length > 4 ? (
        <label className="lcz-chip lnw-more-bots">
          <span className="lnw-sr">More bots</span>
          <select
            aria-label="Choose another bot"
            value={orderedBots.slice(0, 4).some((b) => b.id === selected?.id) ? "" : (selected?.id ?? "")}
            onChange={(event) => event.target.value && setBotId(event.target.value)}
          >
            <option value="">More bots…</option>
            {orderedBots.slice(4).map((bot) => (
              <option key={bot.id} value={bot.id}>
                {bot.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {orderedBots.length === 0 ? (
        <Link className="lcz-chip" href={`/p/${product.slug}/projects/all`}>
          <Icon d="M9 4v10M4 9h10" size={14} />
          Add bot
        </Link>
      ) : null}
      <label className="lcz-chip lnw-model">
        <Icon d="M9 2.5l5.5 3.2v6.6L9 15.5l-5.5-3.2V5.7z" size={14} />
        <span className="lnw-sr">Model</span>
        <select
          aria-label="Model"
          value={model}
          onChange={(event) => {
            setModel(event.target.value);
            storePreferredModel(activeSpaceId, event.target.value);
          }}
        >
          {modelOptions.map((m) => (
            <option key={m} value={m}>
              {modelLabel(m)}
            </option>
          ))}
        </select>
      </label>
    </>
  );

  return (
    <div className="home-view lnw" style={{ "--lnw-rgb": color.rgb } as React.CSSProperties}>
      <div className="lnw-inner">
        <div className="lnw-status">
          <span className="lnw-pill">
            <Icon d="M9 5.5V9l2.5 1.5M15.5 9a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0z" size={14} />
            {dateLine}
          </span>
          <span className="lnw-pill">
            <span className={`lnw-dot${workingBots ? " is-on" : ""}`} />
            {workingBots === 0 ? "No bots working" : `${workingBots} ${workingBots === 1 ? "bot" : "bots"} working`}
          </span>
        </div>

        {/* Desktop: centred greeting. Phone (MNew): one header row with menu, greeting and search. */}
        <header className="lnw-top">
          <button
            type="button"
            className="home-mobile-menu-btn lnw-round"
            aria-label="Open menu"
            title="Open menu"
            onClick={() => window.dispatchEvent(new CustomEvent("naelao:toggle-mobile-nav"))}
          >
            <Icon d="M3 5h12M3 9h12M3 13h8" size={18} />
          </button>
          <div className="lnw-top-text">
            <h1 className="lnw-greeting">{greeting}</h1>
            <p className="lnw-summary">{summary}</p>
            <p className="lnw-summary-short">
              {approvals.length ? `${approvals.length} ${approvals.length === 1 ? "thing needs" : "things need"} you` : spaceLabel}
            </p>
          </div>
          <button
            type="button"
            className="lnw-round lnw-search"
            aria-label="Search"
            onClick={() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, ctrlKey: true, bubbles: true }))}
          >
            <Icon d="M11.5 11.5L15 15M12.5 8a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0z" size={18} />
          </button>
        </header>

        {orderedBots.length > 0 ? (
          <div className="lnw-botstrip" role="group" aria-label="Pick a bot">
            {orderedBots.map((bot) => (
              <button
                key={bot.id}
                type="button"
                className={`lnw-botpick${bot.id === (selected?.id ?? spaceBotId) ? " is-on" : ""}`}
                aria-pressed={bot.id === (selected?.id ?? spaceBotId)}
                onClick={() => setBotId(bot.id)}
              >
                <Avatar id={bot.id} name={bot.name} size={18} />
                {bot.description ? bot.description.slice(0, 18) : bot.name}
              </button>
            ))}
          </div>
        ) : null}

        <LiveComposer
          variant="card"
          className="lnw-composer"
          label="Ask the crew"
          value={input}
          onChange={setInput}
          onSubmit={() => void start(input)}
          placeholder={`Ask ${selectedName} anything…`}
          inputRef={inputRef}
          inputId="lnw-ask"
          autoFocus
          disabled={starting}
          busy={starting}
          sendDisabled={selectedPaused}
          chips={chips}
          footer={
            <>
              {selectedPaused ? (
                <p className="lnw-note lnw-warn" role="status">
                  {selectedName} is paused. Resume it from its settings, or pick another bot.
                </p>
              ) : null}
              {error ? (
                <p role="alert" className="lnw-note lnw-bad">
                  {error}
                </p>
              ) : null}
              {threads.length === 0 ? (
                <div className="lnw-starters">
                  {STARTERS.map((s) => (
                    <button key={s} type="button" className="lcz-chip" disabled={starting} onClick={() => void start(s)}>
                      {s}
                    </button>
                  ))}
                </div>
              ) : null}
            </>
          }
        />

        <section className="lnw-section" aria-labelledby="lnw-needs">
          <div className="lnw-section-head">
            <span id="lnw-needs" className="lnw-label">
              NEEDS YOU · {approvals.length}
            </span>
            <Link className="lnw-link" href={`/p/${product.slug}/approvals`}>
              All approvals →
            </Link>
          </div>
          {approvals.length === 0 ? (
            <div className="lnw-empty">Nothing is waiting on you. Bots ask here before they spend, send or publish.</div>
          ) : (
            <div className="lnw-needs">
              {approvals.slice(0, 3).map((a) => {
                const thread = threadBySession.get(a.session_id);
                const id = thread ? threadBotId(thread) : spaceBotId;
                const bot = id ? botsById.get(id) : undefined;
                const c = botColor(id ?? "");
                return (
                  <Link
                    key={a.id}
                    className="lnw-need"
                    href={`/p/${product.slug}/approvals`}
                    style={{ "--lnw-c": c.hex, "--lnw-c-rgb": c.rgb } as React.CSSProperties}
                  >
                    <span className="lnw-need-head">
                      <Avatar id={id} name={bot?.name ?? "Space bot"} size={24} />
                      <strong>{bot?.name ?? "Space bot"}</strong>
                      <span className="lnw-need-kind">{approvalLabel(a)}</span>
                    </span>
                    <span className="lnw-need-text">{a.kind === "question" && a.question ? a.question : a.action_description || a.tool_name}</span>
                    <span className="lnw-need-cta">
                      Open and decide → <span className="lnw-need-age">{relativeTime(a.created_at)}</span>
                    </span>
                  </Link>
                );
              })}
            </div>
          )}
        </section>

        <section className="lnw-section" aria-labelledby="lnw-recent">
          <div className="lnw-section-head">
            <span id="lnw-recent" className="lnw-label lnw-recent-label" data-short="RECENT">
              PICK UP WHERE YOU LEFT OFF
            </span>
            <Link className="lnw-link" href={`/p/${product.slug}/sessions`}>
              All sessions →
            </Link>
          </div>
          {recent.length === 0 ? (
            <div className="lnw-empty">No chats yet. Ask the crew above to start one.</div>
          ) : (
            <div className="lnw-recent">
              {recent.map((t) => {
                const id = threadBotId(t);
                const bot = id ? botsById.get(id) : undefined;
                const waiting = t.session_id ? approvals.some((a) => a.session_id === t.session_id) : false;
                return (
                  <Link
                    key={t.id}
                    className="lnw-recent-row"
                    href={id ? botChatHref(product.slug, id, t.id) : `/p/${product.slug}/threads/${encodeURIComponent(t.id)}`}
                  >
                    <Avatar id={id} name={bot?.name ?? t.title} size={28} />
                    <span className="lnw-recent-text">
                      <strong>{t.title ?? "Untitled chat"}</strong>
                      <span>
                        {bot?.name ?? "Chat"} · {waiting ? "Waiting on you" : relativeTime(t.updated_at)}
                      </span>
                    </span>
                    <span className="lnw-recent-go" aria-hidden="true">
                      <Icon d="M4 9h10M10 5l4 4-4 4" />
                    </span>
                  </Link>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
