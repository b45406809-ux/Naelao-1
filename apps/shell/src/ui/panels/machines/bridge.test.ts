import { describe, expect, it } from "vitest";
import type { BusinessActionDefinition } from "../work/app-actions";
import { actionAnswer, prepareReview, readActionAsk, readOldAction, readServerAsk, readSpaceAsk, readTableAsk, readTableSave } from "./bridge";

const action: BusinessActionDefinition = {
  id: "receiveStock", name: "Receive stock", description: "Record a delivery", permission: "inventory.receive", roles: ["owner", "admin"], effects: "transactional_write", idempotency: "required", approval: "none",
  inputSchema: { type: "object", additionalProperties: false, required: ["productId", "quantity", "idempotencyKey"], properties: { productId: { type: "string", minLength: 1, maxLength: 64 }, quantity: { type: "integer", minimum: 1, maximum: 1000 }, idempotencyKey: { type: "string", minLength: 1, maxLength: 64 } } },
  outputSchema: { type: "object", additionalProperties: false, required: ["ok"], properties: { ok: { type: "boolean" } } },
};
const input = { productId: "sku-1", quantity: 4, idempotencyKey: "request-1" };

describe("a change an app asks for", () => {
  it("is tied to an installed app and a known action", () => {
    expect(prepareReview("stock_app", "receiveStock", input, ["stock_app"], [action])).toMatchObject({ appId: "stock_app", action: { id: "receiveStock" }, input });
    expect(() => prepareReview("other_app", "receiveStock", input, ["stock_app"], [action])).toThrow("business_action_app_not_allowed");
    expect(() => prepareReview("stock_app", "adjustEverything", input, ["stock_app"], [action])).toThrow("business_action_not_available");
  });
  it("refuses bad or huge values and fixes exactly what is shown", () => {
    expect(() => prepareReview("stock_app", "receiveStock", [], ["stock_app"], [action])).toThrow("business_action_input_invalid");
    expect(() => prepareReview("stock_app", "receiveStock", { value: "x".repeat(64_001) }, ["stock_app"], [action])).toThrow("business_action_input_too_large");
    expect(prepareReview("stock_app", "receiveStock", { quantity: 4, ignored: undefined }, ["stock_app"], [action]).input).toEqual({ quantity: 4 });
  });
  it("never reports a finished change as failed because its answer is long", () => {
    expect(actionAnswer(true, "x".repeat(64_001))).toMatchObject({ ok: true, result: { result_omitted: true } });
    expect(actionAnswer(false, "nope")).toEqual({ ok: false, error: "nope" });
  });
  it("reads only well-formed asks", () => {
    expect(readActionAsk({ id: "1", appId: "stock_app", operation: "list" }, ["stock_app"])).toMatchObject({ list: true });
    expect(readActionAsk({ id: "1", appId: "stock_app", operation: "invoke", actionId: "receiveStock", input }, ["stock_app"])).toMatchObject({ actionId: "receiveStock" });
    expect(readActionAsk({ id: "1", appId: "other", operation: "list" }, ["stock_app"])).toBeNull();
  });
});

describe("what an app may read", () => {
  it("only the tables it was given", () => {
    const grants = [{ gadgetId: "g", tables: ["jobs"] }];
    expect(readTableAsk({ id: "1", gadgetId: "g", table: "jobs", operation: "list", limit: 5 }, grants)?.query).toEqual({ operation: "list", table: "jobs", limit: 5 });
    expect(readTableAsk({ id: "1", gadgetId: "g", table: "wages", operation: "list" }, grants)).toBeNull();
    expect(readTableAsk({ id: "1", gadgetId: "g", table: "jobs", operation: "list", limit: 201 }, grants)).toBeNull();
    expect(readTableAsk({ id: "1", gadgetId: "g", table: "jobs", operation: "get" }, grants)).toBeNull();
  });
  it("an app of one bot reaches only its own settings", () => {
    const scope = { oneBot: true, ownSettings: true, capabilities: ["extension.settings.read"] };
    expect(readServerAsk({ id: "1", method: "GET", path: "/api/settings" }, scope)).toMatchObject({ path: "/api/settings" });
    expect(readServerAsk({ id: "1", method: "PATCH", path: "/api/settings" }, scope)).toBeNull();
    expect(readServerAsk({ id: "1", method: "GET", path: "/api/data" }, scope)).toBeNull();
  });
  it("a Space app needs the right for each path", () => {
    const scope = { oneBot: false, ownSettings: false, capabilities: ["assistant.phone.read"] };
    expect(readServerAsk({ id: "1", method: "DELETE", path: "/api/data" }, scope)).toMatchObject({ method: "DELETE" });
    expect(readServerAsk({ id: "1", method: "GET", path: "/api/phone-dashboard" }, scope)).not.toBeNull();
    expect(readServerAsk({ id: "1", method: "POST", path: "/api/phone-dashboard" }, scope)).toBeNull();
    expect(readServerAsk({ id: "1", method: "POST", path: "/api/phone-simulate" }, scope)).toBeNull();
    expect(readServerAsk({ id: "1", method: "GET", path: "/mcp" }, scope)).toBeNull();
    expect(readServerAsk({ id: "1", method: "GET", path: "/api/data", query: { a: 1 } }, scope)).toBeNull();
  });
  it("asks a person before bots may wake or share by themselves", () => {
    const input = { projectId: "p", peers: ["q"], dailyLimit: 5 };
    expect(readSpaceAsk({ id: "1", capability: "blackboard.sharing", input }, ["blackboard.sharing"])?.confirm).toEqual({ kind: "share", botId: "p", peers: ["q"], dailyLimit: 5 });
    expect(readSpaceAsk({ id: "1", capability: "blackboard.sharing", input: { ...input, dailyLimit: 51 } }, ["blackboard.sharing"])).toBeNull();
    expect(readSpaceAsk({ id: "1", capability: "blackboard.sharing", input }, [])).toBeNull();
  });
  it("takes flat old-style actions for this bot only", () => {
    expect(readOldAction({ type: "mcp.ui_action", projectId: "p", action: "go", payload: { a: 1 } }, "p")).toEqual({ action: "go", payload: { a: 1 } });
    expect(readOldAction({ type: "mcp.ui_action", projectId: "q", action: "go", payload: {} }, "p")).toBeNull();
    expect(readOldAction({ type: "mcp.ui_action", projectId: "p", action: "go", payload: { a: {} } }, "p")).toBeNull();
  });
});

describe("saving to an add-on's own table", () => {
  const grants = [{ gadgetId: "desk", tables: ["tickets"], operations: ["insert", "update"] }];
  const ask = { id: "r1", gadgetId: "desk", table: "tickets", operation: "insert", record: { title: "Refund" } };
  it("passes only what the add-on declared", () => {
    expect(readTableSave(ask, grants)).toEqual({ id: "r1", gadgetId: "desk", body: { operation: "insert", table: "tickets", record: { title: "Refund" } } });
    expect(readTableSave({ ...ask, operation: "update", recordId: 4 }, grants)?.body.id).toBe(4);
    for (const bad of [{ operation: "delete", recordId: 4, record: undefined }, { table: "other" }, { gadgetId: "other" }, { recordId: 4 }, { record: { text: "x".repeat(40_000) } }])
      expect(readTableSave({ ...ask, ...bad }, grants)).toBeNull();
  });
});
