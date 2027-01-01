// 11.G7 one key's usage by day: the requests it made and the credits the runs it started cost. Used by the owner's
// key page (auth worker) and by the key itself (/v1/public/usage in the router).

export interface PublicApiKeyDay { date: string; requests: number; credits: number }

const DAYS = 30;

export async function publicApiKeyUsage(db: D1Database, tenantId: string, keyId: string, now = new Date()): Promise<PublicApiKeyDay[]> {
  const requests = await db.prepare("SELECT usage_date, request_count FROM public_api_key_usage WHERE key_id = ?1 AND tenant_id = ?2 ORDER BY usage_date DESC LIMIT 30")
    .bind(keyId, tenantId).all<{ usage_date: string; request_count: number }>();
  // Plain date: it sorts before every timestamp of that day. Rows the Space's own provider key paid cost no credits.
  const since = new Date(now.getTime() - DAYS * 86_400_000).toISOString().slice(0, 10);
  const spent = await db.prepare(`SELECT substr(u.recorded_at, 1, 10) AS usage_date,
      SUM(CASE WHEN u.charge_micros IS NOT NULL THEN u.charge_micros / 10000.0 ELSE COALESCE(u.cost_credits, 0) END) AS credits
    FROM public_api_chats c
    JOIN public_api_runs r ON r.session_id = c.session_id AND r.tenant_id = c.tenant_id
    JOIN usage_events u ON u.org_id = r.tenant_id AND u.run_id = r.run_id
    WHERE c.key_id = ?1 AND c.tenant_id = ?2 AND u.recorded_at >= ?3 AND COALESCE(u.decision, '') != 'not_billable'
    GROUP BY 1`).bind(keyId, tenantId, since).all<{ usage_date: string; credits: number }>();
  const days = new Map<string, PublicApiKeyDay>();
  const day = (date: string) => days.get(date) ?? days.set(date, { date, requests: 0, credits: 0 }).get(date)!;
  for (const row of requests.results ?? []) day(row.usage_date).requests = row.request_count;
  for (const row of spent.results ?? []) day(row.usage_date).credits = row.credits;
  return [...days.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, DAYS);
}
