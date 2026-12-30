import { describe, expect, it } from "vitest";
import { humanAction } from "./human-action";

describe("approval card action wording", () => {
  it("reads as a verb phrase for names that are not verbs", () => {
    expect(humanAction("Bash.platform_commands")).toBe("run commands");
    expect(humanAction("workers.build")).toBe("build a one-off helper");
    expect(humanAction("browser.navigate")).toBe("open a web page");
    expect(humanAction("document.summarize")).toBe("summarize");
    expect(humanAction("mail.send")).toBe("send");
    expect(humanAction("knowledge.index_documents")).toBe("index documents");
    expect(humanAction("memory.facts")).toBe("use facts");
    expect(humanAction("workflow.run")).toBe("run a workflow");
    expect(humanAction("")).toBe("take an action");
  });
});
