"use client";

import { useEffect, useState } from "react";
import { useRouter, usePathname } from "next/navigation";
import { Sidebar, TopBar, useTheme, type SidebarNavEntry } from "@naelao/ui";
import { MenuIcon, NaelaoBrandMark } from "@naelao/ui";
import { useAuth } from "@/lib/auth-provider";
import { listApiKeys, withErrorRef } from "@/lib/api";
import { listPlanClasses } from "@/lib/plan-classes-api";

const NAV_ITEMS: SidebarNavEntry[] = [
  { key: "dashboard", icon: "home", label: "Overview" },
  { key: "notifications", icon: "explore", label: "Notifications" },
  { key: "templates", icon: "spaces", label: "Templates" },
  { key: "incidents", icon: "analytics", label: "Incidents" },
  { key: "partners", icon: "explore", label: "Partners" },
  { key: "settings", icon: "settings", label: "Settings" },
];

const PLAN_CLASSES_NAV: SidebarNavEntry = { key: "plan-classes", icon: "marketplace", label: "Plan classes" };

function activeKeyFor(pathname: string | null): string {
  if (pathname?.startsWith("/dashboard/notifications")) return "notifications";
  if (pathname?.startsWith("/dashboard/templates")) return "templates";
  if (pathname?.startsWith("/dashboard/incidents")) return "incidents";
  if (pathname?.startsWith("/dashboard/partners")) return "partners";
  if (pathname?.startsWith("/dashboard/plan-classes")) return "plan-classes";
  if (pathname?.startsWith("/dashboard/settings") || pathname?.startsWith("/dashboard/api-keys")) return "settings";
  return "dashboard";
}

const ROUTE_FOR_KEY: Record<string, string> = {
  dashboard: "/dashboard",
  notifications: "/dashboard/notifications",
  templates: "/dashboard/templates",
  incidents: "/dashboard/incidents",
  partners: "/dashboard/partners",
  "plan-classes": "/dashboard/plan-classes",
  settings: "/dashboard/settings",
};

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, isHydrated, claims, logout } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  useTheme();
  // Below 900px the sidebar is a drawer, opened from the top bar.
  const [menuOpen, setMenuOpen] = useState(false);
  const [teamAccess, setTeamAccess] = useState<"checking" | "allowed" | "denied">("checking");
  const [canEditPlans, setCanEditPlans] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);

  async function handleLogout() {
    setLoggingOut(true);
    setLogoutError(null);
    try {
      await logout();
    } catch (error) {
      setLogoutError(withErrorRef(error, "Could not sign out. Try again."));
    } finally {
      setLoggingOut(false);
    }
  }

  useEffect(() => {
    if (isHydrated && !isAuthenticated) router.replace("/login");
  }, [isHydrated, isAuthenticated, router]);

  useEffect(() => {
    if (!isHydrated || !isAuthenticated) return;
    let active = true;
    listApiKeys()
      .then(() => { if (active) setTeamAccess("allowed"); })
      .catch(() => { if (active) setTeamAccess("denied"); });
    // The Plan classes link shows only for accounts that may edit the catalog.
    listPlanClasses().then((value) => { if (active) setCanEditPlans(value.can_edit); }).catch(() => { if (active) setCanEditPlans(false); });
    return () => { active = false; };
  }, [isHydrated, isAuthenticated]);

  if (!isHydrated || !isAuthenticated || teamAccess === "checking") {
    return <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center" }}>
      <span style={{ color: "var(--text3)", fontSize: 13 }}>Loading…</span>
    </div>;
  }

  if (teamAccess === "denied") {
    return <div className="min-h-screen flex items-center justify-center p-6">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold text-gray-900">Naelao team access required</h1>
        <p className="text-sm text-gray-600 mt-2">{pathname === "/dashboard/incidents" ? "Only the Naelao team can do this." : "This dashboard is reserved for the Naelao team."}</p>
        <button type="button" disabled={loggingOut} onClick={() => void handleLogout()} className="mt-5 px-4 py-2 rounded-lg border border-gray-200 text-sm disabled:opacity-50">{loggingOut ? "Logging out…" : "Log out"}</button>
        {logoutError && <p role="alert" className="mt-3 text-sm text-red-700">{logoutError}</p>}
      </div>
    </div>;
  }

  return (
    <div id="app">
      <Sidebar
        brandName="Naelao"
        activeKey={activeKeyFor(pathname)}
        mobileOpen={menuOpen}
        onNavigate={(key) => { setMenuOpen(false); router.push(ROUTE_FOR_KEY[key] ?? "/dashboard"); }}
        primaryNav={canEditPlans ? [...NAV_ITEMS.slice(0, -1), PLAN_CLASSES_NAV, ...NAV_ITEMS.slice(-1)] : NAV_ITEMS}
      />
      <div className={menuOpen ? "mobile-backdrop show" : "mobile-backdrop"} onClick={() => setMenuOpen(false)} />
      <div id="main">
        <TopBar left={<>
          <button type="button" className="mobile-menu-btn min-[901px]:!hidden" aria-label="Menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}><MenuIcon /></button>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 7, fontSize: 13, color: "var(--text2)", whiteSpace: "nowrap" }}><NaelaoBrandMark size={24} />Naelao Dashboard</span>
        </>}>
          <span className="hidden sm:inline" style={{ fontSize: 13, color: "var(--text2)" }}>{claims?.email ?? ""}</span>
          <button type="button" disabled={loggingOut} onClick={() => void handleLogout()} className="btn btn-secondary">{loggingOut ? "Logging out…" : "Logout"}</button>
        </TopBar>
        {logoutError && <p role="alert" className="px-6 pt-4 text-sm text-red-700">{logoutError}</p>}
        <main style={{ padding: "clamp(12px, 4vw, 24px)", overflow: "auto" }}>{children}</main>
      </div>
    </div>
  );
}
