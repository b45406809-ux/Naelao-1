import { describe, expect, it } from "vitest";
import { offloadToolOutput } from "./tool-output.js";

describe("a large result that is a picture", () => {
  it("keeps the picture whole instead of a cut-off preview", async () => {
    const picture = { ok: true, screen_width: 1280, mime_type: "image/jpeg", image_base64: "A".repeat(400_000) };
    await expect(offloadToolOutput({} as never, picture)).resolves.toEqual(picture);
  });
});
