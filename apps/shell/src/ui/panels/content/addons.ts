// Plain words and checks for add-ons that serve the whole Space.
import type {
  ContainerInstallation, PublicDynamicPageDraft, SharedFilesystemGrant, SpaceSharedExtensionApp, SpaceSharedExtensionCatalogEntry, SpaceSharedExtensionInstallReviewPackage, SpaceSharedExtensionUpdateReview, SpaceTemplateListing,
} from "@/lib/api";
import { t } from "@/lib/i18n/screens/content";

const KNOWN = {
  "extension.settings.read": "content.ask.settingsRead", "extension.settings.configure": "content.ask.settingsConfigure",
  "blueprint.dependencies": "content.ask.dependencies", "blueprint.export": "content.ask.export", "blueprint.status": "content.ask.exportStatus",
  "marketplace.graduate": "content.ask.graduate", "blackboard.read": "content.ask.boardRead", "blackboard.policy": "content.ask.boardPolicy", "blackboard.sharing": "content.ask.boardSharing",
} as const;
/** "contacts:read" reads as "contacts, read"; names we know get a sentence. */
export const askWord = (raw: string): string => {
  const key = (KNOWN as Record<string, (typeof KNOWN)[keyof typeof KNOWN] | undefined>)[raw];
  return key ? t(key) : raw.replace(/[:.]+/g, ", ").replace(/[_-]+/g, " ").trim() || raw;
};
export const folderWord = (grant: SharedFilesystemGrant): string => t(grant.access === "READ" ? "content.folder.read" : "content.folder.readChange", { path: grant.path });
/** Everything a package asks for, once each. */
export const asksFor = (pack: Pick<SpaceSharedExtensionInstallReviewPackage, "permissions" | "capabilities">): string[] =>
  [...new Set([...pack.permissions, ...pack.capabilities].map(askWord))];

export const niceName = (id: string): string => {
  const text = id.replace(/^ext[_-]/, "").replace(/[_-]+/g, " ").trim();
  return text ? text[0]!.toUpperCase() + text.slice(1) : id;
};
export const nameOfAddon = (id: string, known: ReadonlyArray<{ id: string; name: string }>): string => known.find((item) => item.id === id)?.name ?? niceName(id);

/** Only something made by Naelao that asks for no folders may be added without a review. */
export const needsReview = (entry: Pick<SpaceSharedExtensionCatalogEntry, "version" | "requested_shared_filesystem">): boolean =>
  Boolean(entry.version) || entry.requested_shared_filesystem.length > 0;

export const addonState = (app: Pick<SpaceSharedExtensionApp, "status" | "publisher_trusted">): "on" | "paused" | "blocked" =>
  app.publisher_trusted === false ? "blocked" : app.status === "active" ? "on" : "paused";

const BLOCKED = [
  [/disabled|paused|active_install|not_paused/, "content.block.pause"],
  [/drain|active_work|running/, "content.block.draining"],
  [/publisher/, "content.block.publisher"],
  [/migration|schema/, "content.block.schema"],
  [/dependenc/, "content.block.dependency"],
  [/authority|permission|capabilit/, "content.block.access"],
] as const;
export const blockWords = (reason: string | null | undefined): string =>
  t(BLOCKED.find(([pattern]) => pattern.test((reason ?? "").toLowerCase()))?.[1] ?? "content.block.other");

/** What an update changes, in short lines. An empty list means it asks for nothing new. */
export function updateAsks(review: Pick<SpaceSharedExtensionUpdateReview, "authority_expansion" | "dependency_expansion" | "shared_filesystem" | "schema_migrations_retained" | "dependencies">): string[] {
  const added = [...review.authority_expansion.permissions, ...review.authority_expansion.capabilities].map(askWord);
  return [
    ...added.length ? [t("content.asks.access", { list: added.join("; ") })] : [],
    ...review.shared_filesystem.added.length ? [t("content.asks.folders", { list: review.shared_filesystem.added.join(", ") })] : [],
    ...review.dependency_expansion.length ? [t("content.asks.uses", { list: review.dependency_expansion.map((item) => niceName(item.extensionId)).join(", ") })] : [],
    ...review.dependencies.provider_connections.added.length ? [t("content.asks.accounts", { list: review.dependencies.provider_connections.added.join(", ") })] : [],
    ...review.schema_migrations_retained.length ? [t("content.asks.data")] : [],
  ];
}

export interface StorageUse { kept: string; used: number; limit: number; percent: number; tables: number | null; rows: number | null; fades: boolean }
const LIMITS: Record<number, number> = { 1: 25, 2: 100, 3: 250 };
const MB = 1024 * 1024;
const whole = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
/** Refuses an answer about another app or with numbers that can't be right. */
export function readStorage(value: unknown, appId: string): StorageUse {
  const body = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const limit = LIMITS[Number(body.tier)];
  const data = body.structuredDataUsage as { tableCount?: unknown; rowCount?: unknown } | null | undefined;
  if (body.appId !== appId || !limit || body.limitBytes !== limit * MB || !whole(body.allocatedBytes) || typeof body.utilizationPercent !== "number" || !(body.utilizationPercent >= 0)
    || (data && !(whole(data.tableCount) && whole(data.rowCount)))) throw new Error(t("content.storage.unreadable"));
  const used = body.allocatedBytes / MB;
  return { kept: t("content.storage.kept", { used: used < 10 ? used.toFixed(1) : Math.round(used), limit }), used: body.allocatedBytes, limit: limit * MB, percent: Math.min(100, body.utilizationPercent),
    tables: data ? Number(data.tableCount) : null, rows: data ? Number(data.rowCount) : null, fades: body.tier === 1 };
}

const APP_ID = /^[a-z][a-z0-9_-]{1,63}$/;
/** The apps with their own data inside an add-on one bot has. Anything that doesn't match its own record is left out. */
export function botApps({ instance, manifest }: ContainerInstallation, botId: string): Array<{ appId: string; name: string }> {
  const bundle = manifest.bundle, key = instance.instance_key ?? "default";
  if (!instance.instance_id || instance.project_id !== botId || instance.status !== "active" || manifest.id !== instance.extension_id || bundle?.id !== instance.extension_id
    || !instance.release_version || bundle.version !== instance.release_version || (key !== "default" && !/^[a-z][a-z0-9_-]{1,31}$/.test(key))) return [];
  return (bundle.primitives ?? []).flatMap((part) => {
    const appId = `${key === "default" ? "" : `${key}_`}${part.id}`;
    return part.kind === "gadget" && ["PROJECT_BOUND", "PROJECT_SHARED"].includes(part.scope ?? "") && APP_ID.test(appId) ? [{ appId, name: part.name?.trim() || niceName(String(part.id)) }] : [];
  });
}

/** Builds the page to check from the form: which fields its one form may send. */
export function pageDraft(slug: string, html: string, action: string, fields: string): PublicDynamicPageDraft {
  const list = [...new Set(fields.split(/[\s,]+/).filter(Boolean))];
  return { slug: slug.trim(), html, actions: action.trim() && list.length ? { [action.trim()]: { key: action.trim(), fields: list } } : {} };
}
/** The page with no scripts, no network and no forms that send. */
export const pagePreview = (html: string): string =>
  `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'"><body>${html.replace(/\{\{NAELAO_ACTION_TOKEN:[a-z0-9_-]+\}\}/g, "")}</body>`;

export const templatePrice = (item: Pick<SpaceTemplateListing, "price_cents">): string =>
  item.price_cents > 0 ? `$${(item.price_cents / 100).toFixed(item.price_cents % 100 ? 2 : 0)}` : t("content.price.free");

/** Mixes the kinds so the first screen shows a bit of everything. */
export function interleave<T>(...lists: ReadonlyArray<readonly T[]>): T[] {
  const out: T[] = [];
  for (let at = 0; lists.some((list) => at < list.length); at++) for (const list of lists) { const item = list[at]; if (item !== undefined) out.push(item); }
  return out;
}
export const found = (query: string, ...texts: ReadonlyArray<string | null | undefined>): boolean => {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean), all = texts.join(" ").toLowerCase();
  return words.every((word) => all.includes(word));
};
