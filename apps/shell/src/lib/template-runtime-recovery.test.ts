import { describe, expect, it, vi } from "vitest";
import { recoverTemplateRuntimeProfile } from "./template-runtime-recovery";

const target = { project_id: "project-1", image_profile: "python", size_profile: "standard-2" as const };

describe("recoverTemplateRuntimeProfile", () => {
  it("treats a matching current profile as recovered without writing", async () => {
    const read = vi.fn().mockResolvedValue({ profile: "standard-2", imageProfileId: "python", version: 4 });
    const write = vi.fn();

    await expect(recoverTemplateRuntimeProfile(target, read, write)).resolves.toEqual({ status: "already_applied" });
    expect(read).toHaveBeenCalledWith("project-1");
    expect(write).not.toHaveBeenCalled();
  });

  it("writes only after reading the current version", async () => {
    const read = vi.fn().mockResolvedValue({ profile: "lite", imageProfileId: "base", version: 7 });
    const write = vi.fn().mockResolvedValue({});

    await expect(recoverTemplateRuntimeProfile(target, read, write)).resolves.toEqual({ status: "applied" });
    expect(write).toHaveBeenCalledWith("project-1", {
      profile: "standard-2", image_profile_id: "python", expected_version: 7,
    });
  });

  it("leaves conflicts and failed reads actionable without retrying automatically", async () => {
    const read = vi.fn().mockResolvedValue({ profile: "lite", imageProfileId: "base", version: 7 });
    const write = vi.fn().mockRejectedValue(new Error("project_main_runtime_profile_version_conflict"));

    await expect(recoverTemplateRuntimeProfile(target, read, write)).resolves.toEqual({
      status: "retry_required", errorCode: "project_main_runtime_profile_version_conflict",
    });
    expect(read).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(1);
  });
});
