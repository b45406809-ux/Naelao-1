import { describe, expect, it, vi } from "vitest";
import { BUILT_IN_SPACE_TEMPLATES, STARTER_TEMPLATE_IDS } from "../../../../../../packages/agent-sdk/src/templates/built-in";
import { STARTERS, starterBots, watchFirstSuccess } from "./starters";

describe("11.G3 starters", () => {
  it("are the six starter templates, with the bot name and first task each one installs", () => {
    expect(STARTERS.map((item) => item.id)).toEqual(STARTER_TEMPLATE_IDS);
    for (const starter of STARTERS) {
      const project = BUILT_IN_SPACE_TEMPLATES.find((item) => item.id === starter.id)!.projects[0]!;
      expect([starter.bot, starter.task]).toEqual([project.name, project.configuration?.firstTask]);
    }
  });

  it("finds the installed starter bot, also under a numbered name", () => {
    expect(starterBots([{ id: "a", name: "Tess" }, { id: "b", name: "Research 2" }])).toMatchObject([{ bot: { id: "b" }, starter: { id: "tpl_research_v1" } }]);
    expect(starterBots([{ id: "a", name: "Research notes" }, { id: "b", name: "Content", description: "Hired by hand" }])).toEqual([]);
  });

  it("records the first success once the bot has answered", async () => {
    const answers = [false, false, true];
    const record = vi.fn(async () => {});
    await watchFirstSuccess({ answered: async () => answers.shift()!, record, wait: async () => {} });
    expect(record).toHaveBeenCalledTimes(1);
    expect(answers).toEqual([]);
  });

  it("records nothing when no answer comes, and survives a failed check", async () => {
    const record = vi.fn(async () => {});
    const answered = vi.fn(async () => { throw new Error("offline"); });
    await watchFirstSuccess({ answered, record, wait: async () => {}, tries: 3 });
    expect(answered).toHaveBeenCalledTimes(3);
    expect(record).not.toHaveBeenCalled();
  });
});
