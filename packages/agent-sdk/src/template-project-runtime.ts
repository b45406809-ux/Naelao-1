// MS-51: a template's per-Project runtime declaration. It only NAMES an operator-approved image profile and a size
// profile of the Project's single DynamicSandboxDO container. It never carries an image reference, a digest, a package
// list or a setup script: builder-supplied software goes through the operator approval of CONTAINER_IMAGE_REGISTRY.
// A declaration cannot create spend: activation admits it against the tenant plan and the owner sees the price first.

/** Same names as EXECUTION_PROFILES in @naelao/entitlements (parity is asserted in the agents worker tests). */
export const TEMPLATE_RUNTIME_SIZE_PROFILES = ["lite", "standard-1", "standard-2", "standard-3", "standard-4"] as const;
export type TemplateRuntimeSizeProfile = typeof TEMPLATE_RUNTIME_SIZE_PROFILES[number];

export interface TemplateProjectRuntime {
  /** Id of an approved Project image profile (`base` or a registry `projectRuntime.id`). */
  imageProfile: string;
  /** Size of the one container. Omitted: the image's minimum size, filled in at publish. */
  sizeProfile?: TemplateRuntimeSizeProfile;
  /** Default true: activation is refused when the plan or the approved registry cannot satisfy it.
   *  False: activation continues with the default runtime and tells the owner why. */
  required?: boolean;
}

const IMAGE_PROFILE_ID = /^[a-z][a-z0-9-]{0,39}$/;
const INSTALL_KEYS = new Set(["packages", "setup", "image", "digest", "dockerfile", "install", "script", "apt", "pip", "npm"]);

export function validateTemplateProjectRuntime(value: unknown): TemplateProjectRuntime {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("template_project_runtime_invalid");
  const raw = value as Record<string, unknown>;
  if (Object.keys(raw).some(key => INSTALL_KEYS.has(key))) throw new Error("template_project_runtime_install_unsupported");
  if (Object.keys(raw).some(key => !["imageProfile", "sizeProfile", "required"].includes(key))) throw new Error("template_project_runtime_invalid");
  if (typeof raw.imageProfile !== "string" || !IMAGE_PROFILE_ID.test(raw.imageProfile)) throw new Error("template_project_runtime_invalid");
  if (raw.sizeProfile !== undefined && !(TEMPLATE_RUNTIME_SIZE_PROFILES as readonly unknown[]).includes(raw.sizeProfile)) throw new Error("template_project_runtime_invalid");
  if (raw.required !== undefined && typeof raw.required !== "boolean") throw new Error("template_project_runtime_invalid");
  return { imageProfile: raw.imageProfile,
    ...(raw.sizeProfile !== undefined ? { sizeProfile: raw.sizeProfile as TemplateRuntimeSizeProfile } : {}),
    ...(raw.required !== undefined ? { required: raw.required } : {}) };
}
