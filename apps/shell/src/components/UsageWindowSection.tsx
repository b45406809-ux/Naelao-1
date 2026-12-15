import * as React from "react";
import { formatCredits, type UsageWindow } from "@/lib/usage-format";

const LABELS: Record<UsageWindow["window"], string> = {
  "5h": "5-hour window",
  day: "Daily window",
  week: "Weekly window",
  cycle: "Billing cycle",
};

function amount(micros: number, locale: string): string {
  return formatCredits(micros / 10_000, locale);
}

function resetLabel(value: string | null): string {
  if (!value) return "No reset or expiry time is available.";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "No reset or expiry time is available.";
  return `Next usage expiry or reset: ${new Intl.DateTimeFormat("en-US", {
    month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC", timeZoneName: "short",
  }).format(date)}.`;
}

function WindowRow({ row, locale }: { row: UsageWindow; locale: string }) {
  const label = LABELS[row.window];
  const headingId = `usage-window-${row.window}`;
  const used = row.used_micros === null ? null : amount(row.used_micros, locale);
  const held = row.held_micros === null ? null : amount(row.held_micros, locale);
  const limit = row.limit_micros === null ? null : amount(row.limit_micros, locale);
  const unavailableMessage = row.window === "cycle" && row.reason === "cycle_source_attribution_unavailable"
    ? "Cycle usage is unavailable because allowance and top-up sources cannot yet be separated."
    : "Usage data is unavailable for this window.";

  return (
    <div className="usage-window-row" role="group" aria-labelledby={headingId}>
      <div className="usage-window-heading">
        <strong id={headingId}>{label}</strong>
        {row.status === "unavailable" ? (
          <p className="lpa-muted" role="status">{unavailableMessage}</p>
        ) : (
          <>
            {used !== null && limit !== null && row.limit_micros! > 0 ? (
              <>
                <progress aria-label={`${label}: ${used} used out of ${limit}`} max={row.limit_micros!} value={Math.min(row.used_micros!, row.limit_micros!)} />
                <span>{used} used of {limit}</span>
              </>
            ) : (
              <span>{used ?? "Usage total unavailable."}{limit === null ? " · Allowance limit unavailable; no percentage shown." : ` of ${limit}`}</span>
            )}
            {held !== null ? <span>Active holds: {held} (included in used total)</span> : null}
            <span>{resetLabel(row.resets_at)}</span>
          </>
        )}
      </div>
    </div>
  );
}

export function UsageWindowSection({ windows, locale = "en-US" }: { windows: UsageWindow[]; locale?: string }) {
  return (
    <section className="lpa-card usage-window-card" aria-labelledby="usage-window-title">
      <h2 id="usage-window-title" className="lpa-card-title">Usage windows</h2>
      <p className="lpa-card-sub">Recorded plan usage and active holds. Holds are already included in used totals; reset times show the next expiry or reset that can restore room.</p>
      <div className="usage-window-list">
        {windows.map((row) => <WindowRow key={row.window} row={row} locale={locale} />)}
      </div>
    </section>
  );
}
