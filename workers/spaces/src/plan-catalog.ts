// Plan catalog loader (usage billing model v3). The platform operator edits plan classes in the dashboard; they are
// stored in D1 (`plan_classes`, migration 0313). DEFAULT_PLAN_CATALOG is the seed: a stored class with the same id
// wins, and when the table is empty or unreadable the seed alone is served so billing never breaks on a bad edit.
import { DEFAULT_PLAN_CATALOG, buildPlanCatalog, type PlanCatalog, type PlanClass } from "@naelao/billing-core";

export interface PlanCatalogEnv { PLATFORM_DB?: D1Database }

export interface StoredPlanClassRow { id: string; revision: number; body_json: string; archived: number; updated_by: string | null; updated_at: string }

export interface LoadedPlanCatalog {
  /** Seed overlaid with every valid stored class, archived ones included: resolves existing subscriptions and templates. */
  catalog: PlanCatalog;
  /** The same minus archived classes: what a NEW template may choose. */
  offerable: PlanCatalog;
  archivedIds: string[];
  storedIds: string[];
  rejected: { id: string; errors: string[] }[];
}

export const PLAN_CATALOG_TTL_MS = 60_000;
const ERROR_TTL_MS = 10_000;

const cache = new WeakMap<object, { at: number; ttl: number; value: LoadedPlanCatalog }>();

export function invalidatePlanCatalogCache(env?: PlanCatalogEnv): void {
  if (env?.PLATFORM_DB) cache.delete(env.PLATFORM_DB as unknown as object);
}

/** Pure merge, exported for tests and for the operator API (which lists seed and stored together). */
export function mergePlanCatalog(rows: readonly StoredPlanClassRow[]): LoadedPlanCatalog {
  const parsed: unknown[] = [];
  const archived = new Set<string>();
  const rejected: { id: string; errors: string[] }[] = [];
  for (const row of rows) {
    try {
      const body = JSON.parse(row.body_json) as Record<string, unknown>;
      parsed.push({ ...body, id: row.id });
      if (row.archived) archived.add(row.id);
    } catch { rejected.push({ id: row.id, errors: ["stored body is not valid JSON"] }); }
  }
  const built = buildPlanCatalog(parsed);
  const catalog: Record<string, PlanClass> = { ...DEFAULT_PLAN_CATALOG, ...built.catalog };
  const archivedIds = [...archived].filter((id) => Object.hasOwn(built.catalog, id));
  const offerable: Record<string, PlanClass> = {};
  for (const [id, cls] of Object.entries(catalog)) if (!archivedIds.includes(id)) offerable[id] = cls;
  return {
    catalog: Object.freeze(catalog), offerable: Object.freeze(offerable), archivedIds,
    storedIds: Object.keys(built.catalog), rejected: [...rejected, ...built.rejected],
  };
}

export async function loadStoredPlanClassRows(env: PlanCatalogEnv): Promise<StoredPlanClassRow[]> {
  if (!env.PLATFORM_DB) return [];
  const result = await env.PLATFORM_DB.prepare("SELECT id, revision, body_json, archived, updated_by, updated_at FROM plan_classes").all<StoredPlanClassRow>();
  return result.results ?? [];
}

/** Seed plus stored classes, cached ~60 s per database binding. Never throws: failures serve the seed for a short while. */
export async function loadPlanCatalogDetail(env: PlanCatalogEnv, now = Date.now()): Promise<LoadedPlanCatalog> {
  const key = env.PLATFORM_DB as unknown as object | undefined;
  const hit = key ? cache.get(key) : undefined;
  if (hit && now - hit.at < hit.ttl) return hit.value;
  let value: LoadedPlanCatalog;
  let ttl = PLAN_CATALOG_TTL_MS;
  try {
    value = mergePlanCatalog(await loadStoredPlanClassRows(env));
    for (const bad of value.rejected) console.warn(JSON.stringify({ event: "plan_class_rejected", class_id: bad.id, errors: bad.errors }));
  } catch {
    value = mergePlanCatalog([]);
    ttl = ERROR_TTL_MS;
  }
  if (key) cache.set(key, { at: now, ttl, value });
  return value;
}

/** Catalog that resolves any class a Space or template may already use (archived included). */
export async function loadPlanCatalog(env: PlanCatalogEnv): Promise<PlanCatalog> {
  return (await loadPlanCatalogDetail(env)).catalog;
}

/** Catalog of classes a new template may choose (archived excluded). */
export async function loadOfferablePlanCatalog(env: PlanCatalogEnv): Promise<PlanCatalog> {
  return (await loadPlanCatalogDetail(env)).offerable;
}
