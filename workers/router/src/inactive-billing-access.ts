const INACTIVE_BILLING_ROUTES = new Set([
  "GET /billing/subscription",
  "GET /billing/dunning-notifications",
  "GET /billing/notification-deliveries",
  "GET /billing/invoices",
  "POST /billing/checkout",
  "POST /billing/topup",
  "POST /billing/portal",
]);

/** Keep lapsed builder JWTs on the account's billing and plan-recovery surface only. */
export function isInactiveBillingRouteAllowed(method: string, pathname: string): boolean {
  const path = pathname.replace(/^\/v1(?=\/|$)/, "");
  return INACTIVE_BILLING_ROUTES.has(`${method.toUpperCase()} ${path}`);
}
