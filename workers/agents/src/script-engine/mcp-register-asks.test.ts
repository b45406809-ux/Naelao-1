// D11.M1.1: a bot never activates a new outside server on its own, whatever the approval mode.
import { describe, expect, it } from "vitest";
import { hitlGate } from "./loop.js";

describe("mcp.register always asks", () => {
  const gate = (name: string) => hitlGate(name, {}, new Set(), "gate_listed", new Set(), undefined, "run", "session", [], new Map(), "fp");

  it("needs a person even when nothing is listed for approval", async () => {
    await expect(gate("mcp.register")).resolves.toMatchObject({ verdict: "denied", reason: "approval service unavailable" });
    await expect(gate("mcp.list_servers")).resolves.toMatchObject({ verdict: "proceed" });
  });
});
