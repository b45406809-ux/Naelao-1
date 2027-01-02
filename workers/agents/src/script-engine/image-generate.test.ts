import { describe, expect, it } from "vitest";
import { generateImage, askModel, type ImagePorts } from "./image-generate.js";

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

describe("image.generate with the picture model", () => {
  it("sends reference pictures to a private host and refuses more than five before spending", async () => {
    let sent: Record<string, unknown> = {};
    const f = setup(picture());
    const provider = f.ports.fetch!;
    f.ports.fetch = (async (url: string, init: RequestInit) => { sent = JSON.parse(String(init.body)); return provider(url, init); }) as unknown as typeof fetch;
    const reference = { base64: btoa("png"), mimeType: "image/png" };
    await generateImage(f.ports, "the same in blue", [reference]);
    expect(sent).toMatchObject({ model: "microsoft/mai-image-2.7-flash", provider: { data_collection: "deny", zdr: true },
      input_references: [{ type: "image_url", image_url: { url: `data:image/png;base64,${reference.base64}` } }] });
    await expect(generateImage(f.ports, "x", Array(6).fill(reference))).rejects.toThrow("at most 5");
    expect(f.billing.map(([action]) => action)).toEqual(["reserve", "settle"]);
  });
});

describe("model.ask billing", () => {
  it("holds first, asks a fixed model and charges the provider's cost", async () => {
    let sent: Record<string, unknown> = {};
    const f = setup(() => Response.json({ id: "gen-ask", choices: [{ message: { content: "four" } }], usage: { prompt_tokens: 12, completion_tokens: 1, cost: 0.000002 } }));
    const provider = f.ports.fetch!;
    f.ports.fetch = (async (url: string, init: RequestInit) => { sent = JSON.parse(String(init.body)); return provider(url, init); }) as unknown as typeof fetch;
    expect(await askModel(f.ports, "2+2?")).toBe("four");
    expect(f.billing[0]![1]).toMatchObject({ max_credits: 23, max_tokens: 2202 });
    expect(sent).toMatchObject({ model: "z-ai/glm-5.3-flash", provider: { sort: "price" } });
    expect(f.billing.map(([action]) => action)).toEqual(["reserve", "settle"]);
    expect(f.billing[1]![1]).toMatchObject({ outcome: "confirmed", input_tokens: 12, output_tokens: 1, cost_usd: 0.000002 });
  });

  it("asks nothing when the plan limit is reached", async () => {
    const f = setup(() => { throw new Error("must not be called"); }, 402);
    await expect(askModel(f.ports, "x")).rejects.toThrow("usage limit");
  });
});


describe("model.ask on a video", () => {
  it("sends the clip to the video model", async () => {
    let sent: Record<string, any> = {};
    const f = setup(() => Response.json({ id: "gen-v", choices: [{ message: { content: "Red" } }], usage: { prompt_tokens: 78, completion_tokens: 1, cost: 0.000009 } }));
    const provider = f.ports.fetch!;
    f.ports.fetch = (async (url: string, init: RequestInit) => { sent = JSON.parse(String(init.body)); return provider(url, init); }) as unknown as typeof fetch;
    expect(await askModel(f.ports, "colour?", { base64: "AAAA", mimeType: "video/mp4" })).toBe("Red");
    expect(sent.model).toBe("qwen/qwen4-35b-a3b");
    expect(sent.messages[0].content[1].type).toBe("video_url");
  });
});
