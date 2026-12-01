import * as React from "react";

const HUES = [214, 262, 158, 24, 340, 190, 48, 292];

export function botColor(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return `hsl(${HUES[h % HUES.length]} 55% 42%)`;
}

export function botInitials(name: string): string {
  const parts = name.replace(/[-_]+/g, " ").trim().split(/\s+/).filter(Boolean);
  const out = parts.length > 1 ? `${parts[0]![0]}${parts[1]![0]}` : (parts[0] ?? "?").slice(0, 2);
  return out.toUpperCase();
}

/** Readable fallback name for an agent id that has no definition name. */
export function botFallbackName(id: string): string {
  return id.replace(/^[^:]*:/, "").replace(/^launchpad-/, "").replace(/-v\d+$/, "").replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) || "Bot";
}

export function BotAvatar({ id, name, size = 36, ring }: { id: string; name: string; size?: number; ring?: boolean }) {
  return (
    <span
      aria-hidden
      title={name}
      style={{
        width: size, height: size, borderRadius: "50%", background: botColor(id), color: "#fff",
        fontSize: Math.max(9, Math.round(size * 0.38)), fontWeight: 700, display: "inline-flex",
        alignItems: "center", justifyContent: "center", flexShrink: 0,
        ...(ring ? { boxShadow: "0 0 0 2px var(--surface, #fff)" } : {}),
      }}
    >
      {botInitials(name)}
    </span>
  );
}

/** Badge + stacked member-project avatars for a group thread row; null for ordinary threads. */
export function GroupThreadMark({ projectIds, projectNames }: { projectIds?: string[] | null | undefined; projectNames?: Record<string, string> | undefined }) {
  if (!projectIds || projectIds.length < 2) return null;
  return (
    <span data-testid="group-thread-mark" style={{ display: "inline-flex", alignItems: "center", gap: 6, marginLeft: 6, verticalAlign: "middle" }}>
      <span className="badge badge-blue">Group</span>
      <span style={{ display: "inline-flex" }}>
        {projectIds.map((id, i) => <span key={id} style={{ marginLeft: i === 0 ? 0 : -6 }}><BotAvatar id={id} name={projectNames?.[id] ?? "Project"} size={16} ring /></span>)}
      </span>
    </span>
  );
}
