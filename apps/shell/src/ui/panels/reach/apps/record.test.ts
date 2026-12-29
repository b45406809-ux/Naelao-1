import { describe, expect, it } from "vitest";
import { actionFor, addStep } from "./record";

const item = (name: string, permittedActions: Array<"click" | "type" | "select"> = ["type"]) => ({ handle: "h", role: "textbox", name, frameId: "f", enabled: true, permittedActions });
const act = (type: "click" | "type" | "scroll") => ({ actionId: "a", observationRevision: "r", type, handle: "h", text: "secret words" });

describe("recording a job on a website", () => {
  it("keeps where you typed, never what you typed", () => {
    const { steps } = addStep([{ type: "navigate" }], act("type"), item("Order number"));
    expect(steps[1]).toEqual({ type: "type", target: { role: "textbox", name: "Order number" }, parameter: "input_1" });
    expect(JSON.stringify(steps)).not.toContain("secret words");
  });
  it("stops at passwords and codes", () => {
    for (const name of ["Password", "One-time code", "Verification code"]) expect(addStep([], act("type"), item(name))).toEqual({ steps: [], stop: true });
  });
  it("leaves out scrolling and anything past the limit", () => {
    expect(addStep([], act("scroll"), item("x")).steps).toHaveLength(0);
    expect(addStep(Array.from({ length: 31 }, () => ({})), act("click"), item("x")).steps).toHaveLength(31);
  });
  it("types before it clicks", () => {
    expect(actionFor(item("a", ["click", "type"]))).toBe("type");
    expect(actionFor(item("a", ["click"]))).toBe("click");
  });
});
