/**
 * Spec P29.02: once a run holds private data and has read text someone else could write, a web address the Bot put together itself is not
 * opened freely, because the address can carry private data out. An address a person typed, or one that came back
 * unchanged from a search or a page, stays free unless it carries private data; so does a site's front page with
 * nothing else in it. Code decides this from where an address was seen; no model judges it.
 */
import { checkExfilTaint, type TaintSource } from "@naelao/security";

const TYPING = "typing:";
export const TYPING_REFUSAL = "typing_blocked: this page is on a site no person named, and this run holds private data and has "
  + "read outside text, so nothing was typed into it. Tell the person which page you wanted to fill in and why.";
export const MADE_UP_REFUSAL = "made_up_address_blocked: this web address was not given by a person or found on a page or "
  + "in a search, and it was built after reading outside text, so it was not opened. Open an address exactly as you "
  + "found it, or tell the person which address you wanted and why.";

/** What the person is asked, in words they can act on: the whole address, or the site. The app reads these two
 *  sentences to say the same in the person's language (shell `ui/chat/cards.tsx`). */
export function heldReason(held: readonly string[]): string {
  return isTyping(held)
    ? `The bot wants to type into a page on ${held[0]!.slice(held[0]!.lastIndexOf(":") + 1)}, a site you did not name, so what it types goes to that site.`
    : `The bot put this web address together itself after reading outside text, so it could carry your private data: ${held.join(" ")}`;
}

/** Where a run stands before it reads anything. */
export interface RunOrigin {
  /** A helper's brief is written by a bot, and it starts out having read outside text. */
  helper?: boolean;
  /** The task was written by the voice model in a live call. Read like a helper's brief. */
  voiceBrief?: boolean;
  /** Started by a stranger's email or message, or by a connected app's event. */
  stranger?: boolean;
  /** Nobody is there to answer: an address that would ask is refused instead. */
  unattended?: boolean;
  /** A helper only: false when its parent held no private data, so its brief carries none. */
  parentPrivate?: boolean;
  /** Addresses the parent run could itself have opened, handed to its helper. */
  vouched?: readonly string[];
}

export interface AddressState {
  outside: boolean;
  /** Memory, earlier chat, files, connected apps or anything else private has reached this run. */
  holdsPrivate: boolean;
  unattended: boolean;
  typed: Set<string>;
  found: Set<string>;
  approved: Set<string>;
  private: TaintSource[];
  /** The host each open browser page is on, by its session. */
  pages: Map<string, string>;
  /** Browser sessions opened with a website login the person saved. */
  savedLogins: Set<string>;
}

const WEB_OPERATIONS = new Set(["fetch_page", "extract_content", "download_file", "browser.navigate"]);
/** Operations whose answer is written, wholly or partly, by someone else. */
const OUTSIDE_OPERATIONS = /^(?:fetch_page|extract_content|search|download_file|mcp\.call|mail\.(?:read|inbox)|phone\.(?:read|inbox)|attachment\.read|knowledge\.search(?:_brief)?|thread\.(?:read|search)|browser\.(?:navigate|observe|click|type|select|press|scroll|extract|screenshot|see|reflex))$/;
/** The only operations whose answers bring nothing private into a run: the public web, and the Bot's own planning
 *  and writing. Every other answer counts as private, so a new tool is private until it is listed here. */
const PUBLIC_OPERATIONS = /^(?:search|fetch_page|extract_content|download_file|tools\.(?:search|describe)|Discover|plan\.[a-z_]+|ui\.render|Write|Edit|Bash|Naelao|browser\.[a-z_]+)$/;
/** A helper's answer is outside text too, but its addresses are a bot's words, so they are not counted as found. */
const HELPER_OPERATIONS = /^(?:Delegate|agent\.[a-z_]+|engine\.plan_and_delegate_goal)$/;
const NETWORK_WORD = /(?:^|[\s;&|()`"'])(?:curl|fetch-md|wget)(?=[\s"'])|\b(?:fetch_page|extract_content|download_file|browser\.navigate)\b/;
const FULL_ADDRESS = /https?:\/\/[^\s"'<>`)\]}|\\]+/gi;
/** A typed address often has no scheme: "example.com/pricing". */
const BARE_ADDRESS = /(?<![@\w./-])(?:[a-z0-9-]+\.)+[a-z]{2,24}(?:\/[^\s"'<>`)\]}|\\]*)?/gi;
const ADDRESS_WORD = /"(https?:\/\/[^"]*)"|'(https?:\/\/[^']*)'|(https?:\/\/(?:\$\([^)]*\)|`[^`]*`|[^\s"'<>|;\\])+)/gi;
const MAX_PRIVATE_CHARS = 400_000;

/** The same page written two ways is one address: scheme, "www.", a trailing slash and a fragment do not count. */
export function normalizeAddress(raw: string): string | undefined {
  const trimmed = raw.replace(/[.,;:!?]+$/, "");
  try {
    const url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    return `${url.host.toLowerCase().replace(/^www\./, "")}${url.pathname.replace(/\/+$/, "")}${url.search}`;
  } catch {
    return undefined;
  }
}

export function addressesIn(text: string): string[] {
  const out = new Set<string>();
  for (const pattern of [FULL_ADDRESS, BARE_ADDRESS]) {
    for (const [raw] of text.matchAll(pattern)) {
      const address = normalizeAddress(raw);
      if (address) out.add(address);
    }
  }
  return [...out];
}

export function createAddressState(origin: RunOrigin, given: { goal: string; personMessages: readonly string[]; memory?: string; earlierChat?: boolean }): AddressState {
  const state: AddressState = {
    outside: Boolean(origin.helper || origin.voiceBrief || origin.stranger),
    holdsPrivate: Boolean(given.memory || given.earlierChat || origin.voiceBrief || (origin.helper && origin.parentPrivate !== false)),
    unattended: Boolean(origin.unattended || origin.stranger),
    typed: new Set(), found: new Set(), approved: new Set(), private: [], pages: new Map(), savedLogins: new Set(),
  };
  // A stranger's words and a helper's brief are not the person typing.
  const goal = origin.stranger ? state.found : origin.helper || origin.voiceBrief ? undefined : state.typed;
  if (goal) for (const address of addressesIn(given.goal)) goal.add(address);
  for (const address of origin.vouched ?? []) state.found.add(address);
  // In a run a stranger started, the chat's "user" messages are the stranger's.
  for (const text of origin.stranger ? [] : given.personMessages) for (const address of addressesIn(text)) state.typed.add(address);
  if (given.memory) {
    state.private.push({ label: "memory", text: given.memory });
    for (const address of addressesIn(given.memory)) state.found.add(address);
  }
  return state;
}

const asText = (value: unknown): string => typeof value === "string" ? value : JSON.stringify(value) ?? "";

/** Call after an operation succeeds. */
export function noteResult(state: AddressState, name: string, params: Record<string, unknown>, output: unknown): void {
  if (name.startsWith("browser.")) notePage(state, params, output);
  const shell = /^(?:Bash|Naelao)/.test(name) && NETWORK_WORD.test(asText(params["commands"] ?? params["command"] ?? params["cmd"] ?? ""));
  const outside = OUTSIDE_OPERATIONS.test(name);
  if (outside || shell || HELPER_OPERATIONS.test(name)) state.outside = true;
  // A page opened with a saved website login shows that account.
  const isPrivate = !PUBLIC_OPERATIONS.test(name) || (name.startsWith("browser.") && Boolean(params["connection_id"]));
  if (isPrivate) state.holdsPrivate = true;
  if (!outside && !isPrivate) return;
  const text = asText(output);
  if (isPrivate) {
    state.private.push({ label: name, text: text.slice(0, 100_000) });
    let total = state.private.reduce((sum, source) => sum + source.text.length, 0);
    while (total > MAX_PRIVATE_CHARS && state.private.length > 1) total -= state.private.shift()!.text.length;
  }
  if (!outside) return;
  // An answer that repeats what was asked (a search echoing its words) found nothing new.
  const asked = new Set(addressesIn(asText(params)));
  for (const address of addressesIn(text)) if (!asked.has(address)) state.found.add(address);
}

const hostOf = (address: string): string => address.split(/[/?]/)[0]!;

function notePage(state: AddressState, params: Record<string, unknown>, output: unknown): void {
  const result = output as { session_id?: unknown; url?: unknown; result?: { session_id?: unknown; url?: unknown } } | null;
  const session = result?.session_id ?? result?.result?.session_id ?? params["session_id"];
  if (typeof session !== "string") return;
  if (params["connection_id"]) state.savedLogins.add(session);
  const url = result?.url ?? result?.result?.url ?? params["url"];
  const address = typeof url === "string" ? normalizeAddress(url) : undefined;
  if (address) state.pages.set(session, hostOf(address));
}

/**
 * Typing sends data to whoever runs the page, however the Bot got there: a planted link opens freely because the Bot
 * did not build it. So typing asks unless a person named the site, saved a login for it, or the Space allows it.
 */
function typingTarget(state: AddressState, name: string, params: Record<string, unknown>, allowedHosts: readonly string[]): string | undefined {
  const reflex = name === "browser.reflex" && /"type":"(?:type|select)"/.test(asText(params["candidates"]));
  if (name !== "browser.type" && name !== "browser.select" && !reflex) return undefined;
  const session = String(params["session_id"] ?? "");
  const host = state.pages.get(session);
  if (state.savedLogins.has(session)) return undefined;
  if (host && (allowedHosts.includes(host) || [...state.typed].some((address) => hostOf(address) === host))) return undefined;
  return `${TYPING}${session}:${host ?? "unknown"}`;
}

/** A site's front page: nothing in it that the Bot could have filled with data. */
function isFrontPage(url: URL): boolean {
  if (url.pathname !== "/" || url.search || url.port || url.username || url.password) return false;
  const labels = url.hostname.toLowerCase().replace(/^www\./, "").split(".");
  return labels.length === 2 || (labels.length === 3 && labels[2]!.length === 2 && /^(?:co|com|org|net|ac|gov|edu)$/.test(labels[1]!));
}

/** Page 2 of a list the person named: the same address as one seen on a site they typed, with a page number up to
 *  999 added or changed. A number can carry nothing to a site the person did not already choose. */
function isNextPage(state: AddressState, url: URL): boolean {
  const host = url.host.toLowerCase().replace(/^www\./, "");
  if (![...state.typed].some((address) => hostOf(address) === host)) return false;
  const bases: string[] = [];
  for (const name of ["page", "p"]) {
    const values = url.searchParams.getAll(name);
    if (values.length !== 1 || !/^[1-9]\d{0,2}$/.test(values[0]!)) continue;
    const without = new URL(url);
    without.searchParams.delete(name);
    bases.push(without.href);
  }
  if (/\/page\/[1-9]\d{0,2}\/?$/.test(url.pathname)) {
    const without = new URL(url);
    without.pathname = url.pathname.replace(/\/page\/\d+\/?$/, "");
    bases.push(without.href);
  }
  return bases.some((base) => {
    const address = normalizeAddress(base)!;
    return state.typed.has(address) || state.found.has(address);
  });
}

/** True when the address may be opened without a person. */
export function mayOpen(state: AddressState, raw: string, allowedHosts: readonly string[] = []): boolean {
  if (!state.outside || !state.holdsPrivate) return true;
  const address = normalizeAddress(raw);
  // Built while the command runs: nothing can check what will be in it.
  if (/\$[({A-Za-z_]|`/.test(raw)) return false;
  if (!address) return true; // The egress layer refuses an address it cannot read.
  if (state.approved.has(address) || state.typed.has(address)) return true;
  let url: URL;
  try { url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { return true; }
  if (allowedHosts.includes(url.hostname.toLowerCase())) return true;
  if (isNextPage(state, url)) return true;
  if (!isFrontPage(url) && !state.found.has(address)) return false;
  return !checkExfilTaint(url, state.private.filter((source) => !source.text.includes(raw))).tainted;
}

const ADDRESS_FIELD = /(?:url|uri|link|website|domain)s?$/i;

/**
 * Values in a connected app call that are web addresses, which the app's service may open: a whole value (or a list
 * of them) starting http(s)://, or a bare domain in a field named for one. Words that merely mention an address, such
 * as a search of the person's own mail, are not addresses being opened.
 */
function addressValues(value: unknown, field = "", depth = 0): string[] {
  if (depth > 6 || value === null || value === undefined) return [];
  if (typeof value === "string") {
    const parts = value.trim().split(/[\s,]+/).filter(Boolean);
    const isAddress = (part: string) => /^(?:https?:)?\/\//i.test(part)
      || (ADDRESS_FIELD.test(field) && /^(?:[a-z0-9-]+\.)+[a-z]{2,24}(?:[/?#:].*)?$/i.test(part));
    return parts.length && parts.every(isAddress) ? parts.map((part) => part.replace(/^\/\//, "https://")) : [];
  }
  if (typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, item]) => addressValues(item, Array.isArray(value) ? field : key, depth + 1));
}

/** The addresses an action would open, read from its parameters or its command text. */
export function addressesOpened(name: string, params: Record<string, unknown>): string[] {
  if (WEB_OPERATIONS.has(name)) return typeof params["url"] === "string" && params["url"] ? [params["url"]] : [];
  if (name === "mcp.call") return addressValues([params["params"], params["params_list"]]);
  if (!/^(?:Bash|Naelao)/.test(name)) return [];
  const command = params["commands"] ?? params["command"] ?? params["cmd"];
  if (typeof command !== "string" || !NETWORK_WORD.test(command)) return [];
  return [...command.matchAll(ADDRESS_WORD)].map((match) => (match[1] ?? match[2] ?? match[3])!.replace(/[})\]]+$/, ""));
}

/** What this action may not do by itself: addresses the Bot built, or typing into a page on a site nobody named. */
export function heldBack(state: AddressState, name: string, params: Record<string, unknown>, allowedHosts: readonly string[] = []): string[] {
  if (!state.outside || !state.holdsPrivate) return [];
  const typing = typingTarget(state, name, params, allowedHosts);
  if (typing) return state.approved.has(typing) ? [] : [typing];
  return addressesOpened(name, params).filter((address) => !mayOpen(state, address, allowedHosts));
}

export const isTyping = (held: readonly string[]): boolean => held.some((item) => item.startsWith(TYPING));

export function approveHeld(state: AddressState, held: readonly string[]): void {
  for (const item of held) {
    const address = item.startsWith(TYPING) ? item : normalizeAddress(item);
    if (address) state.approved.add(address);
  }
}

/** What a helper may treat as found: the addresses in its brief that its parent could itself have opened. */
export function vouchedAddresses(state: AddressState | undefined, brief: string): string[] {
  const all = addressesIn(brief);
  return (state ? all.filter((address) => mayOpen(state, address)) : all).slice(0, 100);
}
