import { afterEach, describe, expect, it, vi } from "vitest";
import { whyRefused } from "./refusal.js";

afterEach(() => vi.unstubAllGlobals());

describe("why live voice was refused", () => {
  it("gives the provider's words for the session, the model list and a free model, without any key", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => url.endsWith("/models")
      ? new Response("needs a preset", { status: 403 })
      : new Response("no access for sk-or-v1-abcdef0123456789", { status: 403 })));
    const detail = await whyRefused(new Response("guardrail\nblocks it", { status: 403 }), "sk-or-v1-abcdef0123456789");
    expect(detail).toEqual({ session: "403 guardrail blocks it", model_list: "403 needs a preset", free_model: "403 no access for [key]" });
  });
  it("asks nothing more when the key is not Naelao's", async () => {
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    expect(await whyRefused(new Response("", { status: 401 }))).toEqual({ session: "401" });
    expect(fetched).not.toHaveBeenCalled();
  });
});
