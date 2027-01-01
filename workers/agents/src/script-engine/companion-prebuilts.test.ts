import { describe, expect, it } from "vitest";
import { companionPrebuilts, mergeMissingPrebuilt } from "./agent-config.js";
import { PREBUILT_SCRIPTS } from "./prebuilt/index.js";

describe("partner tools for existing bots", () => {
  it("reach a bot that sets up projects, and no other", () => {
    const desk = { prebuilt: ["workspace-admin"] } as never;
    const merged = mergeMissingPrebuilt(desk, companionPrebuilts(desk)).merged.prebuilt;
    expect(merged.flatMap((name) => Object.keys(PREBUILT_SCRIPTS[name]!.operations))).toContain("partner.invite");
    expect(companionPrebuilts({ prebuilt: ["web-search"] } as never)).toEqual([]);
  });
});
