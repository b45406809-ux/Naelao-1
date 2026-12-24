import { describe, expect, it } from "vitest";
import { splitSentPictures } from "../../apps/shell/src/components/chat/chat-workspace-tabs";
import { messageWithPictures } from "../../workers/agents/src/communications/channel-media.js";

describe("a picture sent from a chat app", () => {
  it("is kept with the words and shown as a picture, not as its line of text", () => {
    const kept = messageWithPictures("What does this say", ["inbox/0123456789ab.jpg"]);
    expect(splitSentPictures(kept)).toEqual({ words: "What does this say", pictures: ["inbox/0123456789ab.jpg"] });
    expect(splitSentPictures(messageWithPictures("", ["inbox/a.png"]))).toEqual({ words: "", pictures: ["inbox/a.png"] });
  });

  it("leaves anything else the person typed exactly as typed", () => {
    for (const typed of ["  see ![picture](inbox/a.jpg) here ", "![picture](https://example.com/a.jpg)", "![picture](inbox/../a.jpg)"]) {
      expect(splitSentPictures(typed)).toEqual({ words: typed, pictures: [] });
    }
  });
});
