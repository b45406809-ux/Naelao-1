import { describe, expect, it } from "vitest";
import { pictureLocation } from "../../apps/shell/src/components/GenerativeUi";

describe("a chat picture's path", () => {
  it("reads the bot and the file out of a whole storage path", () => {
    expect(pictureLocation("spaces/s1/projects/p9/workspace/images/cat.png")).toEqual({ projectId: "p9", path: "images/cat.png" });
    expect(pictureLocation("/workspace/cat.png")).toEqual({ path: "cat.png" });
  });
});
