import { createLogger } from "@naelao/logger";
import { errorLabel } from "./log-safe.js";
import type { ApiError } from "@naelao/types";

// R-D19-1: error logs go through the PII scrubber; never console.error a raw error here.
const log = createLogger("http");

/** The scrubber keeps only name and message of an Error, so the stack is passed as its own string. */
function errorFields(err: unknown): Record<string, unknown> {
  return err instanceof Error
    ? { error_name: err.name, error: errorLabel(err), stack: err.stack?.split("\n").filter((line) => /^\s+at /.test(line)).join("\n") }
    : { error_name: typeof err };
}

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export function badRequest(
  message: string,
  details?: Record<string, unknown>
): HttpError {
  return new HttpError(400, "bad_request", message, details);
}

export function unauthorized(message = "Unauthorized"): HttpError {
  return new HttpError(401, "unauthorized", message);
}

export function forbidden(message = "Forbidden"): HttpError {
  return new HttpError(403, "forbidden", message);
}

export function notFound(resource = "Resource"): HttpError {
  return new HttpError(404, "not_found", `${resource} not found`);
}

export function tooManyRequests(retryAfter?: number): HttpError {
  return new HttpError(429, "rate_limited", "Too many requests", {
    retry_after: retryAfter,
  });
}

export function internalError(message = "Internal server error"): HttpError {
  return new HttpError(500, "internal_error", message);
}

export function errorResponse(err: unknown, requestId: string): Response {
  if (err instanceof HttpError) {
    const isServerError = err.status >= 500;
    if (isServerError) {
      log.error("HTTP server error", { ...errorFields(err), event: "http_error", request_id: requestId, code: err.code, status: err.status });
    }
    const body: ApiError = {
      error_code: isServerError ? "internal_error" : err.code,
      message: isServerError ? "An unexpected error occurred" : err.message,
      request_id: requestId,
      ...(!isServerError && err.details !== undefined
        ? { details: err.details }
        : {}),
    };
    return Response.json(body, { status: err.status });
  }

  log.error("Unhandled error", {
    ...errorFields(err),
    event: "unhandled_error",
    request_id: requestId,
    code: "internal_error",
    status: 500,
  });
  const body: ApiError = {
    error_code: "internal_error",
    message: "An unexpected error occurred",
    request_id: requestId,
  };
  return Response.json(body, { status: 500 });
}
