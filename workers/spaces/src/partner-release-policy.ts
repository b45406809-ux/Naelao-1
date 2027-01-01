import type { ExtensionManifest } from "@naelao/agent-sdk";

/**
 * What a partner's release may contain when it crosses to another customer (master spec Part 33, P33.02).
 *
 * The partner must never be able to get a customer's data, so nothing of the partner's that runs or reaches out
 * crosses: pages are plain HTML from an allowlist, data tables and business actions run in the host, and there are
 * no scripts, channel handlers, connections, shared files, dependencies or outside addresses. An allowlist, not a
 * blocklist: anything not named here is refused.
 */
const MANIFEST_KEYS = new Set(["id", "releaseVersion", "type", "declaredPermissions", "capabilityRequirements", "gadgets",
  "daemons", "commands", "bundle", "settingsSchema", "settingsActivation", "channels", "containers", "shared_filesystem",
  "widgetSubscriptions", "dependencies", "resourceRequirements"]);
const EMPTY_KEYS = ["daemons", "commands", "channels", "containers", "shared_filesystem", "widgetSubscriptions", "dependencies",
  "resourceRequirements"] as const;
const BUNDLE_KEYS = new Set(["schemaVersion", "kind", "id", "version", "primitives", "workerRoles", "connections", "knowledge"]);
const CAPABILITIES = new Set(["extension.project_canvas", "extension.gadget.read", "extension.gadget.business_action",
  "extension.settings.read", "extension.settings.configure"]);
const SETTINGS_PERMISSIONS = new Set(["extension.settings.read", "extension.settings.configure"]);

const TAGS = new Set(("html head body title meta style main section article header footer nav aside div span p h1 h2 h3 h4 h5 h6 " +
  "ul ol li dl dt dd table caption thead tbody tfoot tr th td colgroup col strong em b i u s small sub sup code pre " +
  "blockquote br hr label figure figcaption time mark abbr details summary").split(" "));
const ATTRIBUTES = new Set(["class", "id", "role", "title", "lang", "dir", "colspan", "rowspan", "scope", "charset", "name",
  "content", "style", "open", "datetime"]);
const SAFE_META_NAMES = new Set(["viewport", "color-scheme", "description"]);
const ATTRIBUTE = /\s+([A-Za-z_:][A-Za-z0-9_.:-]*)(?:\s*=\s*(?:"([^"<>]*)"|'([^'<>]*)'|([^\s"'=<>`/]+)))?/y;

/** CSS that cannot fetch anything: no url(), no @import or other at-rules that load, no escapes that could spell them. */
function unsafeCss(css: string): boolean {
  return /\\|url\s*\(|image\s*\(|image-set|@import|@font-face|@namespace|expression\s*\(|<|\/\/|:\/\//i.test(css);
}

/** Returns why the page is refused, or null. Reads tag by tag; every "<" must start something on the allowlist. */
export function partnerPageProblem(html: string): string | null {
  let at = 0;
  while ((at = html.indexOf("<", at)) !== -1) {
    const doctype = /<!doctype\s+html\s*>/iy;
    doctype.lastIndex = at;
    if (doctype.test(html)) { at = doctype.lastIndex; continue; }
    const open = /<(\/?)([A-Za-z][A-Za-z0-9-]*)/y;
    open.lastIndex = at;
    const match = open.exec(html);
    if (!match) return "markup_not_allowed";
    const closing = match[1] === "/", tag = match[2]!.toLowerCase();
    if (!TAGS.has(tag)) return `tag_not_allowed:${tag}`;
    let next = open.lastIndex;
    const attributes = new Map<string, string>();
    for (;;) {
      ATTRIBUTE.lastIndex = next;
      const attribute = ATTRIBUTE.exec(html);
      if (!attribute) break;
      const name = attribute[1]!.toLowerCase();
      if (closing || (!ATTRIBUTES.has(name) && !/^(?:aria|data)-[a-z0-9-]+$/.test(name))) return `attribute_not_allowed:${name}`;
      attributes.set(name, attribute[2] ?? attribute[3] ?? attribute[4] ?? "");
      next = ATTRIBUTE.lastIndex;
    }
    const end = /\s*\/?>/y;
    end.lastIndex = next;
    if (!end.test(html)) return "markup_not_allowed";
    at = end.lastIndex;
    const style = attributes.get("style");
    // "&" can spell any character inside an attribute, so an inline style may not use it.
    if (style !== undefined && (style.includes("&") || unsafeCss(style))) return "style_not_allowed";
    if (tag === "meta" && !attributes.has("charset") && !SAFE_META_NAMES.has((attributes.get("name") ?? "").toLowerCase()))
      return "meta_not_allowed";
    if (tag === "style" && !closing) {
      const close = /<\/style\s*>/ig;
      close.lastIndex = at;
      const found = close.exec(html);
      if (!found || unsafeCss(html.slice(at, found.index))) return "style_not_allowed";
      at = close.lastIndex;
    }
  }
  return null;
}

/** Why a signed release may not cross to another customer. Empty means it may. `pages` maps artifact path to HTML. */
export function partnerReleaseProblems(manifest: ExtensionManifest, pages: Record<string, string>): string[] {
  const problems: string[] = [];
  const raw = manifest as unknown as Record<string, unknown>;
  for (const key of Object.keys(raw)) if (!MANIFEST_KEYS.has(key)) problems.push(`manifest_field_not_allowed:${key}`);
  for (const key of EMPTY_KEYS) {
    const value = raw[key];
    if (value !== undefined && (!Array.isArray(value) || value.length > 0)) problems.push(`not_allowed:${key}`);
  }
  const bundle = manifest.bundle;
  if (!bundle) return [...problems, "bundle_required"];
  for (const key of Object.keys(bundle)) if (!BUNDLE_KEYS.has(key)) problems.push(`bundle_field_not_allowed:${key}`);
  for (const key of ["workerRoles", "connections", "knowledge"] as const) if (bundle[key]?.length) problems.push(`not_allowed:${key}`);
  for (const part of bundle.primitives) {
    if (part.kind !== "canvas" && part.kind !== "gadget") problems.push(`not_allowed:${part.kind}`);
    // A dynamic page is one that runs code on a server.
    if (part.kind === "canvas" && (part.dynamicPage || part.layout !== "CanvasMount")) problems.push("not_allowed:dynamic_page");
  }
  for (const capability of manifest.capabilityRequirements) if (!CAPABILITIES.has(capability)) problems.push(`capability_not_allowed:${capability}`);
  const actionPermissions = new Set([
    ...bundle.primitives.flatMap(part => part.kind === "gadget" ? (part.businessActions ?? []).map(action => action.permission) : []),
    ...(manifest.gadgets ?? []).flatMap(gadget => (gadget.businessActions ?? []).map(action => action.permission)),
  ]);
  for (const permission of manifest.declaredPermissions)
    if (!SETTINGS_PERMISSIONS.has(permission) && !actionPermissions.has(permission)) problems.push(`permission_not_allowed:${permission}`);
  for (const [path, source] of Object.entries(pages)) {
    if (!path.endsWith(".html")) { problems.push(`file_not_allowed:${path}`); continue; }
    const problem = partnerPageProblem(source);
    if (problem) problems.push(`${problem}:${path}`);
  }
  return [...new Set(problems)];
}
