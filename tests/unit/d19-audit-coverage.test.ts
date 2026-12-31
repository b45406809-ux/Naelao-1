// D19.8.8 / D19.M5.3 (T0-13): mutating routes that change schedules, approvals, payer decisions,
// ownership, membership or admin oversight must call an audit writer inside the handler.
// Scope and accepted writers are a Ruling (see the comments); a route without a writer call needs
// a written exemption below, and a route that gets audited must leave that list.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "../..");
const WORKERS = join(ROOT, "workers");
const ROUTE_RECEIVERS = new Set(["app", "api", "routes", "r", "router", "v1", "admin"]);
const MUTATING = new Set(["post", "put", "patch", "delete"]);

// Ruling: sensitive = the spec's D19.M5.3 list (schedule revisions, approvals, payer decisions,
// ownership transfers, admin oversight, membership and grants). Cost if wrong: a route outside
// the list is unaudited without the lint noticing; widen the regex rather than the baseline.
const SENSITIVE = /schedule|approv|payer|mandate|transfer|owner|admin|member|role|erase|grant|permission|revision|oversight|invit|ownership/i;

// Ruling: an audit writer is a call whose name is an audit writer (writeAudit and its record,
// append, insert, persist variants). Spend gates such as withAuditGate are NOT audit writers.
// Cost if wrong: a handler that writes an audit row under a different name is flagged (safe side).
const AUDIT_WRITER = /^(?:writeAudit|recordAudit|appendAudit|insertAudit|persistAudit|write[A-Za-z]*AuditEvent|record[A-Za-z]*AuditEvent)$/;

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (full.endsWith(".ts") && !full.endsWith(".test.ts") && full.includes("/src/")) out.push(full);
  }
  return out;
}

function calleeName(expr: ts.Expression): string {
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
  return "";
}

/** Every mutating route: `key` is "file METHOD path", `audited` whether the handler calls a writer. */
function mutatingRoutes(): Array<{ key: string; sensitive: boolean; audited: boolean }> {
  const found: Array<{ key: string; sensitive: boolean; audited: boolean }> = [];
  for (const file of sourceFiles(WORKERS)) {
    const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        MUTATING.has(node.expression.name.text) &&
        ts.isIdentifier(node.expression.expression) &&
        ROUTE_RECEIVERS.has(node.expression.expression.text) &&
        node.arguments.length >= 2
      ) {
        const path = node.arguments[0]!.getText(sf);
        const handler = node.arguments[node.arguments.length - 1]!;
        let audited = false;
        const scan = (n: ts.Node): void => {
          if (ts.isCallExpression(n) && AUDIT_WRITER.test(calleeName(n.expression))) audited = true;
          ts.forEachChild(n, scan);
        };
        scan(handler);
        found.push({
          key: `${relative(ROOT, file)} ${node.expression.name.text.toUpperCase()} ${path}`,
          sensitive: SENSITIVE.test(path),
          audited,
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return found;
}

// Sensitive routes that need no writer call in the handler, each with the reason. Keys are
// "file METHOD path". A new entry needs a written reason: the record that already exists, or why
// there is nothing to record.
const S = "workers/spaces/src/index.ts";
const QA = "Staging-only synthetic QA data behind the QA seed guard; no user authority changes.";
const ERASE = "Internal HMAC-only erasure fan-out; the erasure request itself is recorded in gdpr_requests by the route a person calls.";
const INVITE = "space_member_invitations keeps actor and time, and the Space audit log (routes/audit.ts) reads it; a writeAudit row would double it.";
const SAME_BATCH = "Writes its audit_log row in the same D1 batch as the change.";
const RETIRED = "Retired route: answers 410 and changes nothing.";
const EXEMPT: Record<string, string> = {
  "workers/agents/src/index.ts POST \"/internal/qa/seed/scheduled-job-runs\"": QA,
  "workers/agents/src/index.ts POST \"/internal/qa/unseed/scheduled-job-runs\"": QA,
  [`${S} POST "/internal/qa/seed/scheduled-jobs"`]: QA,
  [`${S} POST "/internal/qa/unseed/scheduled-jobs"`]: QA,
  "workers/agents/src/index.ts POST \"/internal/workspaces/erase\"": ERASE,
  "workers/agents/src/communications/routes.ts POST \"/internal/assistant-communications/erase\"": ERASE,
  [`${S} DELETE "/internal/tenant/:tenantId/spaces/:spaceId/product-users/erase"`]: ERASE,
  [`${S} DELETE "/internal/tenant/:tenantId/spaces/:spaceId/domains/erase"`]: ERASE,
  "workers/agents/src/index.ts POST \"/internal/scheduled-jobs/manual-runs\"":
    "Internal half of the Space manual-run route, which records the audit row with the person who asked.",
  "workers/agents/src/communications/routes.ts POST \"/internal/managed-services/agreements/:agreementId/approve\"":
    "approveCommercialAgreement writes managed_service_commercial_agreement_audit (actor, reason, before/after) in the same batch.",
  [`${S} PUT \`\${spaceSharedProjectKnowledgePath}/:instanceId/knowledge-grants\``]:
    "SpaceDO appends extension_project_knowledge_events (actor, revision, publications) in the same transaction.",
  [`${S} POST "/spaces/:spaceId/member-invitations"`]: INVITE,
  [`${S} DELETE "/spaces/:spaceId/member-invitations/:invitationId"`]: INVITE,
  [`${S} POST "/spaces/:spaceId/member-invitations/:invitationId/redeem"`]: INVITE,
  [`${S} POST "/spaces/:spaceId/scheduled-jobs"`]:
    "Writes the initial scheduled_job_revisions row with its author, which the Space audit log reads as job_schedule_created.",
  "workers/spaces/src/routes/imports.ts POST \"/spaces/:spaceId/imports/memories/:id/:decision{approve|reject}\"":
    "A signed-in person reviews memory imported into their own chats; no authority over anyone else changes. Ruling: not a D19.M5.3 approval.",
  [`${S} POST "/spaces/:spaceId/projects/:projectId/members"`]: RETIRED,
  [`${S} DELETE "/spaces/:spaceId/projects/:projectId/members/:userId"`]: RETIRED,
  "workers/spaces/src/member-role-change.ts PATCH MEMBERSHIP_PATH": SAME_BATCH,
  "workers/spaces/src/member-role-change.ts DELETE MEMBER_PATH": SAME_BATCH,
  "workers/spaces/src/space-ownership-transfer.ts POST `${base}/:transferId/accept`": SAME_BATCH,
  "workers/spaces/src/space-ownership-transfer.ts POST `${base}/:transferId/cancel`": "Writes its audit_log row right after the change.",
  "workers/spaces/src/routes/bot-app-grants.ts PUT BOT_APP_GRANTS_PATH":
    "Writes bot_app_grant_audit in the same batch; the Space audit log reads it.",
};

describe("sensitive mutating routes call an audit writer (D19.8.8, T0-13)", () => {
  const routes = mutatingRoutes();

  it("the scan finds the mutating routes it is meant to check", () => {
    expect(routes.length).toBeGreaterThan(100);
    expect(routes.filter((r) => r.sensitive).length).toBeGreaterThan(0);
  });

  it("every sensitive route calls an audit writer or is exempt with a reason", () => {
    const newlyUnaudited = routes
      .filter((r) => r.sensitive && !r.audited && !(r.key in EXEMPT))
      .map((r) => r.key);
    expect(newlyUnaudited).toEqual([]);
  });

  it("no exemption is stale: every exempt route still exists and calls no writer", () => {
    const current = new Map(routes.map((r) => [r.key, r]));
    const stale = Object.keys(EXEMPT).filter((k) => {
      const r = current.get(k);
      return !r || r.audited || !r.sensitive;
    });
    expect(stale).toEqual([]);
  });
});
