// D06.4 row "reduced disclosure auto-on above 60 operations". Counted against the real
// ScriptToolSurface construction with a synthetic operation map of exact size, so the boundary
// (60 stays full, 61 turns reduced) is pinned rather than inferred from the live catalogue.
import { describe, expect, it, vi } from "vitest";

const SIZE = { current: 0 };
vi.mock("./prebuilt/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./prebuilt/index.js")>();
  return {
    ...actual,
    buildOperationMap: () => {
      const map = new Map();
      const prebuilt = {
        name: "synthetic-disclosure",
        description: "synthetic",
        requires_tier: 1,
        operations: {},
      };
      for (let i = 0; i < SIZE.current; i++) {
        map.set(`synthetic.op_${i}`, { op: { name: `synthetic.op_${i}`, description: "x" }, prebuilt });
      }
      return map;
    },
  };
});

const { ScriptToolSurface } = await import("./tool-surface.js");
const bucket = { list: vi.fn(async () => ({ objects: [], truncated: false })) } as unknown as R2Bucket;
const env = { scriptsBucket: bucket, spaceId: "s", agentId: "a", tenantId: "t" };
const mode = (count: number) => {
  SIZE.current = count;
  const tools = new ScriptToolSurface(env as never, ["synthetic-disclosure"]);
  return (tools as unknown as { disclosureMode: string }).disclosureMode;
};

describe("D06.4 row: reduced disclosure switches on above 60 operations", () => {
  it("60 operations stay in full disclosure", () => {
    expect(mode(60)).toBe("full");
  });

  it("61 operations turn reduced disclosure on without the opt-in", () => {
    expect(mode(61)).toBe("reduced");
  });
});
