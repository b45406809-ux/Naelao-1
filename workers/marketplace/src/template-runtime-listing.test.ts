import { describe, expect, it } from "vitest";
import { publicTemplateRequirements } from "./index.js";

const artifact = (runtime?: unknown) => JSON.stringify({ id: "bp", projects: [{ id: "edit", name: "Video edit", ...(runtime !== undefined ? { runtime } : {}) }] });

describe("marketplace listing shows the template runtime requirement", () => {
  it("states image profile, size, plan floor and credits per hour from the shared entitlement helpers", () => {
    const { runtime_profiles } = publicTemplateRequirements(artifact({ imageProfile: "video-editing", sizeProfile: "standard-3", required: true }));
    expect(runtime_profiles).toEqual([{ project_id: "edit", image_profile: "video-editing", size_profile: "standard-3", required: true,
      minimum_plan: "business", credits_per_hour: expect.any(Number) }]);
    expect(runtime_profiles[0]!.credits_per_hour).toBeGreaterThan(0);
  });
  it("a bigger size costs more and needs a higher plan", () => {
    const small = publicTemplateRequirements(artifact({ imageProfile: "base", sizeProfile: "standard-1" })).runtime_profiles[0]!;
    const large = publicTemplateRequirements(artifact({ imageProfile: "base", sizeProfile: "standard-4" })).runtime_profiles[0]!;
    expect(small.minimum_plan).toBe("free");
    expect(large.minimum_plan).toBe("enterprise");
    expect(large.credits_per_hour!).toBeGreaterThan(small.credits_per_hour!);
  });
  it("marks optional runtimes and tolerates an unsized or malformed declaration without inventing a price", () => {
    expect(publicTemplateRequirements(artifact({ imageProfile: "base", required: false })).runtime_profiles)
      .toEqual([{ project_id: "edit", image_profile: "base", size_profile: null, required: false, minimum_plan: null, credits_per_hour: null }]);
    expect(publicTemplateRequirements(artifact({ imageProfile: "Bad Id" })).runtime_profiles).toEqual([]);
    expect(publicTemplateRequirements(artifact()).runtime_profiles).toEqual([]);
    expect(publicTemplateRequirements(null).runtime_profiles).toEqual([]);
  });
});
