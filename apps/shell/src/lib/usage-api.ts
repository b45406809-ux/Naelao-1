import { apiFetch, type SessionCredentials } from "./api";
import { normalizeUsage, periodRange, type UsagePeriod, type UsageSummary } from "./usage-format";

/** Space owner/admin read-only usage summary. Records only; nothing is charged by reading it. */
export async function getSpaceUsage(spaceId: string, session: SessionCredentials, period: UsagePeriod): Promise<UsageSummary> {
  const { from, to } = periodRange(period);
  const raw = await apiFetch<unknown>(`/v1/spaces/${encodeURIComponent(spaceId)}/usage?${new URLSearchParams({ from, to })}`, { session, cache: "no-store" });
  return normalizeUsage(raw);
}
