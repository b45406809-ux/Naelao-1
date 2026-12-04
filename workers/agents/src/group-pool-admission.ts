/** Group-pool cap exhaustion selects the normal caller-funded path. Other failures stay closed. */
export function groupPoolAdmissionDisposition(
  enabled: boolean,
  status: number,
): "host_pool" | "caller" | "unavailable" {
  if (!enabled || status === 402) return "caller";
  return status >= 200 && status < 300 ? "host_pool" : "unavailable";
}
