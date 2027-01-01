import { describe, expect, it } from "vitest";
import { createSpawnReview, type SpawnReviewHost } from "./spawn-review.js";

const tasks = [{ id: "a", title: "A", task: "a" }, { id: "b", title: "B", task: "b" }, { id: "c", title: "C", task: "c" }];

function host(reply: string, affects = true) {
  const calls: string[] = [];
  const h: SpawnReviewHost = {
    async affects() { calls.push("gate"); return affects; },
    async review() { calls.push("review"); return reply; },
    async stop(id) { calls.push(`stop ${id}`); },
    async redirect(id, task) { calls.push(`redirect ${id} ${task}`); },
  };
  return { h, calls };
}

describe("one-off worker review", () => {
  it("stops and redirects the workers still running, and never adds", async () => {
    const { h, calls } = host('{"ops":[{"op":"cancel","id":"b"},{"op":"change","id":"c","subtask_spec":"new c"},{"op":"add","id":"d","title":"D","subtask_spec":"d","like":"c"},{"op":"cancel","id":"a"}]}');
    const review = createSpawnReview("job", tasks, h);
    review.settled("a", true, "result");
    const outcome = await review.done();
    expect(calls).toEqual(["gate", "review", "stop b", "redirect c new c"]);
    expect([...outcome.stopped]).toEqual(["b"]);
    expect(outcome.changed.get("c")).toBe("new c");
  });

  it("pays for no planner turn when the gate says nothing changes", async () => {
    const { h, calls } = host('{"ops":[]}', false);
    const review = createSpawnReview("job", tasks, h);
    review.settled("a", true, "fine");
    await review.done();
    expect(calls).toEqual(["gate"]);
  });

  it("reviews a failure without the gate, does nothing after the last worker, and survives a broken review", async () => {
    const { h, calls } = host("not json", false);
    const review = createSpawnReview("job", tasks, { ...h, async review() { calls.push("review"); throw new Error("down"); } });
    review.settled("a", false, "error");
    await review.done();
    review.settled("b", true, "x");
    review.settled("c", true, "y");
    await expect(review.done()).resolves.toMatchObject({ stopped: new Set() });
    expect(calls.filter(call => call === "review")).toHaveLength(1);
  });
});
