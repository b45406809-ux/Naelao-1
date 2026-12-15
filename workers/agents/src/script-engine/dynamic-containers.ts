import { assertExecutionPlanResources, EXECUTION_PROFILES, EXECUTION_PROFILE_DISK_GB, executionProfileCreditsPerHour, getExecutionLimits } from "@naelao/entitlements";
/** Cloudflare durable_object-policy sizing. Only host-approved requirements reach this selector.
 * No `basic` alias: the runtime supports lite and standard-1..4; custom sizes start at 1 vCPU.
 */
export const DYNAMIC_PROFILES = Object.freeze({
  lite: { ...EXECUTION_PROFILES.lite, diskGb: EXECUTION_PROFILE_DISK_GB.lite },
  "standard-1": { ...EXECUTION_PROFILES["standard-1"], diskGb: EXECUTION_PROFILE_DISK_GB["standard-1"] },
  "standard-2": { ...EXECUTION_PROFILES["standard-2"], diskGb: EXECUTION_PROFILE_DISK_GB["standard-2"] },
  "standard-3": { ...EXECUTION_PROFILES["standard-3"], diskGb: EXECUTION_PROFILE_DISK_GB["standard-3"] },
  "standard-4": { ...EXECUTION_PROFILES["standard-4"], diskGb: EXECUTION_PROFILE_DISK_GB["standard-4"] },
});
export type DynamicProfile = keyof typeof DYNAMIC_PROFILES;
export const CLOUDFLARE_IMAGE_PIN = /^registry\.cloudflare\.com\/[a-f0-9]{32}\/[a-z0-9][a-z0-9._/-]{0,127}@sha256:[a-f0-9]{64}$/;
export function isDynamicProfile(value: unknown): value is DynamicProfile {
  return typeof value === "string" && Object.hasOwn(DYNAMIC_PROFILES, value);
}
export function selectDynamicProfile(cpuCores: number, memoryMb: number): DynamicProfile {
  if (!Number.isFinite(cpuCores) || cpuCores <= 0 || !Number.isSafeInteger(memoryMb) || memoryMb <= 0)
    throw new Error("container_resources_invalid");
  for (const [name, size] of Object.entries(DYNAMIC_PROFILES))
    if (size.cpuCores >= cpuCores && size.memoryMb >= memoryMb) return name as DynamicProfile;
  throw new Error("container_resources_unsupported");
}
export function dynamicPlanLimits(tier: string): { maxProfile: DynamicProfile; concurrency: number } {
  const limits = getExecutionLimits(tier);
  return { maxProfile: limits.maxProfile as DynamicProfile, concurrency: limits.concurrency };
}
export function assertDynamicPlan(profile: DynamicProfile, tier: string): void {
  const requested = DYNAMIC_PROFILES[profile];
  assertExecutionPlanResources(tier, requested);
}
/** Upper-bound provider allocation estimate, full CPU + provisioned RAM/disk, plus 15%.
 * This is Naelao's published conservative allocation tariff, not measured provider CPU usage.
 * Rates verified 2026-10; stored on the reservation so changes never alter in-flight settlement.
 */
export function dynamicCreditsPerHour(profile: DynamicProfile): number {
  return executionProfileCreditsPerHour(profile);
}
/** The one per-Project container. No rollout flag: a bound DYNAMIC_SANDBOX namespace is the runtime. */
export function dynamicSandboxNamespace<T>(env: { DYNAMIC_SANDBOX?: T }): T | undefined {
  return env.DYNAMIC_SANDBOX;
}
