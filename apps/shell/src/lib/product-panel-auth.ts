/** Global provider/computer management endpoints are not part of Product sessions yet. */
export function isProductPanelAuthUnavailable(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { status?: unknown; errorCode?: unknown; message?: unknown };
  return candidate.status === 401
    && candidate.errorCode === "unauthorized"
    && candidate.message === "Malformed JWT";
}

export const PRODUCT_PANEL_UNAVAILABLE_MESSAGE =
  "Computer and provider management is not available from this customer workspace yet.";
