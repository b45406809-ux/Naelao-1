// The shell checks attachments before upload with the same list the server enforces.
import { describe, expect, it } from "vitest";
import { PROGRAM_EXTENSIONS as server } from "../../workers/agents/src/channels/chat-upload-types.js";
import { read } from "../contract/helpers/repo";

describe("chat upload rules", () => {
  it("lists the same program extensions in the shell and on the server", () => {
    const shell = /PROGRAM_EXTENSIONS = (\[[^\]]*\])/.exec(read("apps/shell/src/ui/chat/upload-rules.ts"))![1]!;
    expect(JSON.parse(shell)).toEqual([...server]);
  });
});
