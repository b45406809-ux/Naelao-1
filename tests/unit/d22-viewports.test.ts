import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import config from "../playwright.plan.config";

// D22.W2: the local browser projects run at exactly the viewports of docs/quality/journeys.json.
const register = JSON.parse(readFileSync(new URL("../../docs/quality/journeys.json", import.meta.url), "utf8")) as {
  viewports: { id: string; width: number; height: number }[];
};

describe("D22.W2 viewports", () => {
  it("match docs/quality/journeys.json", () => {
    const projects = (config.projects ?? []).map((project) => ({ id: project.name, ...project.use?.viewport }));
    expect(projects).toEqual(register.viewports);
  });
});
