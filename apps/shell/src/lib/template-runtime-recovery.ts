export interface TemplateRuntimeProfileRecoveryTarget {
  project_id: string;
  image_profile: string;
  size_profile: "lite" | "standard-1" | "standard-2" | "standard-3" | "standard-4";
}

export interface TemplateRuntimeProfileSnapshot {
  profile: TemplateRuntimeProfileRecoveryTarget["size_profile"];
  imageProfileId: string;
  version: number;
}

export type TemplateRuntimeRecoveryResult =
  | { status: "already_applied" | "applied" }
  | { status: "retry_required"; errorCode: string };

/** Resolve an ambiguous template profile write without repeating template activation. */
export async function recoverTemplateRuntimeProfile(
  target: TemplateRuntimeProfileRecoveryTarget,
  read: (projectId: string) => Promise<TemplateRuntimeProfileSnapshot>,
  write: (projectId: string, input: { profile: TemplateRuntimeProfileRecoveryTarget["size_profile"]; image_profile_id: string; expected_version: number }) => Promise<unknown>,
): Promise<TemplateRuntimeRecoveryResult> {
  try {
    const current = await read(target.project_id);
    if (current.profile === target.size_profile && current.imageProfileId === target.image_profile) {
      return { status: "already_applied" };
    }
    await write(target.project_id, {
      profile: target.size_profile,
      image_profile_id: target.image_profile,
      expected_version: current.version,
    });
    return { status: "applied" };
  } catch (error) {
    const candidate = error instanceof Error ? error.message : "";
    const errorCode = /^[A-Za-z0-9_:-]{1,100}$/.test(candidate) ? candidate : "profile_update_failed";
    return { status: "retry_required", errorCode };
  }
}
