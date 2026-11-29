import { describe, expect, it } from "vitest";
import { instantiateBlueprint } from "./blueprint.js";
import { validateTemplateProjectRuntime } from "./template-project-runtime.js";
import type { SpaceBlueprint } from "./types.js";

const bp = (runtime?: unknown): SpaceBlueprint => ({ id: "bp_video", schemaVersion: "2.0", metadata: {}, templateCategory: "general",
  projects: [{ id: "edit", name: "Video edit", kind: "DualPane", templateMode: "cowork_studio", viewports: {}, systemPrompt: "Edit video",
    initialTasks: [], starterFiles: [], ...(runtime !== undefined ? { runtime: runtime as never } : {}) }], requiredExtensions: [], requiredCredentials: [] });

describe("template project runtime", () => {
  it("accepts an approved image profile id with an optional size and required flag", () => {
    expect(validateTemplateProjectRuntime({ imageProfile: "video-editing", sizeProfile: "standard-2", required: false }))
      .toEqual({ imageProfile: "video-editing", sizeProfile: "standard-2", required: false });
    expect(validateTemplateProjectRuntime({ imageProfile: "base" })).toEqual({ imageProfile: "base" });
  });
  it("rejects builder-supplied images, digests, packages and setup scripts", () => {
    for (const key of ["image", "digest", "packages", "setup", "dockerfile", "script"])
      expect(() => validateTemplateProjectRuntime({ imageProfile: "base", [key]: key === "packages" ? ["ffmpeg"] : "x" })).toThrow("template_project_runtime_install_unsupported");
  });
  it("rejects bad ids, unknown sizes, unknown keys and non-objects", () => {
    for (const value of [null, [], "base", { imageProfile: "Base" }, { imageProfile: "../x" }, { imageProfile: "base", sizeProfile: "basic" },
      { imageProfile: "base", sizeProfile: "standard-9" }, { imageProfile: "base", required: "yes" }, { imageProfile: "base", extra: 1 }, {}])
      expect(() => validateTemplateProjectRuntime(value)).toThrow("template_project_runtime_invalid");
  });
  it("is validated and normalized by instantiateBlueprint", () => {
    const out = instantiateBlueprint(bp({ imageProfile: "video-editing", sizeProfile: "standard-3" }), "space-target");
    expect(out.projects[0]?.runtime).toEqual({ imageProfile: "video-editing", sizeProfile: "standard-3" });
    expect(() => instantiateBlueprint(bp({ imageProfile: "video-editing", packages: ["ffmpeg"] }), "space-target")).toThrow();
    expect(instantiateBlueprint(bp(), "space-target").projects[0]?.runtime).toBeUndefined();
  });
});
