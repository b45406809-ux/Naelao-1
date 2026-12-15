/** Group-pool cap exhaustion selects the normal caller-funded path. Other failures stay closed. */
export function groupPoolAdmissionDisposition(
  enabled: boolean,
  status: number,
): "host_pool" | "caller" | "unavailable" {
  if (!enabled || status === 402) return "caller";
  return status >= 200 && status < 300 ? "host_pool" : "unavailable";
}

/** Reserve the host bot's project cap before inference, falling back only when it is exhausted. */
export async function reserveGroupPoolForInference(
  enabled: boolean,
  reserve: () => Promise<{ status: number }>,
  onReserved: () => void,
): Promise<"host_pool" | "caller"> {
  if (!enabled) return "caller";

  let response: { status: number };
  try {
    response = await reserve();
  } catch {
    throw new Error("group_pool_reservation_unavailable");
  }

  const disposition = groupPoolAdmissionDisposition(true, response.status);
  if (disposition === "unavailable") throw new Error("group_pool_reservation_unavailable");
  if (disposition === "host_pool") onReserved();
  return disposition;
}

export function forgetGroupPoolReservation<T>(
  reservationId: string,
  reservations: Map<string, T>,
  pendingReservationIds: string[],
): void {
  reservations.delete(reservationId);
  const pendingIndex = pendingReservationIds.indexOf(reservationId);
  if (pendingIndex >= 0) pendingReservationIds.splice(pendingIndex, 1);
}

/** Keep a hold tracked until the spend service confirms release so run-final cleanup can retry. */
export async function releaseTrackedGroupPoolReservation<T>(
  reservationId: string,
  reservations: Map<string, T>,
  pendingReservationIds: string[],
  release: () => Promise<boolean>,
): Promise<boolean> {
  let released: boolean;
  try {
    released = await release();
  } catch {
    released = false;
  }
  if (!released) return false;
  forgetGroupPoolReservation(reservationId, reservations, pendingReservationIds);
  return true;
}
