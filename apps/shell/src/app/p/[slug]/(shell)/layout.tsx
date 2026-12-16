"use client";
import { resolveOrigamiDropKey } from "@naelao/types";

// The manifest-driven Product Shell chrome (sidebar + top bar), reused by every view under
// /p/[slug]/(shell)/*. Shell v1 scope (per the phased plan): core views (Home, Spaces, Assistant,
// Projects, Agents, Knowledge, Settings) + Workflows. Marketplace/Analytics/Explore are deferred.
//
// Nav item set is fixed (matches the launchpad-6 mockup) and filtered by the manifest's
// `hidden_core_items` — NOT driven by `ui.sidebar_items`, which is the BUILDER dashboard's own
// operator-shell config (Revenue/Orders/Customers/...), a structurally different surface (see
// CLAUDE.md item #30, Phase 6 scope correction).

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Toast, useToast, useTheme } from "@naelao/ui";
import { NaelaoLoadingSplash } from "@naelao/ui";
import { describeSpacesLoadFailure } from "@/lib/spaces-load-error";
import { subscribeToBotListChanges } from "@/lib/bot-list-events";
import { createSpaceFetcher, sessionRequestInit } from "@/lib/space-fetch";
import { LiveSidebar, type LiveNavEntry } from "@/components/live/LiveSidebar";
import { CommandPalette, type PaletteItem } from "@/components/live/CommandPalette";
import { MobileTabBar, MobileTopBar, useIsMobile } from "@/components/live/MobileChrome";
import { useProduct } from "@/lib/product-context";
import { useProductAuth } from "@/lib/auth-provider";
import { ActiveSpaceProvider, useActiveSpace } from "@/lib/active-space-context";
import { PresentationProfileProvider } from "@/lib/presentation-profile";
import { botChatHref, botHref } from "@/lib/bot-routes";
import { foldLiveRun, type LiveRunState, subscribeLiveRun } from "@/lib/live-run-bus";
import {
  apiUrlFor,
  getMe,
  listMySpaces,
  listAllApprovals,
  type ShellManifest,
  type ProductUserMe,
  type Project,
  type ThreadSummary,
  type SpaceSummary,
} from "@/lib/api";

// No "Home" entry: starting a conversation is what the "new session" button does, and having
// both a button and a nav item pointing at the same surface just made the sidebar ambiguous.
//
// "Dashboard" (formerly "Assistant") is a merged space dashboard + assistant dashboard for
// whichever space is currently active — it's the first thing worth seeing, so it leads the list,
// ahead of Discover.
/** How many recent conversations the left sidebar keeps. The sidebar collapses past its own
 *  "show more" threshold anyway, so this is the pool that list draws from — five was small enough
 *  that a couple of days' work pushed a conversation out of reach without ever going to /sessions. */
const SIDEBAR_RECENT_SESSIONS = 15;
const SIDEBAR_RECENT_PROJECT_THREADS = 15;

// Live plan UI (docs/research/live-plan-ui-plan.md): the sidebar holds the everyday places and the
// bots; every other workspace page moved into the ⌘K palette so the sidebar stays short.
// Discover (/discover) holds extensions, Spaces, templates, micro-apps, benchmarks, bots and workers;
// the old /extensions, /spaces and /agents routes forward to its tabs.
const LIVE_PRIMARY_NAV: LiveNavEntry[] = [
  { key: "dashboard", icon: "grid", label: "Dashboard" },
  { key: "bots", icon: "bot", label: "Bots" },
  { key: "approvals", icon: "check", label: "Approvals" },
  { key: "sessions", icon: "chat", label: "Sessions" },
  { key: "discover", icon: "compass", label: "Discover" },
];

const LIVE_WORKSPACE: Array<{
  key: string;
  label: string;
  icon: NonNullable<PaletteItem["icon"]>;
}> = [
  { key: "knowledge", label: "Knowledge", icon: "book" },
  { key: "connectors", label: "Apps", icon: "plug" },
  { key: "workflows", label: "Workflows", icon: "flow" },
  { key: "files", label: "Files", icon: "folder" },
  { key: "spaces", label: "Spaces", icon: "spaces" },
  { key: "analytics", label: "Analytics", icon: "chart" },
  { key: "usage", label: "Usage", icon: "gauge" },
  { key: "notifications", label: "Activity", icon: "bell" },
  { key: "plan", label: "Plan", icon: "card" },
  { key: "settings", label: "Settings", icon: "gear" },
];

/** Page titles for the phone top bar. */
const LIVE_TITLES: Record<string, string> = {
  dashboard: "Dashboard",
  bots: "Bots",
  approvals: "Approvals",
  sessions: "Sessions",
  discover: "Discover",
  threads: "Sessions",
  projects: "Bots",
  new: "New session",
  ...Object.fromEntries(LIVE_WORKSPACE.map((item) => [item.key, item.label])),
};

export default function ShellLayout({ children }: { children: React.ReactNode }) {
  const product = useProduct();
  const { session, isHydrated: authHydrated } = useProductAuth();
  const creds = session ? { sessionToken: session.session_token, endUserId: session.end_user_id } : null;
  return (
    <ActiveSpaceProvider productSpaceId={product.space_id} session={creds} authHydrated={authHydrated}>
      <PresentationProfileProvider><ShellLayoutInner>{children}</ShellLayoutInner></PresentationProfileProvider>
    </ActiveSpaceProvider>
  );
}

function ShellLayoutInner({ children }: { children: React.ReactNode }) {
  const product = useProduct();
  const { activeSpaceId, setActiveSpace, setSupportContact, isHydrated: activeSpaceHydrated } = useActiveSpace();
  const { session, isHydrated, isAuthenticated } = useProductAuth();
  const router = useRouter();
  const pathname = usePathname();
  // Single-product mode (NEXT_PUBLIC_DEFAULT_PRODUCT_SLUG) serves the product at "/", so the browser
  // pathname has no /p/<slug> prefix. Compare on the route below the prefix so both forms match.
  const route = (pathname ?? "/").replace(`/p/${product.slug}`, "") || "/";
  const searchParams = useSearchParams();
  // Without a usable Space the person can still browse and create Spaces on Discover.
  const discoverTab = searchParams?.get("tab") ?? "";
  const onSpacePicker = route === "/spaces" || (route === "/discover" && (discoverTab === "spaces" || discoverTab === "space-templates" || discoverTab === "templates"));
  const { toast, show } = useToast();
  useTheme();

  const [manifest, setManifest] = React.useState<ShellManifest | null>(null);
  const [me, setMe] = React.useState<ProductUserMe | null>(null);
  const [botList, setBotList] = React.useState<{ spaceId: string; viewerId: string; items: Project[] } | null>(null);
  // "Sessions" in the sidebar are this person's Space bot threads (the Space bot replaced the
  // projectless Space Assistant); other projects' threads stay under "Project threads".
  const [sessions, setSessions] = React.useState<ThreadSummary[]>([]);
  const [spaceBotId, setSpaceBotId] = React.useState<string | null>(null);
  const [projectThreads, setProjectThreads] = React.useState<ThreadSummary[]>([]);
  const [spaces, setSpaces] = React.useState<SpaceSummary[]>([]);
  const [spacesLoaded, setSpacesLoaded] = React.useState(false);
  const [spacesError, setSpacesError] = React.useState<ReturnType<typeof describeSpacesLoadFailure> | null>(null);
  const [spacesRetry, setSpacesRetry] = React.useState(0);
  const canListBots = spacesLoaded && !spacesError && spaces.some((space) => space.id === activeSpaceId);
  const projects = canListBots && botList && botList.spaceId === activeSpaceId && botList.viewerId === session?.end_user_id ? botList.items : [];
  // How many actions an agent has paused on, waiting for this person. A parked action is
  // invisible otherwise — the agent carries on with the rest of the task, which is exactly what
  // makes it easy to miss that something needs a decision.
  const [pendingApprovals, setPendingApprovals] = React.useState(0);
  const [switcherOpen, setSwitcherOpen] = React.useState(false);
  const [paletteOpen, setPaletteOpen] = React.useState(false);
  const isMobile = useIsMobile();
  React.useEffect(() => {
    setPaletteOpen(false);
  }, [pathname]);
  // ⌘K / Ctrl+K opens the command palette from anywhere in the Shell.
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // Below the mockup's 900px breakpoint the left sidebar is an off-canvas drawer. The thread
  // header owns its hamburger on small screens; keeping the control beside the conversation title
  // avoids spending a second full-width row on a mobile-only shell header.
  const [mobileNavOpen, setMobileNavOpen] = React.useState(false);
  React.useEffect(() => { setMobileNavOpen(false); }, [pathname]);
  // Escape closes the drawer (the backdrop tap and route change already do).
  React.useEffect(() => {
    if (!mobileNavOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setMobileNavOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mobileNavOpen]);
  React.useEffect(() => {
    const toggle = () => setMobileNavOpen((current) => !current);
    window.addEventListener("naelao:toggle-mobile-nav", toggle);
    return () => window.removeEventListener("naelao:toggle-mobile-nav", toggle);
  }, []);
  // The workspace opens with the global navigation collapsed so the active canvas gets the
  // attention. Keep the choice per product, while preserving the compact default for new users.
  const sidebarKey = `naelao-sidebar-collapsed:${product.slug}`;
  // Live plan UI boards open with the full sidebar; the icon rail is a choice the person makes.
  const [sidebarCollapsed, setSidebarCollapsed] = React.useState(false);
  React.useEffect(() => {
    const stored = window.localStorage.getItem(sidebarKey);
    if (stored !== null) setSidebarCollapsed(stored !== "0");
  }, [sidebarKey]);
  const toggleSidebar = React.useCallback(() => {
    setSidebarCollapsed((current) => {
      const next = !current;
      window.localStorage.setItem(sidebarKey, next ? "1" : "0");
      return next;
    });
  }, [sidebarKey]);
  // Cookie consent: shown only when the product's cookiePolicy is "third_party" and the user
  // hasn't already accepted in this browser. localStorage key is per-product-slug so accepting
  // on one product doesn't silently grant consent for another.
  const CONSENT_KEY = `naelao-cookie-consent:${product.slug}`;
  const [cookieConsentPending, setCookieConsentPending] = React.useState(false);
  React.useEffect(() => {
    if (manifest?.legal.cookie_policy === "third_party") {
      setCookieConsentPending(typeof localStorage !== "undefined" && !localStorage.getItem(CONSENT_KEY));
    }
  }, [manifest?.legal.cookie_policy, CONSENT_KEY]);
  function acceptCookies() {
    if (typeof localStorage !== "undefined") localStorage.setItem(CONSENT_KEY, "1");
    setCookieConsentPending(false);
  }

  React.useEffect(() => {
    if (isHydrated && !isAuthenticated) {
      router.replace(`/p/${product.slug}/login`);
    }
  }, [isHydrated, isAuthenticated, product.slug, router]);

  const creds = session ? { sessionToken: session.session_token, endUserId: session.end_user_id } : null;
  // D02.W6 / D-045: every Space-keyed shell effect goes through one fetcher. Switching the active
  // Space aborts the previous Space's requests and drops late responses, so no stale data renders.
  const spaceFetcher = React.useMemo(() => createSpaceFetcher(), []);

  // Launchpad is the product identity; conversations belong to a user's Space.
  React.useEffect(() => {
    if (!session) return;
    let cancelled = false;
    setSpacesLoaded(false);
    setSpacesError(null);
    listMySpaces(product.space_id, { sessionToken: session.session_token, endUserId: session.end_user_id })
      .then((items) => { if (!cancelled) { setSpaces(items); setSpacesLoaded(true); } })
      .catch((cause: unknown) => { if (!cancelled) { setSpacesError(describeSpacesLoadFailure(cause)); setSpacesLoaded(true); } });
    return () => { cancelled = true; };
  }, [session?.session_token, session?.end_user_id, product.space_id, spacesRetry]);

  React.useEffect(() => {
    if (!activeSpaceHydrated || !spacesLoaded || spacesError) return;
    if (spaces.some((space) => space.id === activeSpaceId)) return;
    // Keep failed Spaces reachable so an owner can open the Dashboard's saved-intent retry
    // control even when every Space is currently in an error state.
    const first = spaces.find((space) => space.space_status === "active")
      ?? spaces.find((space) => space.space_status === "error");
    if (first) setActiveSpace(first.id, first.name);
    else if (!onSpacePicker) {
      const section = route.split("/").filter(Boolean)[0] ?? "";
      router.replace(`/p/${product.slug}/discover?tab=spaces${section ? `&needs_space=${encodeURIComponent(section)}` : ""}`);
    }
  }, [activeSpaceHydrated, spacesLoaded, spacesError, spaces, activeSpaceId, setActiveSpace, route, onSpacePicker, product.slug, router]);

  // Every data call below reads `activeSpaceId` (the selected Space,
  // or the product root by default) — NOT `product.space_id` directly. Previously these were all
  // pinned to the product root regardless of the switcher, so switching a space let you
  // access it (via /spaces/:id) but never actually work inside it.
  React.useEffect(() => {
    if (!creds) return;
    setManifest(null);
    setSupportContact(null);
    // …with one deliberate exception: `me` is the PERSON, not the workspace. A ProductUserDO is
    // one instance per (root Space × endUserId), so profile lookup stays on the product root.
    getMe(product.space_id, creds).then(setMe).catch(() => {});
    if (!spacesLoaded || spacesError || !spaces.some((space) => space.id === activeSpaceId)) return;
    spaceFetcher.activate(activeSpaceId);
    void spaceFetcher.request<ShellManifest>(activeSpaceId, apiUrlFor(creds, `/v1/spaces/${activeSpaceId}/shell/manifest`), undefined, sessionRequestInit(creds))
      .then((result) => {
        if (result.kind === "ok") {
          setManifest(result.data);
          setSupportContact(result.data.legal?.support_contact ?? null);
        } else if (result.kind === "error") {
          show("Couldn't load workspace");
        }
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, activeSpaceId, product.space_id, product.slug, spacesLoaded, spacesError, spaces, spaceFetcher]);

  React.useEffect(() => {
    if (!session || !canListBots) return;
    const viewerId = session.end_user_id;
    const sidebarCreds = { sessionToken: session.session_token, endUserId: viewerId };
    let request = 0;
    let disposed = false;
    const refresh = () => {
      const revision = ++request;
      spaceFetcher.activate(activeSpaceId);
      void spaceFetcher.request<{ data: Project[]; count: number }>(activeSpaceId,
        apiUrlFor(sidebarCreds, `/v1/spaces/${activeSpaceId}/projects`), undefined, sessionRequestInit(sidebarCreds))
        .then((result) => {
          if (result.kind === "ok" && !disposed && revision === request) setBotList({ spaceId: activeSpaceId, viewerId, items: result.data.data });
        });
    };
    const unsubscribe = subscribeToBotListChanges(activeSpaceId, viewerId, ({ avatar, created }) => {
      if (created) setBotList((current) => {
        const items = current?.spaceId === activeSpaceId && current.viewerId === viewerId ? current.items : [];
        if (items.some((bot) => bot.id === created.id)) return current;
        return { spaceId: activeSpaceId, viewerId, items: [...items, created] };
      });
      if (avatar) setBotList((current) =>
        current?.spaceId === activeSpaceId && current.viewerId === viewerId
          ? { ...current, items: current.items.map((bot) => bot.id === avatar.botId ? { ...bot, avatar_key: avatar.key } : bot) }
          : current,
      );
      refresh();
    });
    refresh();
    return () => { disposed = true; unsubscribe(); };
  }, [session, activeSpaceId, canListBots, spaceFetcher]);


  // Keep both recent conversation groups live while the shell stays mounted. Ignore late results
  // from a Space after switching; clear the prior Space's sidebar data as the new requests start.
  React.useEffect(() => {
    if (!session || !spacesLoaded || spacesError || !spaces.some((space) => space.id === activeSpaceId)) return;
    let cancelled = false;
    setSessions([]);
    setSpaceBotId(null);
    setProjectThreads([]);
    const sidebarCreds = { sessionToken: session.session_token, endUserId: session.end_user_id };
    const refresh = () => {
      spaceFetcher.activate(activeSpaceId);
      void spaceFetcher.request<Project>(activeSpaceId, apiUrlFor(sidebarCreds, `/v1/spaces/${activeSpaceId}/space-bot`),
        undefined, sessionRequestInit(sidebarCreds, { method: "POST", body: "{}" }))
        .then(async (botResult) => {
          if (cancelled || botResult.kind !== "ok") return;
          const bot = botResult.data;
          setSpaceBotId(bot.id);
          const threads = await spaceFetcher.request<{ data: ThreadSummary[]; count: number }>(activeSpaceId,
            apiUrlFor(sidebarCreds, `/v1/spaces/${activeSpaceId}/threads?project_id=${encodeURIComponent(bot.id)}`), undefined, sessionRequestInit(sidebarCreds));
          if (!cancelled && threads.kind === "ok") {
            setSessions([...threads.data.data].filter((t) => !t.parent_thread_id).sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, SIDEBAR_RECENT_SESSIONS + 1));
          }
        });
      void spaceFetcher.request<{ data: ThreadSummary[]; count: number }>(activeSpaceId,
        apiUrlFor(sidebarCreds, `/v1/spaces/${activeSpaceId}/threads`), undefined, sessionRequestInit(sidebarCreds))
        .then((result) => { if (!cancelled && result.kind === "ok") setProjectThreads(result.data.data); });
    };
    refresh();
    const onSessionCreated = (event: Event) => {
      const detail = (event as CustomEvent<{ spaceId?: string }>).detail;
      if (!detail?.spaceId || detail.spaceId === activeSpaceId) refresh();
    };
    window.addEventListener("naelao:session-created", onSessionCreated);
    return () => { cancelled = true; window.removeEventListener("naelao:session-created", onSessionCreated); };
  }, [activeSpaceId, session?.session_token, session?.end_user_id, spacesLoaded, spacesError, spaces, spaceFetcher]);

  // Approvals are scoped to a Space (HITLApprovalDO is addressed `hitl:{spaceId}`), so check the
  // root and each Space in the switcher rather than only the currently selected one. An approval
  // parked under a Space you aren't currently
  // viewing was completely invisible: no badge, nothing on the Approvals page, no way to find it
  // short of switching to every space one at a time and hoping. Now checked across every
  // Space the person belongs to, once the list has loaded — not just the active one.
  // Separate effect from the one above (rather than folded into it) because it genuinely needs
  // `spaces` to be populated first, not just kicked off in parallel with it.
  React.useEffect(() => {
    if (!creds || !spacesLoaded) return;
    const productName = manifest?.space_name ?? product.product_name;
    const refresh = () => {
      listAllApprovals(product.space_id, productName, spaces, creds)
        .then((a) => setPendingApprovals(a.length))
        .catch(() => {});
    };
    refresh();
    // A new approval can open mid-conversation, or from a background/scheduled run entirely
    // outside this session — a light periodic re-check is what makes either visible without a
    // manual reload.
    const approvalPoll = window.setInterval(refresh, 30_000);
    return () => window.clearInterval(approvalPoll);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, spacesLoaded, spaces, product.space_id, product.product_name, manifest?.space_name]);

  // "New session" doesn't create anything — /new IS the new-session surface, and a session is
  // only minted on a real first message (lazy creation). Navigating there is the whole action.
  function handleNewSession() {
    router.push(`/p/${product.slug}/new`);
  }

  // Live plan UI (LP3): steps of each bot's open run, published by the chat.
  // Hooks stay above the loading return below (Rules of Hooks).
  const [liveRuns, setLiveRuns] = React.useState<Record<string, LiveRunState>>({});
  React.useEffect(
    () =>
      subscribeLiveRun((snapshot) =>
        setLiveRuns((current) => {
          const previous = current[snapshot.botId];
          const next = foldLiveRun(previous, snapshot);
          if (
            previous &&
            previous.running === next.running &&
            previous.steps.join("\n") === next.steps.join("\n")
          )
            return current;
          return { ...current, [snapshot.botId]: next };
        }),
      ),
    [],
  );

  if (!isHydrated || !isAuthenticated || !activeSpaceHydrated || !spacesLoaded) {
    return <NaelaoLoadingSplash />;
  }

  if (spacesError) return (
    <main style={{ minHeight: "100svh", background: "#fafaf7", color: "#17181c", display: "grid", placeItems: "center", padding: 24 }}>
      <section role="alert" style={{ maxWidth: 420, width: "100%" }}>
        <h1 style={{ margin: 0 }}>Could not load your Spaces</h1>
        <p style={{ margin: "12px 0", lineHeight: 1.5 }}>{spacesError.detail}</p>
        {spacesError.reference && <p style={{ overflowWrap: "anywhere" }}>Support reference: {spacesError.reference}</p>}
        <button
          type="button"
          onClick={() => { setSpacesLoaded(false); setSpacesRetry((current) => current + 1); }}
          style={{ background: "#2f55e8", color: "#fff", border: "1px solid #2f55e8", borderRadius: 12, minHeight: 44, padding: "0 18px", cursor: "pointer" }}
        >
          Try again
        </button>
      </section>
    </main>
  );
  const selectedSpaceAvailable = spaces.some((space) => space.id === activeSpaceId);
  if (!selectedSpaceAvailable && !onSpacePicker) {
    return <div style={{ padding: 24 }}>Opening your Spaces…</div>;
  }

  const hidden = new Set(manifest?.ui.hidden_core_items ?? []);
  const liveNav: LiveNavEntry[] = LIVE_PRIMARY_NAV.filter(
    (item) => !hidden.has(item.key)
  ).map((item) =>
    item.key === "approvals" && pendingApprovals > 0
      ? { ...item, badge: pendingApprovals }
      : item
  );
  const rawKey = route.split("/").filter(Boolean)[0] ?? "new";
  // Project pages light up Bots, which is their entry point now that Projects has no nav item;
  // threads are listed on Sessions.
  const activeKey =
    rawKey === "projects" ? "bots" : rawKey === "threads" ? "sessions" : rawKey;
  const activeBotId =
    rawKey === "bots" || rawKey === "projects"
      ? (route.split("/").filter(Boolean)[1] ?? null)
      : null;
  const onChatRoute = /\/(chats|threads)\/[^/]+/.test(route);
  const canUseWorkspace = selectedSpaceAvailable;
  const recentProjectThreads = projectThreads
    .filter(
      (thread) =>
        Boolean(thread.project_id) &&
        thread.project_id !== spaceBotId &&
        !thread.parent_thread_id &&
        thread.thread_kind !== "private"
    )
    .sort(
      (a, b) =>
        new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()
    );
  const groupThreads = recentProjectThreads.filter(
    (thread) =>
      thread.thread_kind === "group" ||
      (thread.bot_group_members?.length ?? 0) >= 1 ||
      (thread.group_project_ids?.length ?? 0) > 1
  );

  const currentEntry =
    activeSpaceId === product.space_id
      ? {
          id: product.space_id,
          name: manifest?.space_name ?? product.product_name,
          meta: "Space bot",
        }
      : {
          id: activeSpaceId,
          name:
            spaces.find((s) => s.id === activeSpaceId)?.name ??
            manifest?.space_name ??
            "Space",
          meta: "Workspace",
        };
  const go = (key: string) => router.push(`/p/${product.slug}/${key}`);
  const collapsed = sidebarCollapsed && !isMobile;
  const sortedBots = [...projects].sort((a, b) => {
    if (a.role === "space" && b.role !== "space") return -1;
    if (b.role === "space" && a.role !== "space") return 1;
    return (b.last_activity_at ?? b.created_at).localeCompare(
      a.last_activity_at ?? a.created_at
    );
  });
  const paletteWorkspace: PaletteItem[] = LIVE_WORKSPACE.filter(
    (item) => !hidden.has(item.key)
  ).map((item) => ({
    id: `ws-${item.key}`,
    label: item.label,
    icon: item.icon,
    run: () => go(item.key),
  }));
  const paletteBots: PaletteItem[] = sortedBots.map((bot) => ({
    id: `bot-${bot.id}`,
    label: `Chat with ${bot.name}`,
    meta: bot.role === "space" ? "Space bot" : bot.description || "Bot",
    botId: bot.id,
    run: () => router.push(botHref(product.slug, bot.id)),
  }));
  const paletteRecent: PaletteItem[] = [
    ...sessions.slice(0, SIDEBAR_RECENT_SESSIONS).map((thread) => ({
      id: `s-${thread.id}`,
      label: thread.title ?? "Untitled conversation",
      meta: "Session",
      icon: "chat" as const,
      run: () => {
        if (spaceBotId)
          router.push(botChatHref(product.slug, spaceBotId, thread.id));
      },
    })),
    ...recentProjectThreads
      .slice(0, SIDEBAR_RECENT_PROJECT_THREADS)
      .map((thread) => {
        const botId =
          thread.viewer_group_bot_ids?.[0] ??
          thread.group_host_bot_id ??
          thread.project_id!;
        return {
          id: `t-${thread.id}`,
          label: thread.title ?? "Untitled thread",
          meta:
            projects.find((p) => p.id === thread.project_id)?.name ?? "Chat",
          icon: "chat" as const,
          run: () => router.push(botChatHref(product.slug, botId, thread.id)),
        };
      }),
  ];
  const paletteActions: PaletteItem[] = [
    ...(canUseWorkspace
      ? [
          {
            id: "a-new",
            label: "Start a new session",
            icon: "plus" as const,
            run: handleNewSession,
          },
        ]
      : []),
    ...(pendingApprovals > 0
      ? [
          {
            id: "a-approvals",
            label: `Review ${pendingApprovals} approval${pendingApprovals === 1 ? "" : "s"}`,
            icon: "check" as const,
            run: () => go("approvals"),
          },
        ]
      : []),
    {
      id: "a-spaces",
      label: "Switch or create a Space",
      icon: "spaces" as const,
      run: () => router.push(`/p/${product.slug}/spaces`),
    },
  ];

  return (
    <div
      id="app"
      className={["lp-app", isMobile && !onChatRoute ? "lp-has-tabbar" : ""]
        .filter(Boolean)
        .join(" ")}
    >
      <div
        className={["mobile-backdrop", mobileNavOpen ? "show" : ""]
          .filter(Boolean)
          .join(" ")}
        onClick={() => setMobileNavOpen(false)}
      />
      <LiveSidebar
        brandName="Naelao"
        activeKey={activeKey}
        nav={liveNav}
        onNavigate={go}
        {...(canUseWorkspace ? { onNewSession: handleNewSession } : {})}
        onOpenSearch={() => {
          setMobileNavOpen(false);
          setPaletteOpen(true);
        }}
        onOpenActivity={() => go("notifications")}
        activityDot={pendingApprovals > 0}
        bots={sortedBots.map((bot) => ({
          id: bot.id,
          name: bot.name,
          avatarKey: bot.role === "space" ? bot.avatar_key : resolveOrigamiDropKey(bot.id, bot.avatar_key),
          status: bot.bot_paused
            ? "Paused"
            : bot.role === "space"
              ? "Space bot"
              : bot.description || "Bot",
          tone: liveRuns[bot.id]?.running ? "working" : "idle",
          active: bot.id === activeBotId,
          ...((run) => (run?.steps.length ? { liveSteps: run.steps, liveRunning: run.running } : {}))(
            liveRuns[bot.id],
          ),
        }))}
        onOpenBot={(id) => router.push(botHref(product.slug, id))}
        onAllBots={() => go("bots")}
        groups={groupThreads.slice(0, 4).map((thread) => {
          const botId =
            thread.viewer_group_bot_ids?.[0] ??
            thread.group_host_bot_id ??
            thread.project_id!;
          const members = thread.bot_group_members?.map((m) => m.bot_id) ??
            thread.group_project_ids ?? [botId];
          return {
            threadId: thread.id,
            botId,
            name: thread.title ?? "Group chat",
            memberIds: members,
            meta: `Group · ${members.length} bots`,
            active: route.includes(thread.id),
          };
        })}
        onOpenGroup={(threadId, botId) =>
          router.push(botChatHref(product.slug, botId, threadId))
        }
        collapsed={collapsed}
        onToggleCollapse={toggleSidebar}
        mobileOpen={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
        space={{
          current: currentEntry,
          entries: spaces.map((space) => ({
            id: space.id,
            name: space.name,
            meta: `${space.role} · ${space.space_status}`,
          })),
          open: switcherOpen,
          onToggle: () => {
            if (collapsed) {
              toggleSidebar();
              setSwitcherOpen(false);
            } else {
              setSwitcherOpen((v) => !v);
            }
          },
          onSwitch: (id) => {
            setSwitcherOpen(false);
            if (id === product.space_id) {
              setActiveSpace(product.space_id, product.product_name);
            } else {
              const space = spaces.find((item) => item.id === id);
              setActiveSpace(id, space?.name ?? null);
            }
            // Re-scoping happens via context — land on Home (/new), now scoped to the switched
            // space. Go there directly: pushing the root made its redirect fire a second, late
            // navigation that could cut off the next one (Browser plan J2.5 on tablet).
            router.push(`/p/${product.slug}/new`);
          },
          onManage: () => {
            setSwitcherOpen(false);
            router.push(`/p/${product.slug}/spaces`);
          },
        }}
      />
      <div id="main">
        <MobileTopBar
          title={
            LIVE_TITLES[rawKey] ?? manifest?.space_name ?? product.product_name
          }
          menuOpen={mobileNavOpen}
          onMenu={() => setMobileNavOpen((current) => !current)}
          onSearch={() => setPaletteOpen(true)}
        />
        {me && !me.email_verified && (
          <div
            className="lp-verify-banner"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              padding: "8px 16px",
              background: "#fde68a",
              borderBottom: "1px solid #b45309",
              fontSize: 12.5,
              color: "#78350f",
            }}
          >
            <span style={{ color: "#78350f" }}>
              Verify your email address to confirm account ownership.
            </span>
            <button
              type="button"
              onClick={() => router.push(`/p/${product.slug}/verify-email`)}
              style={{
                background: "#78350f",
                border: "none",
                borderRadius: 6,
                color: "#fde68a",
                fontWeight: 600,
                fontSize: 12.5,
                padding: "4px 10px",
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              Verify now
            </button>
          </div>
        )}
        {children}
      </div>
      {isMobile && !onChatRoute && !mobileNavOpen ? (
        <MobileTabBar
          activeKey={activeKey}
          onNavigate={go}
          {...(canUseWorkspace ? { onNew: handleNewSession } : {})}
          approvals={pendingApprovals}
        />
      ) : null}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        workspace={paletteWorkspace}
        bots={paletteBots}
        recent={paletteRecent}
        actions={paletteActions}
      />
      <Toast toast={toast} />
      {/* Cookie consent banner — only shown when product's cookiePolicy is "third_party" and
          the visitor hasn't accepted yet. ePrivacy Directive requires explicit consent before
          non-essential cookies can be set. */}
      {cookieConsentPending && (
        <div
          style={{
            position: "fixed",
            bottom: 0,
            left: 0,
            right: 0,
            zIndex: 9999,
            background: "var(--surface2, #1e1e2e)",
            color: "var(--text1, #fff)",
            borderTop: "1px solid var(--border)",
            padding: "12px 20px",
            display: "flex",
            alignItems: "center",
            gap: 16,
            flexWrap: "wrap",
            fontSize: 13,
          }}
        >
          <span style={{ flex: 1 }}>
            This product uses cookies to improve your experience. By continuing, you agree to our{" "}
            {manifest?.legal.privacy_policy_url
              ? <a href={manifest.legal.privacy_policy_url} target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent)" }}>Privacy Policy</a>
              : "privacy policy"}
            {manifest?.legal.tos_url && (
              <> and{" "}<a href={manifest.legal.tos_url} target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent)" }}>Terms of Service</a></>
            )}
            .
          </span>
          <button
            type="button"
            onClick={acceptCookies}
            style={{
              background: "var(--accent)",
              color: "#fff",
              border: "none",
              borderRadius: 6,
              padding: "6px 16px",
              cursor: "pointer",
              fontWeight: 600,
              fontSize: 13,
              whiteSpace: "nowrap",
            }}
          >
            Accept
          </button>
        </div>
      )}
    </div>
  );
}
