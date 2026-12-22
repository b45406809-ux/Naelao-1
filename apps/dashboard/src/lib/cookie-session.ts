// D01.W6: with cookie sessions on, the team token lives in an HttpOnly cookie on the console's own
// origin. The page keeps only the token's readable claims with an empty signature, which signs
// nothing in; calls made while holding that form go through /api/naelao, which adds the real token.
export const COOKIE_HEADER = "x-naelao-cookie-session";

export const cookieSessionsEnabled = () => process.env.NEXT_PUBLIC_COOKIE_SESSIONS === "true";

export const isCookieSession = (token: string | null): boolean => !!token && token.endsWith(".");

export async function adoptCookieSession(token: string): Promise<string> {
  if (!cookieSessionsEnabled() || isCookieSession(token)) return token;
  const response = await fetch("/api/session", {
    method: "POST", headers: { "content-type": "application/json", [COOKIE_HEADER]: "1" }, body: JSON.stringify({ token }),
  });
  // Fail the sign-in rather than fall back to keeping the token where scripts can read it.
  if (!response.ok) throw new Error("Could not start a secure session. Try signing in again.");
  return `${token.split(".").slice(0, 2).join(".")}.`;
}
