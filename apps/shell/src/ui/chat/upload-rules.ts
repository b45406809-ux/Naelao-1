import { ApiError } from "@/lib/request";
import { t } from "@/lib/i18n/screens/chat";

// The server's rules (workers/agents: chat-upload-types.ts and the upload route), checked first so the person hears why.
export const PROGRAM_EXTENSIONS = ["exe", "msi", "msp", "com", "scr", "pif", "bat", "cmd", "vbs", "vbe", "wsf", "wsh", "jse", "hta", "cpl", "lnk", "reg", "dll", "sys", "jar", "apk", "app", "dmg", "pkg", "deb", "rpm"] as const;
export const MAX_FILE_MB = 20;
export const MAX_TOTAL_MB = 60;

const isProgramName = (name: string) => (PROGRAM_EXTENSIONS as readonly string[]).includes(/\.([a-z0-9]+)$/.exec(name.toLowerCase().replace(/[. ]+$/, ""))?.[1] ?? "");

/** Why these files cannot be attached, or null. */
export function uploadProblem(files: File[]): string | null {
  const program = files.find((file) => isProgramName(file.name));
  if (program) return t("chat.upload.program", { name: program.name });
  const big = files.find((file) => file.size > MAX_FILE_MB * 1024 * 1024);
  if (big) return t("chat.upload.tooBig", { name: big.name, max: MAX_FILE_MB });
  if (files.reduce((total, file) => total + file.size, 0) > MAX_TOTAL_MB * 1024 * 1024) return t("chat.upload.totalTooBig", { max: MAX_TOTAL_MB });
  return null;
}

/** The server's refusal in the person's words, or null when it gave no reason we know. */
export function uploadRefusal(cause: unknown, files: File[]): string | null {
  const code = cause instanceof ApiError ? cause.errorCode : undefined;
  const name = files.map((file) => file.name).join(", ");
  if (code === "file_type_not_allowed") return t("chat.upload.program", { name });
  if (code === "file_too_large" || code === "file_too_large_for_checked_workspace") return t("chat.upload.tooBig", { name, max: MAX_FILE_MB });
  if (code === "upload_total_too_large" || code === "upload_request_too_large") return t("chat.upload.totalTooBig", { max: MAX_TOTAL_MB });
  return null;
}
