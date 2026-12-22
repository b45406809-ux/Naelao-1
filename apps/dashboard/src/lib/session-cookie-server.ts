// Server half of the console's cookie session (see cookie-session.ts).
import { COOKIE_HEADER } from "./cookie-session";

export const COOKIE = "__Host-naelao-team";
export const ATTRIBUTES = "Path=/; HttpOnly; Secure; SameSite=Strict";

/** A custom header cannot be sent cross-site without CORS, and a browser's Origin must be this one. */
export function fromThisConsole(request: Request): boolean {
  const origin = request.headers.get("origin");
  return request.headers.get(COOKIE_HEADER) === "1" && (!origin || origin === new URL(request.url).origin);
}

export function sessionToken(request: Request): string | null {
  return request.headers.get("cookie")?.split(";").map(v => v.trim()).find(v => v.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) || null;
}

export function apiBase(): string {
  return process.env.NAELAO_API_URL ?? process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8787";
}
