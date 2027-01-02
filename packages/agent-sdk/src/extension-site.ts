/** A members' site: one extension declares a `site` (what is on sale and who bought), others in the same Project plug
 * in `memberPages` (lessons, a chat). Naelao draws the pages on a separate address, takes payment and lets only paying
 * members in. Extensions supply words and rows only, never HTML, script or style. */

import { extensionFormsProblem, type ExtensionFormField } from "./extension-forms.js";

export interface ExtensionSite {
  title: string;
  intro?: string;
  tables: { products: string; members: string };
}
/** Pages behind the sign-in. Each is keyed to a product id from the Project's site. */
export interface ExtensionMemberPages {
  lessons?: { lessons: string; progress: string };
  chat?: { chat: string };
  /** Rows shown to paying members, such as documents or updates. A row with an `email` is shown to that member only. */
  list?: { title: string; items: string };
  /** A form a signed-in member sends, such as a booking or a question. They see their own, with `status` and `reply`. */
  requests?: { title: string; requests: string; fields: readonly ExtensionFormField[] };
}

/** The columns each table must have. Naelao reads and writes these names. */
export const EXTENSION_SITE_COLUMNS: Record<string, readonly string[]> = {
  products: ["id", "name", "description", "price_cents", "billing"],
  members: ["id", "email", "product_id", "status", "outside_content"],
  lessons: ["id", "product_id", "section", "position", "title", "body", "video_url"],
  progress: ["id", "member", "lesson_id", "outside_content"],
  chat: ["id", "product_id", "author", "body", "outside_content"],
  items: ["id", "product_id", "email", "title", "body", "link"],
  requests: ["id", "email", "status", "reply", "outside_content"],
};
export const EXTENSION_SITE_MAX_PRODUCTS = 20;

/** A provider-neutral offer declaration. It contains no order, charge, refund or access state. */
export interface ExtensionOfferV1 { id: string; name: string; description: string; priceCents: number; billing: "once" | "monthly" }
/** The current site API keeps this historical name for source compatibility. */
export type ExtensionSiteProduct = ExtensionOfferV1;
export interface ExtensionCommerceV1 { version: 1; offers: readonly ExtensionOfferV1[] }

const COLUMN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const line = (value: unknown, max: number): value is string => typeof value === "string" && value.trim().length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
/** Exactly these table roles, each naming a different table. */
function tablesOf(value: unknown, roles: readonly string[]): string[] | null {
  if (!record(value) || Object.keys(value).length !== roles.length) return null;
  const names = roles.map(role => value[role]);
  return names.every(name => typeof name === "string" && COLUMN.test(name)) && new Set(names).size === names.length ? names as string[] : null;
}

/** Returns the error code for a gadget's `site`, or null when it is acceptable. */
export function extensionSiteProblem(site: unknown): string | null {
  if (!record(site)) return "invalid_extension_site";
  const { title, intro, tables, ...rest } = site;
  return Object.keys(rest).length || !line(title, 80) || (intro !== undefined && !line(intro, 600)) || !tablesOf(tables, ["products", "members"])
    ? "invalid_extension_site" : null;
}

const PAGE_TABLES: Record<keyof ExtensionMemberPages, readonly string[]> = { lessons: ["lessons", "progress"], chat: ["chat"], list: ["items"], requests: ["requests"] };
/** Returns the error code for a gadget's `memberPages`, or null when they are acceptable. */
export function extensionMemberPagesProblem(pages: unknown): string | null {
  const invalid = "invalid_extension_member_pages";
  if (!record(pages) || !Object.keys(pages).length) return invalid;
  for (const [kind, value] of Object.entries(pages)) {
    if (!Object.hasOwn(PAGE_TABLES, kind) || !record(value)) return invalid;
    const { title, fields, ...tables } = value;
    const titled = kind === "list" || kind === "requests";
    if (!tablesOf(tables, PAGE_TABLES[kind as keyof ExtensionMemberPages]) || (titled ? !line(title, 80) : title !== undefined) || (fields !== undefined) !== (kind === "requests")) return invalid;
    if (kind !== "requests") continue;
    // The same field rules as a public form, so a member is never asked for a password or a card number either.
    const problem = extensionFormsProblem([{ id: "request", title, table: tables.requests, fields }]);
    if (problem) return problem === "invalid_extension_forms" ? invalid : problem;
    if ((fields as ExtensionFormField[]).some(field => /^(email|status|reply)$/i.test(field.name))) return "invalid_extension_form_field";
  }
  return null;
}
/** Each table the pages name, with the columns it must have. */
export function extensionMemberPageTables(pages: ExtensionMemberPages): Array<{ table: string; columns: readonly string[] }> {
  return Object.entries(pages).flatMap(([kind, value]) => PAGE_TABLES[kind as keyof ExtensionMemberPages].map(role => ({
    table: (value as Record<string, string>)[role]!,
    columns: [...EXTENSION_SITE_COLUMNS[role]!, ...(kind === "requests" ? pages.requests!.fields.map(field => field.name) : [])],
  })));
}

/** The product rows as they may be sold, or the row that cannot be. Prices are whole cents from 1.00 to 10,000.00 USD. */
export function extensionSiteProducts(rows: readonly unknown[]): { products: ExtensionSiteProduct[] } | { problem: string } {
  const products: ExtensionSiteProduct[] = [];
  const ids = new Set<string>();
  for (const row of rows as ReadonlyArray<Record<string, unknown> | null>) {
    const id = String(row?.id ?? ""), name = String(row?.name ?? "").trim(), description = String(row?.description ?? "").trim();
    const priceCents = Number(row?.price_cents), billing = row?.billing;
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || ids.has(id) || !line(name, 80) || description.length > 600
      || !Number.isInteger(priceCents) || priceCents < 100 || priceCents > 1_000_000 || (billing !== "once" && billing !== "monthly"))
      return { problem: name || id || "a product" };
    ids.add(id);
    products.push({ id, name, description, priceCents, billing });
  }
  if (products.length > EXTENSION_SITE_MAX_PRODUCTS) return { problem: `more than ${EXTENSION_SITE_MAX_PRODUCTS} products` };
  return { products };
}

/** Validates an extension's data-only commerce declaration, using the established site offer terms. */
export function extensionCommerceProblem(value: unknown): string | null {
  if (!record(value) || Object.keys(value).some(key => key !== "version" && key !== "offers") || value.version !== 1
    || !Array.isArray(value.offers) || value.offers.length < 1 || value.offers.length > EXTENSION_SITE_MAX_PRODUCTS) return "invalid_extension_commerce";
  const ids = new Set<string>();
  for (const offer of value.offers) {
    if (!record(offer) || Object.keys(offer).some(key => !["id", "name", "description", "priceCents", "billing"].includes(key)))
      return "invalid_extension_commerce_offer";
    const { id, name, description, priceCents, billing } = offer;
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || ids.has(id)
      || !line(name, 80) || typeof description !== "string" || description.length > 600
      || !Number.isInteger(priceCents) || Number(priceCents) < 100 || Number(priceCents) > 1_000_000
      || (billing !== "once" && billing !== "monthly")) return "invalid_extension_commerce_offer";
    ids.add(id);
  }
  return null;
}
