import { describe, expect, it, vi } from "vitest";
import { picturesNote, saveInboundPictures, splitChannelReply, appendMadePictures, saveInboundFiles, messageWithVoice, filesNote } from "./channel-media.js";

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
    expect(splitChannelReply(answer)).toEqual({ text: "Here's a red panda!", pictures: [{ path: "images/a.png", caption: "" }], sounds: [] });
    expect(appendMadePictures(answer, ["/workspace/images/a.png"])).toBe(answer);
  });
});

describe("voice notes and files on channels", () => {
  it("keeps what was sent in the bot's files and shows a spoken message as words", async () => {
    const rows = [{ id: "ca_0123456789abcdef", object_key: "k1", filename: "voice-AgAD", mime_type: "audio/ogg" },
      { id: "ca_fedcba9876543210", object_key: "k2", filename: "Plan.PDF", mime_type: "application/pdf" }];
    const db = { prepare: () => ({ bind: () => ({ all: async () => ({ results: rows }) }) }) } as unknown as D1Database;
    const files = await saveInboundFiles({ db, tenantId: "t", spaceId: "s", taskId: "m" }, async () => new ArrayBuffer(3), async () => {});
    expect(files.map((file) => [file.path, file.mimeType])).toEqual([["inbox/0123456789ab.ogg", "audio/ogg"], ["inbox/fedcba987654.pdf", "application/pdf"]]);
    expect(messageWithVoice("", ["What time is it? "])).toBe("🎤 What time is it?");
    expect(filesNote(["inbox/a.pdf"], [], 1)).toContain("inbox/a.pdf");
    expect(filesNote([], ["inbox/b.ogg"], 0)).toContain("could not be turned into text");
    expect(filesNote([], [], 0)).toBe("");
    expect(filesNote(["inbox/b.ogg"], [], 0, true)).toContain("skill read incoming-media");
  });

  it("carries a voice message the bot made to the chat and to the channel", () => {
    const reply = splitChannelReply(appendMadePictures("Here it is.", [], ["outbox/a.mp3"]));
    expect(reply).toMatchObject({ text: "Here it is.", sounds: ["outbox/a.mp3"], pictures: [] });
  });
});
