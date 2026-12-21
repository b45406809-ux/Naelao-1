import { describe, expect, it } from "vitest";
import { mergeWithRaceRetry } from "./merge-retry.js";

const raced = () => Response.json({ error_code: "workspace_head_raced" }, { status: 409 });

describe("D07.P15.b merge race retry", () => {
  it("retries a raced merge against the new head and returns the published result", async () => {
    const results = [raced(), raced(), Response.json({ publication: { status: "published" } })];
    const { response, attempts } = await mergeWithRaceRetry(async () => results.shift()!);
    expect(attempts).toBe(3);
    expect(await response.json()).toMatchObject({ publication: { status: "published" } });
  });
  it("gives up after the attempt limit and returns the race", async () => {
    const { response, attempts } = await mergeWithRaceRetry(async () => raced());
    expect(attempts).toBe(3);
    expect(response.status).toBe(409);
  });
  it("never retries a conflict, a fence error or a success", async () => {
    for (const reply of [() => Response.json({ publication: { status: "conflicted" } }), () => Response.json({ error_code: "stale_fence" }, { status: 409 }), () => Response.json({}, { status: 500 })]) {
      expect((await mergeWithRaceRetry(async () => reply())).attempts).toBe(1);
    }
  });
});
