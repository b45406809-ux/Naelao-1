import { describe, expect, it } from "vitest";
import type { RuntimeCatalogueEntry } from "@/lib/api";
import { capWords, costWords, limitLine, operationWord, readBudget, runtimeChoices, setupWords, spent, wantedTargets, wantedTitle } from "./addon-access";
import { lockWords } from "./locks";

const table = { id: "stock", kind: "structured_data" as const, apiVersion: "1.0", scope: "project", binding: { gadgetId: "ext_stock_list", tables: ["items"] }, operations: [{ id: "row.read", meteringUnit: "request" }], limits: { requestsPerMinute: 60, maxConcurrent: 2, maxBytesPerOperation: 1_048_576 } };

describe("what an add-on may use", () => {
  it("says the state in plain words", () => {
    expect(setupWords("active", [table])).toBe("On");
    expect(setupWords("staging", [table])).toBe("Waiting for your OK");
    expect(setupWords("staging", [])).toBe("Setup didn't finish");
    expect(setupWords("disabled", [])).toBe("Paused");
  });
  it("names what it wants, and the signed limits", () => {
    expect(wantedTitle({ kind: "structured_data", gadget_id: "ext_stock_list" })).toBe("Use the data in Stock list");
    expect(wantedTargets({ requested_tables: ["price_list"], requested_workflows: [], requested_publications: ["rate_sheet"] })).toEqual(["price list", "rate sheet"]);
    expect(operationWord("row.read")).toBe("Row read");
    expect(limitLine([table], "stock")).toBe("At most 60 times a minute, 1 MB each time.");
    expect(limitLine("broken", "stock")).toBeNull();
    expect(costWords()).toMatch(/no fixed price/);
  });
  it("checks a budget before it is sent", () => {
    expect(readBudget("50", "2000")).toEqual({ run: 50, month: 2000 });
    expect(readBudget("50", "20")).toHaveProperty("problem");
    for (const bad of ["", "0", "1.5", "20000000"]) expect(readBudget(bad, "2000")).toHaveProperty("problem");
  });
  it("reads what was spent", () => {
    const credit_usage = { window_start: "", unit: "internal_credits" as const, settled_credits: 1200, held_credits: 300, monthly_cap: 2000, remaining_credits: 500, budget_revision: 1 };
    expect(spent({ credit_usage })).toEqual({ line: "1,200 of 2,000 credits used this month, 300 set aside for runs under way", percent: 75 });
    expect(spent({ credit_usage: { ...credit_usage, monthly_cap: null, held_credits: 0 } })).toEqual({ line: "1,200 credits used this month", percent: null });
    expect(capWords("reached").tone).toBe("bad");
    expect(capWords(null).text).toBe("No limit is set yet");
  });
  it("offers only computers that are set up here", () => {
    const image = (id: string, more: Partial<RuntimeCatalogueEntry> = {}): RuntimeCatalogueEntry => ({ id, name: id, description: "", category: "", available: true, install_manifest: { id: `ext_${id}`, containers: [{ id: "main", image: "x", resources: { memoryMb: 4096, cpuCores: 2, timeoutSeconds: 60 } }] }, ...more });
    const list = runtimeChoices([image("a"), image("b"), image("c", { plan_available: false }), image("d", { available: false }), image("e", { install_manifest: {} })], new Set(["ext_b"]));
    expect(list.map((item) => [item.id, item.state])).toEqual([["a", "ready"], ["b", "added"], ["c", "plan"], ["e", "unknown"]]);
    expect(list[0]!.size).toBe("2 CPU, 4 GB memory");
  });
  it("only speaks up when someone else holds a part", () => {
    expect(lockWords({ status: 409 })).toMatch(/Someone else/);
    expect(lockWords({ status: 503 })).toBeNull();
    expect(lockWords(null)).toBeNull();
  });
});
