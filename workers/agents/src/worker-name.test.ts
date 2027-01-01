import { describe, expect, it } from "vitest";
import { workerName } from "./script-engine/worker-name.js";
import { WORKER_ROSTER, workerBrief } from "./script-engine/worker-roster.js";

const researcher = WORKER_ROSTER.find((worker) => worker.id === "researcher")!;

describe("a worker's shown name", () => {
  it("is its role and task, never the brief written for the model", () => {
    const goal = `<isolated_subtask>\n${workerBrief(researcher, "Find hotel prices")}\n</isolated_subtask>\n<acceptance_criteria>["cites sources"]</acceptance_criteria>\n<file_boundary></file_boundary>`;
    expect(workerName(goal)).toEqual({ name: "Researcher: Find hotel prices", role: "Researcher" });
  });
  it("keeps a plain task, shortened to one line", () => {
    expect(workerName("Find hotel prices\nand write them down").name).toBe("Find hotel prices");
    expect(workerName("a".repeat(200)).name).toHaveLength(60);
  });
  it("falls back to a plain name when the text is only instructions", () => {
    expect(workerName("<isolated_subtask>\nYou are the best agent.\n</isolated_subtask>")).toEqual({ name: "Worker" });
    expect(workerName("You are to do the thing", "data")).toEqual({ name: "Data analyst", role: "Data analyst" });
    expect(workerName("")).toEqual({ name: "Worker" });
  });
});
