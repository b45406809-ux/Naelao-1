import { describe, expect, it } from "vitest";
import { instantiateBlueprint } from "../blueprint.js";
import { blueprintSeedFacts } from "../blueprint-seed-facts.js";
import { BUILT_IN_SPACE_TEMPLATES } from "./built-in.js";
import { BUSINESS_BOT_SPACE_TEMPLATES, STARTER_TEMPLATE_IDS, blueprintScheduledJobs } from "./business-bots.js";

describe("11.G10 business bot templates", () => {
  it("ships five business bots plus the personal assistant as the six starters", () => {
    expect(BUSINESS_BOT_SPACE_TEMPLATES.map((item) => item.id)).toEqual(["tpl_receptionist_v1", "tpl_sales_follow_up_v1", "tpl_support_v1", "tpl_research_v1", "tpl_content_v1"]);
    expect(STARTER_TEMPLATE_IDS).toEqual([...BUSINESS_BOT_SPACE_TEMPLATES.map((item) => item.id), "tpl_personal_assistant_v1"]);
    for (const id of STARTER_TEMPLATE_IDS) expect(BUILT_IN_SPACE_TEMPLATES.map((item) => item.id)).toContain(id);
  });

  it.each(STARTER_TEMPLATE_IDS)("%s has sample data and a first task", (id) => {
    const project = BUILT_IN_SPACE_TEMPLATES.find((item) => item.id === id)!.projects[0]!;
    expect(project.starterFiles.some((file) => file.path.startsWith("sample/"))).toBe(true);
    expect(String(project.configuration?.firstTask)).toMatch(/sample\//);
  });

  it.each(BUSINESS_BOT_SPACE_TEMPLATES)("$id is preconfigured, safe and instantiable", (template) => {
    const project = instantiateBlueprint(template, "space-1").projects[0]!;
    expect(project.initialTasks.length).toBeGreaterThan(1);
    expect(blueprintSeedFacts(project).length).toBeGreaterThan(1);
    expect(template.requiredCredentials).toEqual([]);
    expect(project.capabilities).toEqual([]);
    const jobs = blueprintScheduledJobs(project);
    expect(jobs.length).toBeGreaterThan(0);
    for (const job of jobs) expect(job.goal).toMatch(/Send nothing/);
    const channels = project.configuration?.assistantChannels as { enabled: Record<string, boolean> };
    expect(channels.enabled).toMatchObject({ chat: true, phone: false, whatsapp: false });
    expect(project.configuration?.assistantEmailProvisioning).toBeUndefined();
  });

  it("drops incomplete or repeated jobs", () => {
    const job = { id: "a", name: "A", cron: "0 9 * * *", goal: "Do it." };
    expect(blueprintScheduledJobs({ scheduledJobs: [job, job, { ...job, id: "b", goal: " " }] })).toEqual([job]);
    expect(blueprintScheduledJobs({})).toEqual([]);
  });
});
