"use client";

// What the frame knows: the person, their Spaces, the active Space's bots, projects and sessions,
// and what is waiting on them. Panels read it with useShell().

import { getSpaceDefaultLanguage } from "@/lib/space-language";
import { currentLocale, resolveLocale } from "@/lib/i18n/translator";
import { defaultLocaleCookie } from "@/lib/user-locale";
import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  ensureSpaceBot, getActiveRun, getInterruptedRun, getMe, getShellManifest, listAllApprovals, listMySpaces, listProjects, listThreads,
  type PendingApprovalWithSpace, type ProductUserMe, type Project, type SessionCredentials, type ShellManifest, type SpaceSummary, type ThreadSummary,
} from "@/lib/api";
import { listSharedProjects, type SharedInvitation, type SharedProject } from "@/lib/api/shared-projects";
import { useActiveSpace } from "@/lib/active-space-context";
import { useProductAuth, useSessionCredentials } from "@/lib/auth-provider";
import { subscribeToBotListChanges } from "@/lib/bot-list-events";
import { foldLiveRun, subscribeLiveRun, type LiveRunState } from "@/lib/live-run-bus";
import { getSpacePlan, type SpacePlanResponse } from "@/lib/plan-api";
import { useProduct } from "@/lib/product-context";
import { describeSpacesLoadFailure, isRefusedSignIn } from "@/lib/spaces-load-error";

export interface ShellData {
  slug: string;
  /** The product root; only account-level calls use it. */
  rootId: string;
  spaceId: string;
  session: SessionCredentials;
  me: ProductUserMe | null;
  /** First name for greetings, or "there". */
  firstName: string;
  manifest: ShellManifest | null;
  spaces: SpaceSummary[];
  space: SpaceSummary | null;
  switchSpace: (id: string) => void;
  reloadSpaces: () => void;
  plan: SpacePlanResponse | null;
  /** All bots but the Space bot, newest activity first. */
  bots: Project[];
  spaceBot: Project | null;
  botById: (id: string | null | undefined) => Project | undefined;
  projects: SharedProject[];
  invitations: SharedInvitation[];
  reloadProjects: () => void;
  /** Every session (thread) of this person in the Space, newest first. */
  threads: ThreadSummary[];
  threadsReady: boolean;
  reloadThreads: () => void;
  approvals: PendingApprovalWithSpace[];
  reloadApprovals: () => void;
  liveRuns: Record<string, LiveRunState>;
  /** The address below the product root, e.g. "/approvals". */
  route: string;
  /** Builds a link from an address below the product root. */
  href: (path: string) => string;
  go: (path: string) => void;
}

/** Exported so a hook that reads it can be driven in a test. */
export const Context = React.createContext<ShellData | null>(null);
export function useShell(): ShellData {
  const value = React.useContext(Context);
  if (!value) throw new Error("useShell needs ShellData");
  return value;
}

export type ShellGate =
  | { state: "loading" }
  | { state: "signed-out" }
  | { state: "error"; detail: string; reference?: string | undefined; retry: () => void }
  | { state: "ready" };

// A link from an approval email, kept through sign-in. Only that one shape of address is remembered.
const LINK = "naelao.after-login";
const APPROVAL_LINK = /^\/approvals\/[\w-]+$/;
const rememberLink = (route: string) => { try { if (APPROVAL_LINK.test(route)) sessionStorage.setItem(LINK, route); } catch { /* no storage: they land on the home page */ } };
const takeLink = () => { try { const route = sessionStorage.getItem(LINK); sessionStorage.removeItem(LINK); return route && APPROVAL_LINK.test(route) ? route : null; } catch { return null; } };

export function ShellDataProvider({ children }: { children: (gate: ShellGate) => React.ReactNode }) {
  const product = useProduct();
  const router = useRouter();
  const pathname = usePathname();
  const { isHydrated, isAuthenticated, forgetSession } = useProductAuth();
  const session = useSessionCredentials();
  const { activeSpaceId, setActiveSpace, setSupportContact, isHydrated: spaceHydrated, setMemberSpaceIds } = useActiveSpace();
  const prefix = `/p/${product.slug}`;
  const single = process.env.NEXT_PUBLIC_DEFAULT_PRODUCT_SLUG === product.slug;
  const route = (pathname ?? "/").replace(prefix, "") || "/";
  const href = React.useCallback((path: string) => `${single ? "" : prefix}/${path.replace(/^\/+/, "")}`, [single, prefix]);
  const go = React.useCallback((path: string) => router.push(href(path)), [router, href]);

  const [spaces, setSpaces] = React.useState<SpaceSummary[] | null>(null);
  const [failure, setFailure] = React.useState<ReturnType<typeof describeSpacesLoadFailure> | null>(null);
  const [spacesTurn, setSpacesTurn] = React.useState(0);
  const [me, setMe] = React.useState<ProductUserMe | null>(null);

  React.useEffect(() => {
    if (isHydrated && !isAuthenticated) { rememberLink(route); router.replace(href("login")); }
    else if (isHydrated) { const wanted = takeLink(); if (wanted && wanted !== route) router.replace(href(wanted)); }
  }, [isHydrated, isAuthenticated, route, href, router]);

  React.useEffect(() => {
    if (!session) return;
    let stale = false;
    setFailure(null);
    listMySpaces(product.space_id, session)
      .then((items) => { if (!stale) { setSpaces(items); setMemberSpaceIds(items.map((item) => item.id)); } })
      .catch((cause: unknown) => {
        if (stale) return;
        // The redirect to sign-in follows; offering "Try again" here could never succeed.
        if (isRefusedSignIn(cause)) { forgetSession(); return; }
        setMemberSpaceIds(null);
        setFailure(describeSpacesLoadFailure(cause));
      });
    getMe(product.space_id, session).then((next) => { if (!stale) setMe(next); }).catch(() => {});
    return () => { stale = true; };
  }, [session, product.space_id, spacesTurn, setMemberSpaceIds, forgetSession]);

  const space = spaces?.find((item) => item.id === activeSpaceId) ?? null;
  const onSpacePicker = route.startsWith("/spaces");
  React.useEffect(() => {
    if (!spaceHydrated || !spaces || failure || space) return;
    // A Space in an error state stays reachable so its owner can retry setting it up.
    const first = spaces.find((item) => item.space_status === "active") ?? spaces.find((item) => item.space_status === "error");
    if (first) setActiveSpace(first.id, first.name);
    else if (!onSpacePicker) router.replace(href("spaces"));
  }, [spaceHydrated, spaces, failure, space, setActiveSpace, onSpacePicker, router, href]);

  const spaceId = space?.id ?? null;
  // D22.M6.1: someone who has not chosen a language starts in the Space's default.
  React.useEffect(() => {
    if (!spaceId || !session) return;
    let stale = false;
    getSpaceDefaultLanguage(spaceId, session).then(({ default_language }) => {
      const cookie = stale ? null : defaultLocaleCookie(default_language, document.cookie, window.location.protocol === "https:");
      if (!cookie) return;
      document.cookie = cookie;
      if (resolveLocale(default_language) !== currentLocale()) window.location.reload();
    }).catch(() => {});
    return () => { stale = true; };
  }, [spaceId, session]);
  const [manifest, setManifest] = React.useState<ShellManifest | null>(null);
  const [plan, setPlan] = React.useState<SpacePlanResponse | null>(null);
  const [allBots, setAllBots] = React.useState<Project[]>([]);
  const [spaceBot, setSpaceBot] = React.useState<Project | null>(null);
  const [threads, setThreads] = React.useState<ThreadSummary[] | null>(null);
  const [shared, setShared] = React.useState<{ data: SharedProject[]; invitations: SharedInvitation[] }>({ data: [], invitations: [] });
  const [turn, setTurn] = React.useState({ threads: 0, projects: 0, approvals: 0 });
  const bump = React.useCallback((what: "threads" | "projects" | "approvals") => setTurn((now) => ({ ...now, [what]: now[what] + 1 })), []);

  // Another Space: nothing of the last one may stay on screen.
  React.useEffect(() => {
    setManifest(null); setPlan(null); setAllBots([]); setSpaceBot(null); setThreads(null); setShared({ data: [], invitations: [] }); setSupportContact(null);
    if (!spaceId || !session) return;
    let stale = false;
    getShellManifest(spaceId, session).then((next) => { if (!stale) { setManifest(next); setSupportContact(next.legal?.support_contact ?? null); } }).catch(() => {});
    getSpacePlan(spaceId, session).then((next) => { if (!stale) setPlan(next); }).catch(() => {});
    ensureSpaceBot(spaceId, session).then((next) => { if (!stale) setSpaceBot(next); }).catch(() => {});
    return () => { stale = true; };
  }, [spaceId, session, setSupportContact]);

  React.useEffect(() => {
    if (!spaceId || !session) return;
    let request = 0;
    // Bots in a part of the Space count too; without that list the Space's own bots still show.
    const refresh = () => { const mine = ++request; listProjects(spaceId, session, { includeSubspaces: true }).catch((cause) => { if (mine === request) return listProjects(spaceId, session); throw cause; }).then((items) => { if (mine === request) setAllBots(items); }).catch(() => {}); };
    const stop = subscribeToBotListChanges(spaceId, session.endUserId, ({ avatar, created }) => {
      if (created) setAllBots((now) => now.some((bot) => bot.id === created.id) ? now : [...now, created]);
      if (avatar) setAllBots((now) => now.map((bot) => bot.id === avatar.botId ? { ...bot, avatar_key: avatar.key } : bot));
      refresh();
    });
    refresh();
    return () => { request = -1; stop(); };
  }, [spaceId, session]);

  React.useEffect(() => {
    if (!spaceId || !session) return;
    let stale = false;
    listThreads(spaceId, session)
      .then((items) => { if (!stale) setThreads(items.filter((item) => !item.parent_thread_id && item.thread_kind !== "private").sort((a, b) => b.updated_at.localeCompare(a.updated_at))); })
      .catch(() => { if (!stale) setThreads((now) => now ?? []); });
    return () => { stale = true; };
  }, [spaceId, session, turn.threads]);

  React.useEffect(() => {
    if (!spaceId || !session) return;
    let stale = false;
    listSharedProjects(spaceId, session).then((next) => { if (!stale) setShared({ data: next.data, invitations: next.invitations ?? [] }); }).catch(() => {});
    return () => { stale = true; };
  }, [spaceId, session, turn.projects]);

  // A paused action is invisible otherwise, so every Space is checked, not only the open one.
  const [approvals, setApprovals] = React.useState<PendingApprovalWithSpace[]>([]);
  React.useEffect(() => {
    if (!session || !spaces) return;
    let stale = false;
    const refresh = () => { listAllApprovals(product.space_id, product.product_name, spaces, session).then((next) => { if (!stale) setApprovals(next); }).catch(() => {}); };
    refresh();
    const timer = window.setInterval(refresh, 30_000);
    return () => { stale = true; window.clearInterval(timer); };
  }, [session, spaces, product.space_id, product.product_name, turn.approvals]);

  const [liveRuns, setLiveRuns] = React.useState<Record<string, LiveRunState>>({});
  React.useEffect(() => subscribeLiveRun((snapshot) => setLiveRuns((now) => {
    const before = now[snapshot.botId];
    const next = foldLiveRun(before, snapshot);
    if (before && before.running === next.running && before.steps.join("\n") === next.steps.join("\n")) return now;
    return { ...now, [snapshot.botId]: next };
  })), []);
  React.useEffect(() => {
    const onSession = (event: Event) => {
      const detail = (event as CustomEvent<{ spaceId?: string }>).detail;
      if (!detail?.spaceId || detail.spaceId === spaceId) bump("threads");
    };
    window.addEventListener("naelao:session-created", onSession);
    return () => window.removeEventListener("naelao:session-created", onSession);
  }, [spaceId, bump]);

  const switchSpace = React.useCallback((id: string) => {
    setActiveSpace(id, spaces?.find((item) => item.id === id)?.name ?? null);
    go("new");
  }, [setActiveSpace, spaces, go]);
  const reloadSpaces = React.useCallback(() => setSpacesTurn((now) => now + 1), []);

  const value = React.useMemo<ShellData | null>(() => {
    if (!session || !spaces) return null;
    // A member of a shared Space has their own bot in the Space bot's place.
    const bots = allBots.filter((bot) => bot.role !== "space" && bot.id !== spaceBot?.id).sort((a, b) => (b.last_activity_at ?? b.created_at).localeCompare(a.last_activity_at ?? a.created_at));
    const name = (me?.display_name ?? "").trim();
    return {
      slug: product.slug, rootId: product.space_id, spaceId: spaceId ?? "", session, me, firstName: name.split(/\s+/)[0] || "there", manifest, spaces, space, switchSpace, reloadSpaces, plan,
      bots, spaceBot, botById: (id) => id ? (spaceBot?.id === id ? spaceBot : allBots.find((bot) => bot.id === id)) : undefined,
      projects: shared.data, invitations: shared.invitations, reloadProjects: () => bump("projects"),
      threads: threads ?? [], threadsReady: threads !== null, reloadThreads: () => bump("threads"),
      approvals, reloadApprovals: () => bump("approvals"), liveRuns, route, href, go,
    };
  }, [session, spaces, allBots, me, product, spaceId, manifest, space, switchSpace, reloadSpaces, plan, spaceBot, shared, threads, approvals, liveRuns, route, href, go, bump]);

  const gate: ShellGate = failure ? { state: "error", detail: failure.detail, reference: failure.reference ?? undefined, retry: () => { setFailure(null); reloadSpaces(); } }
    : isHydrated && !isAuthenticated ? { state: "signed-out" }
      : !value || !spaceHydrated || (!space && !(onSpacePicker && spaces)) ? { state: "loading" } : { state: "ready" };
  if (gate.state !== "ready" || !value) return <>{children(gate)}</>;
  return <Context.Provider value={value}>{children(gate)}</Context.Provider>;
}

export type ThreadState = "running" | "done" | "failed" | "you" | "empty";
const known = new Map<string, { at: number; state: ThreadState }>();
const RUNNING_RECHECK_MS = 5_000;

/** The ring beside each listed session. Asks the server only for the ones on screen, at most once a minute each. */
export function useThreadStates(threads: ThreadSummary[]): (thread: ThreadSummary) => ThreadState {
  const { spaceId, session, approvals, liveRuns } = useShell();
  const [, redraw] = React.useReducer((n: number) => n + 1, 0);
  const running = Object.values(liveRuns).filter((run) => run.running).length;
  const ids = threads.map((thread) => thread.session_id).filter(Boolean).join(",");
  // A run can end with no chat open to say so, so a session shown as running is asked again until it is not.
  const busy = threads.some((thread) => known.get(thread.session_id ?? "")?.state === "running");
  const [turn, again] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => {
    if (!busy) return;
    const timer = window.setInterval(again, RUNNING_RECHECK_MS);
    return () => window.clearInterval(timer);
  }, [busy]);
  React.useEffect(() => {
    let stale = false;
    for (const id of ids ? ids.split(",") : []) {
      const seen = known.get(id);
      if (seen && Date.now() - seen.at < 60_000 && seen.state !== "running") continue;
      known.set(id, { at: Date.now(), state: seen?.state ?? "done" });
      void Promise.all([getActiveRun(spaceId, id, session), getInterruptedRun(spaceId, id, session).catch(() => null)]).then(([active, broken]) => {
        known.set(id, { at: Date.now(), state: active.active ? "running" : broken && broken.failure_kind !== "user_cancelled" ? "failed" : "done" });
        if (!stale) redraw();
      }).catch(() => {});
    }
    return () => { stale = true; };
  }, [ids, spaceId, session, running, turn]);
  return React.useCallback((thread) => {
    if (!thread.session_id) return "empty";
    if (approvals.some((item) => item.session_id === thread.session_id)) return "you";
    // The open chat knows its own run at once; the cached answer may be from before it started.
    if (Object.values(liveRuns).some((run) => run.running && run.threadId === thread.id)) return "running";
    return known.get(thread.session_id)?.state ?? "done";
  }, [approvals, liveRuns]);
}
