import { describe, expect, it } from "vitest";
import type { ConnectorInfo, DirectoryApp } from "@/lib/api";
import { appId, appList, catalogueNote, fullAddress, grantApps, isAppId, splitList, whoUses } from "./apps";

const own = (id: string, extra: Partial<ConnectorInfo> = {}): ConnectorInfo => ({ id, name: id, category: "x", status: "available", summary: "", ...extra });
const found = (id: string, extra: Partial<DirectoryApp> = {}): DirectoryApp => ({ id, slug: id, name: id, provider: "composio", categories: [], ...extra });

describe("appList", () => {
  it("puts broken sign-ins first, then connected, and keeps the rest apart", () => {
    const list = appList([own("whop"), own("gmail", { connected: true }), own("xero", { needs_reconnect: true })], [found("asana")], "", "popular");
    expect(list.connected.map((item) => item.id)).toEqual(["xero", "gmail"]);
    expect(list.more.map((item) => item.id)).toEqual(["whop", "asana"]);
  });
  it("drops repeats, our own apps from the catalogue and what is not out yet", () => {
    const list = appList([own("whop"), own("soon", { status: "coming_soon" })], [found("a", { slug: "s" }), found("b", { slug: "s" }), found("c", { curated_as: "whop" }), found("whop")], "", "popular");
    expect(list.more.map((item) => item.id)).toEqual(["whop", "a"]);
  });
  it("filters our own apps by the words and sorts by name when asked", () => {
    expect(appList([own("zoom"), own("asana")], [], "ZOO", "popular").more.map((item) => item.id)).toEqual(["zoom"]);
    expect(appList([own("zoom"), own("asana")], [], "", "name").more.map((item) => item.id)).toEqual(["asana", "zoom"]);
  });
});
it("says when the list is short, but not for a source that was never set up", () => {
  expect(catalogueNote([{ provider: "composio", available: true }, { provider: "pipedream", available: false, reason: "not_configured" }])).toBeNull();
  expect(catalogueNote([{ provider: "composio", available: true }, { provider: "pipedream", available: false, reason: "error" }])).toMatch(/missing/);
  expect(catalogueNote([{ provider: "composio", available: false }])).toMatch(/switched off/);
});
it("names who may use an app", () => {
  const bots = [{ id: "1", name: "Mara" }, { id: "2", name: "Iva" }, { id: "3", name: "Rio" }];
  const no = (id: string) => ({ app_key: "gmail", project_id: id, personal: false, level: "no_access" as const });
  const app = { key: "gmail", personal: false };
  expect(whoUses(app, bots, [])).toBe("All bots");
  expect(whoUses(app, bots, [no("3")])).toBe("Mara and Iva");
  expect(whoUses(app, bots, [no("1"), no("2"), no("3")])).toBe("No bots");
  expect(whoUses({ ...app, personal: true }, bots, [no("1")])).toBe("All bots");
});
it("lists only apps that are switched on", () => {
  const rights = { levels: [], default_level: "read_write" as const, can_edit_business: true, can_edit_personal: true, grants: [], apps: [{ key: "gmail", provider: "composio", enabled: true }, { key: "x", provider: "composio", enabled: false }] };
  expect(grantApps(rights, [own("gmail", { name: "Gmail", scope_model: "user" })])).toEqual([{ key: "gmail", name: "Gmail", logo: undefined, personal: true }]);
});
it("tidies what people type", () => {
  expect(appId("3 Acme Books!")).toBe("acme_books");
  expect(isAppId("a")).toBe(false);
  expect(isAppId("acme_books")).toBe(true);
  expect(splitList("read, write  admin")).toEqual(["read", "write", "admin"]);
  expect(fullAddress("acme.com/login")).toBe("https://acme.com/login");
  expect(fullAddress("http://a.b")).toBe("http://a.b");
});
