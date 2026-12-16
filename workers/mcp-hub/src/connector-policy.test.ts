import { describe, expect, it } from "vitest";
import { missingToolScopes, resolveScopedConnector } from "./connector-policy";

describe("connector policy", () => {
  it("switches a logical alias target without changing caller code", () => {
    const execution = { projectId: "project-1", userId: "alice" };
    const before = resolveScopedConnector([{ connectorId: "gmail-old", scope: "space_shared" }], execution);
    const after = resolveScopedConnector([{ connectorId: "gmail-new", scope: "space_shared" }], execution);
    expect(before?.connectorId).toBe("gmail-old");
    expect(after?.connectorId).toBe("gmail-new");
  });

  it("does not expose user-personal connectors to background execution", () => {
    const selected = resolveScopedConnector([
      { connectorId: "alice-private", scope: "user_personal", userId: "alice" },
      { connectorId: "company", scope: "space_shared" },
    ], { projectId: "project-1" });
    expect(selected?.connectorId).toBe("company");
  });

  it("detects a missing write grant before dispatch", () => {
    expect(missingToolScopes("send_email", ["email.read"])).toEqual(["email.send"]);
  });
});

describe("tool scope classification (D11.M6.2)", () => {
  it("lets read-only tools through without a grant when the server annotates them", () => {
    expect(missingToolScopes("anything_at_all", [], { readOnlyHint: true })).toEqual([]);
  });

  it("requires the named scope for a known destructive tool", () => {
    expect(missingToolScopes("delete_calendar_event", ["email.send"])).toEqual(["calendar.events.write"]);
    expect(missingToolScopes("delete_calendar_event", ["calendar.events.write"])).toEqual([]);
  });

  it("maps a Composio slug for a known write to its scope", () => {
    expect(missingToolScopes("GMAIL_SEND_EMAIL", ["email.read"])).toEqual(["email.send"]);
    expect(missingToolScopes("GMAIL_SEND_EMAIL", ["email.send"])).toEqual([]);
  });

  it("treats an unknown tool with no annotations as a write (fail closed)", () => {
    expect(missingToolScopes("WHOP_CREATE_PRODUCT", ["email.send"])).toEqual(["tool.write"]);
    expect(missingToolScopes("WHOP_CREATE_PRODUCT", ["tool.write"])).toEqual([]);
  });

  it("does not let a destructiveHint annotation pass without a grant", () => {
    expect(missingToolScopes("purge_all", [], { destructiveHint: true })).toEqual(["tool.destructive"]);
    expect(missingToolScopes("purge_all", ["tool.destructive"], { destructiveHint: true })).toEqual([]);
  });

  it("does not trust a readOnlyHint when a destructiveHint is also set", () => {
    expect(missingToolScopes("odd", [], { readOnlyHint: true, destructiveHint: true })).toEqual(["tool.destructive"]);
  });

  it("recognises read verbs in provider slugs without a grant", () => {
    expect(missingToolScopes("NOTION_LIST_DATABASES", [])).toEqual([]);
    expect(missingToolScopes("WHOP_GET_MEMBERSHIP", [])).toEqual([]);
    expect(missingToolScopes("WHOP_GET_OR_CREATE_MEMBER", [])).toEqual(["tool.write"]);
  });
});
