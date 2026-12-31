import { describe, expect, it, vi } from "vitest";

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn(async () => ({ model: "openrouter/x" })) }));
vi.mock("@/lib/api", () => ({ apiFetch }));
import { getBotModel, onBotModelChange, priceLine, setBotModel, typicalTaskUsd } from "./bot-model";

const session = { endUserId: "u", sessionToken: "t" };

describe("bot model", () => {
  it("states the price per 1,000 tokens and the cost of a typical task", () => {
    const price = { listInUsdPer1M: 2, listOutUsdPer1M: 10 };
    expect(typicalTaskUsd(price)).toBeCloseTo(0.018);
    expect(priceLine(price)).toBe("$0.002 in, $0.01 out per 1,000 tokens. A typical task costs about $0.018");
    expect(priceLine({ listInUsdPer1M: null, listOutUsdPer1M: null })).toBe("Its price is not listed");
    expect(priceLine({ listInUsdPer1M: 0.105, listOutUsdPer1M: 0.34 })).toBe("$0.0001 in, $0.0003 out per 1,000 tokens. A typical task costs about $0.0008");
  });
  it("reads and saves a bot's model and tells open chats", async () => {
    expect(await getBotModel("s 1", "b1", session)).toBe("openrouter/x");
    expect(apiFetch).toHaveBeenLastCalledWith("/v1/spaces/s%201/projects/b1/model", { session });
    const heard = vi.fn(), stop = onBotModelChange(heard);
    await setBotModel("s 1", "b1", null, session);
    expect(apiFetch).toHaveBeenLastCalledWith("/v1/spaces/s%201/projects/b1/model", { method: "PUT", session, body: JSON.stringify({ model: null }) });
    expect(heard).toHaveBeenCalledWith("b1", null);
    stop();
  });
});
