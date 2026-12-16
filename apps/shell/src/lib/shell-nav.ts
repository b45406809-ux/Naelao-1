// Workspace entries shown in the ⌘K palette (LiveSidebar keeps only the primary items). `href` is
// relative to /p/<slug>/ so the palette and the sidebar share one list.
export interface ShellNavItem {
  key: string;
  label: string;
  href: string;
  icon: "book" | "plug" | "flow" | "folder" | "spaces" | "chart" | "gauge" | "bell" | "card" | "gear" | "search";
}

export const SHELL_WORKSPACE_NAV: readonly ShellNavItem[] = [
  { key: "knowledge", label: "Knowledge", href: "knowledge", icon: "book" },
  { key: "connectors", label: "Apps", href: "connectors", icon: "plug" },
  { key: "workflows", label: "Workflows", href: "workflows", icon: "flow" },
  { key: "files", label: "Files", href: "files", icon: "folder" },
  { key: "spaces", label: "Spaces", href: "spaces", icon: "spaces" },
  { key: "analytics", label: "Analytics", href: "analytics", icon: "chart" },
  { key: "usage", label: "Usage", href: "usage", icon: "gauge" },
  { key: "notifications", label: "Activity", href: "notifications", icon: "bell" },
  { key: "plan", label: "Plan", href: "plan", icon: "card" },
  { key: "settings", label: "Settings", href: "settings", icon: "gear" },
  { key: "settings/billing", label: "Billing", href: "settings/billing", icon: "card" },
  { key: "help", label: "Help", href: "help", icon: "search" },
];
