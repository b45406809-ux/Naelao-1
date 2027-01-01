/** A members' site: an extension declares which of its own tables hold products, lessons, chat, progress and members.
 * Naelao draws the pages on a separate address, takes payment and lets only paying members in. The extension supplies
 * words and rows only, never HTML, script or style. */

export interface ExtensionSite {
  title: string;
  intro?: string;
  tables: { products: string; lessons: string; chat: string; progress: string; members: string };
}

/** The columns each table must have. Naelao reads and writes these names. */
export const EXTENSION_SITE_COLUMNS: Record<keyof ExtensionSite["tables"], readonly string[]> = {
  products: ["id", "name", "description", "price_cents", "billing"],
  lessons: ["id", "product_id", "section", "position", "title", "body", "video_url"],
  chat: ["id", "product_id", "author", "body", "outside_content"],
  progress: ["id", "member", "lesson_id", "outside_content"],
  members: ["id", "email", "product_id", "status", "outside_content"],
};
export const EXTENSION_SITE_MAX_PRODUCTS = 20;

export interface ExtensionSiteProduct { id: string; name: string; description: string; priceCents: number; billing: "once" | "monthly" }

const COLUMN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const line = (value: unknown, max: number): value is string => typeof value === "string" && value.trim().length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);

/** Returns the error code for a gadget's `site`, or null when it is acceptable. */
export function extensionSiteProblem(site: unknown): string | null {
  if (!site || typeof site !== "object" || Array.isArray(site)) return "invalid_extension_site";
  const { title, intro, tables, ...rest } = site as Record<string, unknown>;
  if (Object.keys(rest).length || !line(title, 80) || (intro !== undefined && !line(intro, 600))) return "invalid_extension_site";
  if (!tables || typeof tables !== "object" || Array.isArray(tables)) return "invalid_extension_site";
  const names = Object.keys(EXTENSION_SITE_COLUMNS);
  const given = tables as Record<string, unknown>;
  if (Object.keys(given).length !== names.length || !names.every(name => typeof given[name] === "string" && COLUMN.test(given[name] as string))
    || new Set(Object.values(given)).size !== names.length) return "invalid_extension_site";
  return null;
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
