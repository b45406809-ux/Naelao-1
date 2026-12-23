import { describe, expect, it, vi } from "vitest";
import { picturesNote, saveInboundPictures, splitChannelReply, appendMadePictures } from "./channel-media.js";

const block = (render: unknown) => `\`\`\`naelao-ui\n${JSON.stringify(render)}\n\`\`\``;

describe("pictures on channels", () => {
  it("sends the words as text and pictures as pictures, and points to the app for other cards", () => {
    const reply = splitChannelReply(["Here it is.",
      block({ component: "image", props: { path: "/workspace/images/cat.png", alt: "a cat" } }),
      block({ component: "table", props: { columns: ["a"], rows: [[1]] } })].join("\n\n"));
    expect(reply.pictures).toEqual([{ path: "images/cat.png", caption: "a cat" }]);
    expect(reply.text).toBe("Here it is.\n\n(There is a table to see in the Naelao app.)");
  });

  it("copies the pictures of one message into the bot's files, once", async () => {
    const rows = [{ id: "ca_0123456789abcdef", object_key: "k1", filename: "photo-x", mime_type: "image/jpeg" }];
    const db = { prepare: () => ({ bind: () => ({ all: async () => ({ results: rows }) }) }) } as unknown as D1Database;
    const save = vi.fn(async () => {});
    const paths = await saveInboundPictures({ db, tenantId: "t", spaceId: "s", taskId: "m" }, async () => new ArrayBuffer(3), save);
    expect(paths).toEqual(["inbox/0123456789ab.jpg"]);
    const conflict = Object.assign(new Error("exists"), { name: "ConflictError" });
    expect(await saveInboundPictures({ db, tenantId: "t", spaceId: "s", taskId: "m" }, async () => new ArrayBuffer(3), async () => { throw conflict; })).toEqual(paths);
    expect(picturesNote(paths)).toContain("image.view");
    expect(picturesNote([])).toBe("");
  });
});

describe("pictures the run made", () => {
  it("are sent with the reply even when the bot only talked about them, once each", () => {
    const answer = appendMadePictures("Here's a red panda!", ["images/a.png"]);
    expect(splitChannelReply(answer)).toEqual({ text: "Here's a red panda!", pictures: [{ path: "images/a.png", caption: "" }] });
    expect(appendMadePictures(answer, ["/workspace/images/a.png"])).toBe(answer);
  });
});
