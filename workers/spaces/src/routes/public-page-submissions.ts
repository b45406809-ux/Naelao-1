// D15-03 / D15.7 item 5: the Space route that lists a public page's form submissions.
//   GET /spaces/:spaceId/apps/:appId/public-submissions?slug=<slug>[&format=csv]
// Owners and admins only (requireSpaceMembership GET "admin"; members and viewers get 403). The data is
// the append-only public_page_action_submissions table in the app's MicroAppDO. format=csv returns an
// attachment; the default is the JSON list the DO returns.

import type { Hono } from "hono";
import { requireInternalHmac } from "@naelao/http";
import type { Env } from "../index.js";
import { requireSpaceMembership } from "../space-auth.js";
import { gadgetActorId } from "../do/MicroAppDO.js";
import { traced } from "@naelao/tracing";

export interface PublicSubmission {
  submissionId: string;
  action: string;
  payload: unknown;
  createdAt: string;
}

/** One CSV cell: formula-injection guard first, then RFC 4180 quoting. */
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value);
  // A leading = + - @ tab or CR would be evaluated as a formula by spreadsheet apps, so prefix a quote.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** CSV with fixed columns (submission_id, action, created_at), then the sorted union of payload keys. */
export function submissionsToCsv(submissions: PublicSubmission[]): string {
  const keys = new Set<string>();
  for (const submission of submissions) {
    if (submission.payload && typeof submission.payload === "object" && !Array.isArray(submission.payload))
      for (const key of Object.keys(submission.payload)) keys.add(key);
  }
  const columns = [...keys].sort();
  const header = ["submission_id", "action", "created_at", ...columns].map(csvCell).join(",");
  const rows = submissions.map((submission) => {
    const payload = (submission.payload && typeof submission.payload === "object" ? submission.payload : {}) as Record<string, unknown>;
    return [submission.submissionId, submission.action, submission.createdAt, ...columns.map((column) => payload[column])]
      .map(csvCell).join(",");
  });
  return [header, ...rows].map((line) => `${line}\r\n`).join("");
}

export function registerPublicSubmissionRoutes(app: Hono<{ Bindings: Env }>): void {
  const path = "/spaces/:spaceId/apps/:appId/public-submissions";
  app.use(path, requireInternalHmac((c) => (c as unknown as { env: Env }).env.PLATFORM_SECRET));
  app.use(path, requireSpaceMembership({ GET: "admin" }));
  app.get(path, async (c) => {
    const spaceId = c.req.param("spaceId") ?? "";
    const appId = c.req.param("appId") ?? "";
    const slug = c.req.query("slug") ?? "";
    if (!slug) return c.json({ error_code: "invalid_public_page_slug" }, 400);
    const actor = gadgetActorId(c.env.MICRO_APP_DO, { scope: "SPACE_SHARED", spaceId, appId });
    const response = await traced(c.env.MICRO_APP_DO.get(actor)).fetch(
      new Request(`http://micro-app/page/submissions?slug=${encodeURIComponent(slug)}`));
    if (!response.ok) return new Response(response.body, { status: response.status, headers: { "content-type": "application/json" } });
    const body = await response.json() as { submissions: PublicSubmission[] };
    if (c.req.query("format") !== "csv") return c.json(body);
    return new Response(submissionsToCsv(body.submissions), {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${slug.replace(/[^A-Za-z0-9_-]/g, "_")}-submissions.csv"`,
        "cache-control": "no-store",
      },
    });
  });
}
