export type GroupAccessPreset = "read_only" | "shared_files" | "edit_named_target" | "full";
export type GroupGuestFileAccess = "read_only" | "shared_files_add_only";

/** Shared-file creation is enabled only when the current group request and bot-owner acceptance
 *  are both exactly this implemented preset. Broader or partially accepted presets fail closed. */
export function resolveGroupGuestFileAccess(
  requested: GroupAccessPreset,
  accepted: GroupAccessPreset,
  ownerRole: "owner" | "editor" | "viewer" | undefined,
): GroupGuestFileAccess {
  return requested === "shared_files" && accepted === "shared_files" && (ownerRole === "owner" || ownerRole === "editor")
    ? "shared_files_add_only"
    : "read_only";
}
