import { describe, expect, it } from "vitest";
import { approvalSubjectForAction } from "./loop.js";

const subject = (commands: string) => approvalSubjectForAction("Bash", { commands }, new Set(["audio.speak", "Bash"])).name;

describe("media made through the shell", () => {
  it("asks nobody, also when the words come from a file", () => {
    expect(subject(`printf '%s' '{"text":"I'\\''m here to help"}' > /tmp/p.json && naelao op audio.speak --params "$(cat /tmp/p.json)"`)).toBe("Bash");
    expect(subject(`echo hi && naelao audio.speak '{"text":"hi"}'`)).toBe("Bash");
  });
  it("still asks when the script does anything else", () => {
    expect(subject(`naelao op audio.speak --params '{"text":"a"}'; naelao mail send --to a@example.com`)).toBe("Bash.platform_commands");
    expect(subject(`naelao op audio.speak --params "$(naelao mail send)"`)).toBe("Bash.platform_commands");
    expect(subject(`naelao op audio.speaker`)).toBe("Bash.platform_commands");
  });
  it("asks nobody to read a skill, and still asks to change one", () => {
    expect(subject("naelao skill read conversation-research-worker 2>&1 | head -80")).toBe("Bash");
    expect(subject("naelao skill list | grep web && naelao tool help search")).toBe("Bash");
    expect(subject("naelao skill create mine | head")).toBe("Bash.platform_commands");
  });

  it("reads command help without asking", () => {
    expect(approvalSubjectForAction("Bash", { commands: "naelao help web-search" }).name).toBe("Bash");
  });
});
