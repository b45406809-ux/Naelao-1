import { ApiError } from "./request";

/** True when the server refused the sign-in itself, so retrying the same request cannot work. */
export function isRefusedSignIn(cause: unknown): boolean {
  return cause instanceof ApiError && cause.status === 401;
}

/** Keep raw server messages out of shell recovery, while retaining an opaque support reference. */
export function describeSpacesLoadFailure(cause: unknown): { detail: string; reference?: string } {
  const error = cause instanceof ApiError ? cause : undefined;
  const status = error?.status;
  const detail = status === 401
    ? "Naelao couldn’t confirm your sign-in. If retrying doesn’t help, sign in again."
    : status === 403
      ? "This sign-in doesn’t have access to the Space list. Check that you’re using the right account."
      : status === 0
        ? "Naelao couldn’t reach the server. Check your connection and try again."
        : status === 429
          ? "Too many requests. Wait a moment and try again."
          : status !== undefined && status >= 500
            ? "The Spaces service didn’t respond successfully. Try again in a moment."
            : "Try again. If the problem continues, contact support.";
  const reference = error?.requestId;
  return reference && /^[A-Za-z0-9._:-]{1,128}$/.test(reference) ? { detail, reference } : { detail };
}
