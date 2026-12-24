import { describe, expect, it, vi } from "vitest";
import { image } from "./image.js";
import type { PrebuiltOpContext } from "./index.js";

const transcribe = image.operations["audio.transcribe"]!;

describe("audio.transcribe", () => {
  it("returns the words of a sound file the bot holds, and says why when it cannot", async () => {
    const heard = vi.fn(async () => ({ ok: true as const, text: "what time is it" }));
    const bucket = { get: async () => ({ size: 3, arrayBuffer: async () => new ArrayBuffer(3), customMetadata: {} }), head: async () => null, list: async () => ({ objects: [], truncated: false }) };
    const ctx = { env: { scriptsBucket: bucket, tenantId: "t", spaceId: "s", agentId: "a", transcribeAudio: heard } } as unknown as PrebuiltOpContext;
    expect(await transcribe({ path: "inbox/a.ogg" }, ctx)).toEqual({ ok: true, path: "inbox/a.ogg", text: "what time is it" });
    expect(heard).toHaveBeenCalledWith(expect.any(Uint8Array), "audio/ogg");
    await expect(transcribe({ path: "notes.txt" }, ctx)).rejects.toThrow("audio.transcribe needs");
    expect(await transcribe({ path: "a.mp3" }, { env: {} } as unknown as PrebuiltOpContext)).toMatchObject({ ok: false });
  });
});
