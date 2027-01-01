// 11.G8: changing a Space's own OpenRouter key needs an admin for team sign-ins too. Product users are
// judged by their Space role in requireSpaceMembership; team sign-ins pass that one untouched.
import { createMiddleware } from "hono/factory";

export const requireTeamAdminToWrite = createMiddleware(async (c, next) => {
  if (c.req.method !== "GET" && !["owner", "admin", "product_end_user"].includes(c.req.header("x-naelao-role") ?? "")) {
    return c.json({ error_code: "forbidden", message: "Only an owner or admin can change the Space's keys" }, 403);
  }
  return next();
});

/** The model setting is also written by internal callers that state no role, so only a named non-admin is refused. */
export const refuseTeamMemberModelWrite = createMiddleware(async (c, next) => {
  if (c.req.method !== "GET" && ["member", "viewer"].includes(c.req.header("x-naelao-role") ?? "")) {
    return c.json({ error_code: "forbidden", message: "Only an owner or admin can change the Space's model" }, 403);
  }
  return next();
});
