import { describe, expect, it } from "vitest";
import { generativeUi } from "./generative-ui.js";
import { PREBUILT_SCRIPTS } from "./index.js";

describe("generative-ui prebuilt", () => {
  const render = generativeUi.operations["ui.render"]!;
  it("is registered and accepts a whitelisted component", async () => {
    expect(PREBUILT_SCRIPTS["generative-ui"]).toBe(generativeUi);
    await expect(render({ component: "metrics", props: { items: [{ label: "Leads", value: 12, delta: "+3" }] } }, {} as never))
      .resolves.toEqual({ shown: true, component: "metrics" });
  });
  it("refuses unknown components so the bot can correct itself", async () => {
    await expect(render({ component: "iframe", props: { src: "https://x" } }, {} as never)).rejects.toThrow(/component must be one of/);
  });

  it("shows a file card only for a file that is there", async () => {
    const ctx = (found: boolean) => ({ env: { scriptsBucket: { head: async () => found ? { customMetadata: {} } : null }, spaceId: "s", tenantId: "t", agentId: "a" } }) as never;
    const card = { component: "file", props: { name: "guest.txt", path: "guest.txt" } };
    await expect(render(card, ctx(false))).rejects.toThrow(/no file at guest.txt/);
    await expect(render(card, ctx(true))).resolves.toMatchObject({ shown: true });
  });
});
