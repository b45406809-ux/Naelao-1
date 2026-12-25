// P24.19: independent off switches for new creation, execution and conversion, for all Spaces or one. They only
// ever refuse; every access check still applies when they are off.
export function sharedProjectsPaused(setting: string | undefined, what: "creation" | "execution" | "conversion", spaceId: string): boolean {
  return (setting ?? "").split(",").map((entry) => entry.trim()).some((entry) => entry === what || entry === `${what}:${spaceId}`);
}
