import { describe, expect, it } from "vitest";
import { generateImage, type ImagePorts } from "./image-generate.js";

function setup(provider: () => Response, billingStatus = 200) {
  const billing: Array<[string, Record<string, unknown>]> = [];
  const project: Array<Record<string, unknown>> = [];
  const ports: ImagePorts = {
    apiKey: "k", runId: "run-1", attribution: { space_id: "s", project_id: "p", payer_id: "t" },
    billing: async (action, body) => { billing.push([action, body]); return new Response("{}", { status: action === "reserve" ? billingStatus : 200 }); },
    projectSpend: async (body) => { project.push(body); return new Response("{}"); },
    fetch: (async () => provider()) as unknown as typeof fetch,
  };
  return { ports, billing, project };
}
const picture = (headers: Record<string, string> = { "x-generation-id": "gen-abc" }) => () => Response.json(
  { data: [{ b64_json: btoa("png"), media_type: "image/png" }], usage: { completion_tokens: 4175, cost: 0.009 } }, { headers });

describe("image.generate billing", () => {
  it("holds the maximum first and charges the provider's cost", async () => {
    const f = setup(picture());
    const made = await generateImage(f.ports, "a red square");
    expect(new TextDecoder().decode(made.bytes)).toBe("png");
    expect(f.billing.map(([action]) => action)).toEqual(["reserve", "settle"]);
    expect(f.billing[0]![1]).toMatchObject({ max_credits: 200 });
    expect(f.billing[1]![1]).toMatchObject({ outcome: "confirmed", cost_usd: 0.009 });
    expect(f.project.at(-1)).toMatchObject({ action: "settle_reservation", credits: 90 });
  });

  it("makes no provider call when the plan limit is reached, and frees the bot's hold", async () => {
    const f = setup(() => { throw new Error("must not be called"); }, 402);
    await expect(generateImage(f.ports, "x")).rejects.toThrow("usage limit");
    expect(f.project.at(-1)).toMatchObject({ action: "release_reservation" });
  });

  it("keeps the hold when the outcome or the receipt is unknown", async () => {
    const failed = setup(() => new Response("{}", { status: 500 }));
    await expect(generateImage(failed.ports, "x")).rejects.toThrow("could not be made");
    expect(failed.billing.at(-1)![1]).toMatchObject({ outcome: "uncertain" });
    const unreceipted = setup(picture({}));
    await generateImage(unreceipted.ports, "x");
    expect(unreceipted.billing.at(-1)![1]).toMatchObject({ outcome: "uncertain" });
  });
});
