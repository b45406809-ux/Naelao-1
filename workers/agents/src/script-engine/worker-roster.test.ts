import { describe, expect, it } from "vitest";
import { constrainRosterCapabilities, findRosterWorker, WORKER_ROSTER } from "./worker-roster.js";

describe("specialist roster capability limits", () => {
  it("declares known worker profiles with a nonempty allowlist", () => {
    expect(WORKER_ROSTER.map(worker => worker.id)).toEqual(["coder", "researcher", "data", "browser", "comms", "writer"]);
    expect(WORKER_ROSTER.every(worker => worker.prebuilts.length > 0)).toBe(true);
  });

  it("narrows default and resumed capabilities to the selected specialist", () => {
    const selected = { enabledPrebuilts: ["web-search", "code-exec", "workspace-admin"], selectedSkills: ["conversation-research-worker", "reusable-command-authoring"] };
    expect(constrainRosterCapabilities("researcher", selected)).toEqual({
      enabledPrebuilts: ["web-search", "code-exec"], selectedSkills: ["conversation-research-worker"],
    });
    expect(constrainRosterCapabilities("coder", { enabledPrebuilts: ["code-exec", "web-search"], selectedSkills: ["reusable-command-authoring"] }))
      .toEqual({ enabledPrebuilts: ["code-exec"], selectedSkills: ["reusable-command-authoring"] });
  });

  it("keeps unknown legacy roles unchanged and treats unknown roster names as missing", () => {
    const selection = { enabledPrebuilts: ["web-search"], selectedSkills: [] };
    expect(constrainRosterCapabilities("REVIEWER", selection)).toBe(selection);
    expect(findRosterWorker("missing")).toBeUndefined();
  });
});
