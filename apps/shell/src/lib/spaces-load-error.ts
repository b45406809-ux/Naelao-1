import { ApiError } from "./request";
import { t } from "./i18n/screens/shell";

/** True when the server refused the sign-in itself, so retrying the same request cannot work. */
export function isRefusedSignIn(cause: unknown): boolean {
  return cause instanceof ApiError && cause.status === 401;
}

/** Keep raw server messages out of shell recovery, while retaining an opaque support reference. */
export function describeSpacesLoadFailure(cause: unknown): { detail: string; reference?: string } {
  const error = cause instanceof ApiError ? cause : undefined;
  const status = error?.status;
  const detail = status === 401
    ? t("shell.page.spaces.401")
    : status === 403
      ? t("shell.page.spaces.403")
      : status === 0
        ? t("shell.page.spaces.offline")
        : status === 429
          ? t("shell.page.spaces.429")
          : status !== undefined && status >= 500
            ? t("shell.page.spaces.server")
            : t("shell.page.spaces.other");
  const reference = error?.requestId;
  return reference && /^[A-Za-z0-9._:-]{1,128}$/.test(reference) ? { detail, reference } : { detail };
}
