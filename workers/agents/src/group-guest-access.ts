export type GroupAccessPreset = "read_only" | "shared_files" | "edit_named_target" | "full";
export type GroupGuestFileAccess = "read_only" | "shared_files_add_only" | "edit_named_target" | "full";

const GROUP_TARGET_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RESERVED_GROUP_TARGET_SEGMENTS = new Set([".avos", ".git", "branches", "node_modules"]);

export function isValidGroupTargetPath(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 1 || value.length > 200 || value.trim() !== value) return false;
  const parts = value.split("/");
  return parts.length <= 16 && parts.every((part) => GROUP_TARGET_SEGMENT.test(part) && !RESERVED_GROUP_TARGET_SEGMENTS.has(part.toLowerCase()));
}

/** Resolve group capabilities as the intersection of the host request, owner acceptance and the
 *  guest bot owner's current project grant. */
export function resolveGroupGuestFileAccess(
  requested: GroupAccessPreset,
  accepted: GroupAccessPreset,
  ownerRole: "owner" | "editor" | "viewer" | undefined,
  requestedTarget?: string | null,
  acceptedTarget?: string | null,
): { access: GroupGuestFileAccess; targetPath?: string } {
  const ownerCanGrantWrites = ownerRole === "owner" || ownerRole === "editor";
  if (!ownerCanGrantWrites || accepted === "read_only") return { access: "read_only" };
  if (accepted === "shared_files" && (requested === "shared_files" || requested === "full")) {
    return { access: "shared_files_add_only" };
  }
  if (accepted === "edit_named_target" && isValidGroupTargetPath(acceptedTarget) &&
    ((requested === "edit_named_target" && requestedTarget === acceptedTarget) || requested === "full")) {
    return { access: "edit_named_target", targetPath: acceptedTarget };
  }
  if (requested === "full" && accepted === "full") return { access: "full" };
  return { access: "read_only" };
}
