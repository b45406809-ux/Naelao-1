import { describe, expect, it } from "vitest";
import { addonState, askWord, blockWords, found, interleave, needsReview, niceName, pageDraft, pagePreview, readStorage, templatePrice, updateAsks } from "./addons";

const MB = 1024 * 1024;
describe("add-on words", () => {
  it("says what is asked in plain words", () => {
    expect(askWord("blackboard.read")).toBe("read the notes bots share");
    expect(askWord("contacts:read_all")).toBe("contacts, read all");
    expect(niceName("ext_space_notes")).toBe("Space notes");
    expect(blockWords("installation_must_be_disabled")).toMatch(/Pause/);
    expect(blockWords(null)).toMatch(/another version/);
  });
  it("reviews anything signed or that wants folders", () => {
    expect(needsReview({ requested_shared_filesystem: [] })).toBe(false);
    expect(needsReview({ version: "1.0.0", requested_shared_filesystem: [] })).toBe(true);
    expect(needsReview({ requested_shared_filesystem: [{ path: "/a", access: "READ" }] })).toBe(true);
    expect(addonState({ status: "active", publisher_trusted: false })).toBe("blocked");
  });
  it("lists nothing when an update asks for nothing", () => {
    const quiet = { authority_expansion: { permissions: [], capabilities: [] }, dependency_expansion: [], schema_migrations_retained: [], shared_filesystem: { current: [], candidate: [], added: [], removed: [], changed: [] },
      dependencies: { package: { current: [], candidate: [], current_pins: [], candidate_pins: [], status: "same" }, provider_connections: { current: [], candidate: [], added: [], removed: [], changed: [] } } };
    expect(updateAsks(quiet)).toEqual([]);
    expect(updateAsks({ ...quiet, authority_expansion: { permissions: ["files:read"], capabilities: [] } })).toEqual(["New access: files, read"]);
  });
  it("reads storage and refuses another app's answer", () => {
    const body = { appId: "stock", tier: 1, limitBytes: 25 * MB, allocatedBytes: 5 * MB, utilizationPercent: 20, structuredDataUsage: { tableCount: 2, rowCount: 9 } };
    expect(readStorage(body, "stock")).toMatchObject({ kept: "5.0 of 25 MB", percent: 20, rows: 9, fades: true });
    expect(() => readStorage(body, "other")).toThrow();
    expect(() => readStorage({ ...body, limitBytes: 1 }, "stock")).toThrow();
  });
  it("makes a page draft and a preview that can't send", () => {
    expect(pageDraft(" offer ", "<p>", "signup", "email, name email")).toEqual({ slug: "offer", html: "<p>", actions: { signup: { key: "signup", fields: ["email", "name"] } } });
    expect(pageDraft("a", "b", "", "")).toEqual({ slug: "a", html: "b", actions: {} });
    expect(pagePreview("<i>{{NAELAO_ACTION_TOKEN:signup}}</i>")).toContain("form-action 'none'");
    expect(pagePreview("{{NAELAO_ACTION_TOKEN:signup}}")).not.toContain("TOKEN");
  });
  it("prices, mixes and searches", () => {
    expect(templatePrice({ price_cents: 0 })).toBe("Free");
    expect(templatePrice({ price_cents: 1250 })).toBe("$12.50");
    expect(interleave([1, 2, 3], [4], [5, 6])).toEqual([1, 4, 5, 2, 6, 3]);
    expect(found("inbox week", "Weekly inbox summary")).toBe(true);
  });
});
