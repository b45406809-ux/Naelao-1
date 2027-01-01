import { apiFetch, type SessionCredentials } from "./api/core";

export const getIncidentAlerts = (spaceId: string, session: SessionCredentials) =>
  apiFetch<{ subscribed: boolean }>(`/v1/spaces/${encodeURIComponent(spaceId)}/incident-alerts`, { session });

export const setIncidentAlerts = (spaceId: string, session: SessionCredentials, subscribed: boolean) =>
  apiFetch<{ subscribed: boolean }>(`/v1/spaces/${encodeURIComponent(spaceId)}/incident-alerts`, { method: "PUT", body: JSON.stringify({ subscribed }), session });
