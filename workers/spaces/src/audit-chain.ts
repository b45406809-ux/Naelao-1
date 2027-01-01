// Part 30 P30.06: each day's audit entries are hashed per Space, chained to the day before, and kept outside the
// database. A later change or removal then shows. This reveals tampering; it cannot stop whoever runs the platform.

export interface AuditChainEnv {
  PLATFORM_DB: D1Database;
  AUDIT_CHAIN_R2?: R2Bucket;
}

interface Row {
  id: string; tenant_id: string | null; actor_id: string | null; event_type: string; resource_type: string | null;
  resource_id: string | null; action: string | null; event_data: string | null; created_at: string; space_id: string;
}
interface Checkpoint { day: string; count: number; previous: string; digest: string }

const COLUMNS = "id, tenant_id, actor_id, event_type, resource_type, resource_id, action, event_data, created_at";
// A row belongs to a Space by its resource or its event data; entries of no Space are chained together.
const SPACE = "COALESCE(CASE WHEN resource_type = 'space' THEN resource_id WHEN json_valid(event_data) THEN json_extract(event_data, '$.space_id') END, '')";
const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const prefixOf = (tenantId: string, spaceId: string) => `audit-chain/${encodeURIComponent(tenantId)}/${encodeURIComponent(spaceId || "_")}/`;

async function sha256(text: string): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function digestOf(rows: Row[], previous: string): Promise<string> {
  const lines = [...rows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((row) => JSON.stringify(
    [row.id, row.tenant_id, row.actor_id, row.event_type, row.resource_type, row.resource_id, row.action, row.event_data, row.created_at]));
  return sha256([previous, ...lines].join("\n"));
}

async function daysOf(bucket: R2Bucket, prefix: string): Promise<string[]> {
  const days: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, ...(cursor ? { cursor } : {}) });
    days.push(...page.objects.map((object) => object.key.slice(prefix.length).replace(/\.json$/, "")));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return days.sort();
}

const read = async (bucket: R2Bucket, key: string) => (await bucket.get(key))?.json<Checkpoint>();

const prunedKey = (tenantId: string, spaceId: string) => `audit-pruned/${prefixOf(tenantId, spaceId)}mark`;

/** Days before this one have had entries removed by retention, so their digest is no longer expected to match. */
export async function markAuditPruned(env: AuditChainEnv, tenantId: string, spaceId: string, before: string): Promise<void> {
  await env.AUDIT_CHAIN_R2?.put(prunedKey(tenantId, spaceId), JSON.stringify({ before }));
}

/** Writes the checkpoints for one finished day (UTC). A day already checkpointed is left as it is. */
export async function checkpointAuditDay(env: AuditChainEnv, day: string): Promise<number> {
  const bucket = env.AUDIT_CHAIN_R2;
  if (!bucket) return 0;
  const { results } = await env.PLATFORM_DB.prepare(`SELECT ${COLUMNS}, ${SPACE} AS space_id FROM audit_log WHERE created_at >= ? AND created_at < ?`)
    .bind(day, nextDay(day)).all<Row>();
  const chains = new Map<string, Row[]>();
  for (const row of results ?? []) {
    const prefix = prefixOf(row.tenant_id ?? "", row.space_id);
    const list = chains.get(prefix);
    if (list) list.push(row); else chains.set(prefix, [row]);
  }
  let written = 0;
  for (const [prefix, rows] of chains) {
    const key = `${prefix}${day}.json`;
    if (await bucket.head(key)) continue;
    const before = (await daysOf(bucket, prefix)).filter((other) => other < day).at(-1);
    const previous = before ? (await read(bucket, `${prefix}${before}.json`))?.digest ?? "" : "";
    await bucket.put(key, JSON.stringify({ day, count: rows.length, previous, digest: await digestOf(rows, previous) } satisfies Checkpoint));
    written += 1;
  }
  return written;
}

/** The first day whose entries, or whose link to the day before, no longer match what was recorded. */
export async function checkAuditChain(env: AuditChainEnv, tenantId: string, spaceId: string): Promise<{ checked: number; brokenDay: string | null }> {
  const bucket = env.AUDIT_CHAIN_R2;
  if (!bucket) return { checked: 0, brokenDay: null };
  const prefix = prefixOf(tenantId, spaceId);
  let previous: string | undefined;
  let checked = 0;
  const pruned = (await (await bucket.get(prunedKey(tenantId, spaceId)))?.json<{ before: string }>())?.before ?? "";
  for (const day of await daysOf(bucket, prefix)) {
    const stored = await read(bucket, `${prefix}${day}.json`);
    const { results } = await env.PLATFORM_DB.prepare(`SELECT ${COLUMNS}, ${SPACE} AS space_id FROM audit_log
      WHERE created_at >= ? AND created_at < ? AND COALESCE(tenant_id, '') = ? AND ${SPACE} = ?`)
      .bind(day, nextDay(day), tenantId, spaceId).all<Row>();
    if (!stored || (previous !== undefined && stored.previous !== previous) || (day >= pruned && await digestOf(results ?? [], stored.previous) !== stored.digest))
      return { checked, brokenDay: day };
    previous = stored.digest;
    checked += 1;
  }
  return { checked, brokenDay: null };
}

/** For the cron: the last week's finished days, so a missed run is made up. Cheap when nothing is due. */
export async function checkpointRecentAuditDays(env: AuditChainEnv, now: number): Promise<void> {
  const bucket = env.AUDIT_CHAIN_R2;
  if (!bucket) return;
  const yesterday = new Date(now - 86_400_000).toISOString().slice(0, 10);
  // Once a day, after late writes have landed.
  if (new Date(now).getUTCHours() < 1 || await bucket.head(`audit-chain-done/${yesterday}`)) return;
  for (let back = 7; back >= 1; back -= 1) await checkpointAuditDay(env, new Date(now - back * 86_400_000).toISOString().slice(0, 10));
  await bucket.put(`audit-chain-done/${yesterday}`, "");
}
