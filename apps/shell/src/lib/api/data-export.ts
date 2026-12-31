// 11.G2: the signed-in person's data exports and account deletion.
import { ApiError } from "../request";
import { API_URL, apiFetch, type SessionCredentials } from "./core";

export interface DataExport {
  id: string;
  scope: "user" | "space";
  space_id: string;
  status: "queued" | "running" | "ready" | "failed" | "expired";
  size_bytes: number | null;
  created_at: string;
  expires_at: string | null;
}
export interface AccountDeletion {
  status: "none" | "scheduled" | "running" | "cancelled" | "completed";
  execute_after?: string;
}

const me = (spaceId: string) => `/v1/spaces/${encodeURIComponent(spaceId)}/product-users/me`;

export const listDataExports = (spaceId: string, session: SessionCredentials) =>
  apiFetch<{ data: DataExport[] }>(`${me(spaceId)}/data-exports`, { session, cache: "no-store" });
export const startDataExport = (spaceId: string, session: SessionCredentials, scope: DataExport["scope"]) =>
  apiFetch<{ id: string }>(`${me(spaceId)}/data-exports`, { method: "POST", session, body: JSON.stringify({ scope }) });
export const getAccountDeletion = (spaceId: string, session: SessionCredentials) =>
  apiFetch<AccountDeletion>(`${me(spaceId)}/deletion`, { session, cache: "no-store" });
export const requestAccountDeletion = (spaceId: string, session: SessionCredentials) =>
  apiFetch<AccountDeletion>(`${me(spaceId)}/deletion`, { method: "POST", session });
export const cancelAccountDeletion = (spaceId: string, session: SessionCredentials) =>
  apiFetch<AccountDeletion>(`${me(spaceId)}/deletion`, { method: "DELETE", session });

/** The zip itself. A plain link cannot send the sign-in, so the file is fetched and then saved. */
export async function downloadDataExport(spaceId: string, session: SessionCredentials, id: string): Promise<Blob> {
  const cookie = session.sessionToken === "cookie";
  const headers = new Headers({ "x-naelao-end-user-id": session.endUserId });
  if (!cookie) headers.set("authorization", `Bearer ${session.sessionToken}`);
  const response = await fetch(`${cookie ? "/api/naelao" : API_URL}${me(spaceId)}/data-exports/${encodeURIComponent(id)}/download`,
    { headers, cache: "no-store", ...(cookie ? { credentials: "include" as const } : {}) });
  if (!response.ok) throw new ApiError(response.status === 410 ? "This download has expired. Make a new one." : "The download did not work. Try again.", response.status);
  return response.blob();
}
