import { describe, expect, it, vi } from "vitest";
import { channelSerializedEventLimit, runIsolate } from "./isolated-runtime.js";

describe("channel image input bounds", () => {
  it("keeps ordinary channel events at the existing small limit", () => {
    expect(channelSerializedEventLimit({ event: { payload: { text: "hello", attachments: [] } } })).toBe(32_768);
    expect(channelSerializedEventLimit({ event: { payload: { text: "hello" } } })).toBe(32_768);
  });

  it("allows one canonical, bounded image payload through the larger event limit", () => {
    expect(channelSerializedEventLimit({ event: { payload: { attachments: [
      { mimeType: "image/png", sizeBytes: 3, image_base64: "AAAA" },
    ] } } })).toBe(768 * 1024);
  });

  it("does not enlarge input for malformed, unsupported or multiple images", () => {
    const attachment = { mimeType: "image/png", sizeBytes: 3, image_base64: "AAAA" };
    expect(channelSerializedEventLimit({ event: { payload: { attachments: [{ ...attachment, image_base64: "not base64" }] } } })).toBe(32_768);
    expect(channelSerializedEventLimit({ event: { payload: { attachments: [{ ...attachment, sizeBytes: 4 }] } } })).toBe(32_768);
    expect(channelSerializedEventLimit({ event: { payload: { attachments: [{ ...attachment, mimeType: "application/pdf" }] } } })).toBe(32_768);
    expect(channelSerializedEventLimit({ event: { payload: { attachments: [attachment, attachment] } } })).toBe(32_768);
  });
});

describe("shell python and node", () => {
  it.each(["python", "javascript"] as const)("get no network and no platform calls: %s", async (language) => {
    const load = vi.fn((_config: Record<string, unknown>) => ({ getEntrypoint: () => ({ fetch: async () => Response.json({ ok: true, result: {} }) }) }));
    const result = await runIsolate({ loader: { load }, pythonEnabled: true } as never, { name: `code-exec.shell_${language}`, code: language === "python" ? "print(1)" : "export async function run() { return 1; }", tier: 2, language, args: {},
      limits: { wallMs: 30_000 }, spaceId: "s", agentId: "a", tenantId: "t" } as never);
    expect(result.error).toBeUndefined();
    expect(load).toHaveBeenCalledTimes(1);
    expect(load.mock.calls[0]![0]).toMatchObject({ globalOutbound: null, env: { __SPACE_ID__: "s" } });
    expect(Object.keys(load.mock.calls[0]![0].env as object)).toEqual(["__SPACE_ID__"]);
  });
});
