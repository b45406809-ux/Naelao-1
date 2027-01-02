// Product Shell API client. Split by domain (D22.W7); import from "@/lib/api" as before.
// Each domain module lives in ./api/<domain>.ts; this file only re-exports them.
export * from "./api/core";
export * from "./api/auth";
export * from "./api/chats";
export * from "./api/approvals";
export * from "./api/projects";
export * from "./api/threads";
export * from "./api/spaces";
export * from "./api/businesses";
export * from "./api/knowledge";
export * from "./api/runs";
export * from "./api/night-learning";
export * from "./api/billing";
export * from "./api/shared-projects";
export * from "./api/api-keys";
export * from "./api/audit";
export * from "./api/data-export";
export * from "./api/import";
export * from "./api/partner-clients";
