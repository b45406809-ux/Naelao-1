import { t } from "@/lib/i18n/screens/bots";
import { dateLocale } from "@/lib/i18n/translator";
import type { BotAppGrant, BotAppGrantLevel, BotAppGrantsResponse, ConnectorInfo, DirectoryApp, DirectoryPage } from "@/lib/api";
import { cellLevel } from "@/lib/botAppGrants";

export interface AppItem { id: string; name: string; about: string; logo?: string | undefined; connected: boolean; expired: boolean; personal: boolean; curated?: ConnectorInfo | undefined }

export const LEVELS: ReadonlyArray<{ value: BotAppGrantLevel; label: string; short: string; hint: string }> = [
  { value: "read_write", get label() { return t("bots.lv.rw"); }, get short() { return t("bots.lv.rw.s"); }, get hint() { return t("bots.lv.rw.h"); } },
  { value: "read", get label() { return t("bots.lv.r"); }, get short() { return t("bots.lv.r.s"); }, get hint() { return t("bots.lv.r.h"); } },
  { value: "asks_first", get label() { return t("bots.lv.ask"); }, get short() { return t("bots.lv.ask.s"); }, get hint() { return t("bots.lv.ask.h"); } },
  { value: "no_access", get label() { return t("bots.lv.no"); }, get short() { return t("bots.lv.no.s"); }, get hint() { return t("bots.lv.no.h"); } },
];

/** The catalogue writes with long dashes; a comma reads better here. */
const tidy = (text: string): string => text.replace(/\s*[—–]\s*/g, ", ");
export const fromConnector = (item: ConnectorInfo): AppItem => ({ id: item.id, name: item.name, about: tidy(item.summary), logo: item.logo, connected: Boolean(item.connected), expired: Boolean(item.needs_reconnect), personal: item.scope_model === "user", curated: item });
export const fromDirectory = (item: DirectoryApp): AppItem => ({ id: item.id, name: item.name, about: tidy(item.description || item.categories.slice(0, 3).join(", ")), logo: item.logo, connected: Boolean(item.connected), expired: false, personal: false });

const byName = (a: AppItem, b: AppItem) => a.name.localeCompare(b.name);
/** Connected first (broken sign-ins before all), then our own picks, then the whole catalogue. */
export function appList(connectors: ConnectorInfo[], directory: DirectoryApp[], query: string, order: "popular" | "name"): { connected: AppItem[]; more: AppItem[] } {
  const words = query.trim().toLowerCase();
  const fits = (item: AppItem) => !words || `${item.name} ${item.about}`.toLowerCase().includes(words);
  const own = connectors.filter((item) => item.status === "available").map(fromConnector);
  const known = new Set(own.map((item) => item.id));
  const seen = new Set<string>();
  const found = directory.filter((item) => !item.curated_as && !known.has(item.id) && !seen.has(item.slug) && seen.add(item.slug)).map(fromDirectory);
  const all = [...own.filter(fits), ...found];
  const more = all.filter((item) => !item.connected && !item.expired);
  return { connected: all.filter((item) => item.connected || item.expired).sort((a, b) => Number(b.expired) - Number(a.expired) || byName(a, b)), more: order === "name" ? more.sort(byName) : more };
}

export function catalogueNote(providers: DirectoryPage["providers"]): string | null {
  if (providers.length > 0 && providers.every((item) => !item.available)) return t("bots.cat.only");
  return providers.some((item) => !item.available && item.reason !== "not_configured") ? t("bots.cat.part") : null;
}

/** "Mara and Iva", "All bots", "No bots": who may use an app. */
export function whoUses(app: { key: string; personal: boolean }, bots: ReadonlyArray<{ id: string; name: string }>, grants: readonly BotAppGrant[]): string {
  const allowed = bots.filter((bot) => cellLevel(grants, { app_key: app.key, project_id: bot.id, personal: app.personal }) !== "no_access");
  if (allowed.length === 0) return t("bots.noBots");
  if (allowed.length === bots.length) return t("bots.allBots");
  if (allowed.length > 3) return t("bots.nbots", { count: allowed.length, n: allowed.length });
  return new Intl.ListFormat(dateLocale(), { type: "conjunction" }).format(allowed.map((bot) => bot.name));
}

export interface GrantApp { key: string; name: string; logo?: string | undefined; personal: boolean }
export function grantApps(rights: BotAppGrantsResponse | null, connectors: ConnectorInfo[]): GrantApp[] {
  return (rights?.apps ?? []).filter((item) => item.enabled).map((item) => {
    const info = connectors.find((other) => other.id === item.key);
    return { key: item.key, name: info?.name ?? item.key.replace(/^(composio|pipedream|custom)[-_:]/, "").replace(/[_-]+/g, " ").replace(/^./, (letter) => letter.toUpperCase()), logo: info?.logo, personal: info?.scope_model === "user" };
  });
}

export const splitList = (text: string): string[] => text.split(/[\s,]+/).map((item) => item.trim()).filter(Boolean);
/** A short name for an app of one's own, from what the person typed. */
export const appId = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^[^a-z]+|_+$/g, "").slice(0, 32);
export const isAppId = (id: string): boolean => /^[a-z][a-z0-9_]{1,31}$/.test(id);
/** "acme.com" is enough; the server wants a full address. */
export const fullAddress = (text: string): string => { const value = text.trim(); return !value || /^https?:\/\//i.test(value) ? value : `https://${value}`; };
export const hostOf = (address: string): string => { try { return new URL(address).host.replace(/^www\./, ""); } catch { return address; } };
