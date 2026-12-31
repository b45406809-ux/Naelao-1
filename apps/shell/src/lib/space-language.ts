import { apiFetch, type SessionCredentials } from "./api/core";

export const getSpaceDefaultLanguage = (spaceId: string, session: SessionCredentials) =>
  apiFetch<{ default_language: string | null }>(`/v1/spaces/${encodeURIComponent(spaceId)}/default-language`, { session });

export const setSpaceDefaultLanguage = (spaceId: string, session: SessionCredentials, default_language: string | null) =>
  apiFetch<{ default_language: string | null }>(`/v1/spaces/${encodeURIComponent(spaceId)}/default-language`, { method: "PUT", body: JSON.stringify({ default_language }), session });
