// D19.8.8 / D19.M5.3 (T0-13): mutating routes that change schedules, approvals, payer decisions,
// ownership, membership or admin oversight must call an audit writer inside the handler.
// Scope and accepted writers are a Ruling (see the comments); the baseline is a ratchet:
// existing unaudited routes may not gain company, and a route that gets audited must leave the list.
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

// Unaudited sensitive routes at the time this lint landed (D19.8.8). Each row is a debt item: a
// route that gains an audit writer leaves this list; a new sensitive route must be audited.
const UNAUDITED_SENSITIVE_BASELINE = new Set<string>([
  "workers/admin/src/index.ts PATCH \"/admin/tenants/:tenantId\"",
  "workers/admin/src/index.ts POST \"/admin/feature-flags\"",
  "workers/admin/src/index.ts PATCH \"/admin/failures/:id/reviewed\"",
  "workers/admin/src/index.ts POST \"/admin/products/:spaceId/suspend\"",
  "workers/admin/src/index.ts POST \"/admin/products/:spaceId/restore\"",
  "workers/agentport/src/core/routes.ts POST \"/accounts/:accountId/grants\"",
  "workers/agentport/src/core/routes.ts DELETE \"/grants/:grantId\"",
  "workers/agents/src/communications/routes.ts POST \"/internal/managed-services/agreements/:agreementId/approve\"",
  "workers/agents/src/communications/routes.ts POST \"/internal/assistant-communications/erase\"",
  "workers/agents/src/index.ts POST \"/internal/qa/seed/scheduled-job-runs\"",
  "workers/agents/src/index.ts POST \"/internal/qa/unseed/scheduled-job-runs\"",
  "workers/agents/src/index.ts POST \"/internal/workspaces/erase\"",
  "workers/agents/src/index.ts POST \"/internal/workspaces/revision-restore\"",
  "workers/agents/src/index.ts POST \"/internal/scheduled-jobs/manual-runs\"",
  "workers/agents/src/index.ts PUT \"/spaces/:spaceId/sessions/:sessionId/approvals/:approvalId/approve\"",
  "workers/agents/src/index.ts PUT \"/spaces/:spaceId/sessions/:sessionId/approvals/:approvalId/reject\"",
  "workers/agents/src/index.ts POST \"/internal/agent-approvals\"",
  "workers/agents/src/index.ts POST \"/internal/agent-approvals/consume\"",
  "workers/agents/src/index.ts PUT \"/spaces/:spaceId/sessions/:sessionId/approvals/:approvalId/answer\"",
  "workers/knowledge/src/index.ts POST \"/spaces/:spaceId/kb/projects/:projectId/sources/website/:docId/schedule\"",
  "workers/sandboxes/src/index.ts POST \"/computers/:id/artifact-transfers/:transferId/reconcile\"",
  "workers/sandboxes/src/index.ts POST \"/computers/:id/artifact-transfers/:transferId/publish\"",
  "workers/spaces/src/index.ts POST \"/internal/qa/seed/scheduled-jobs\"",
  "workers/spaces/src/index.ts POST \"/internal/qa/unseed/scheduled-jobs\"",
  "workers/spaces/src/index.ts DELETE \"/internal/tenant/:tenantId/spaces/:spaceId/product-users/erase\"",
  "workers/spaces/src/index.ts DELETE \"/internal/tenant/:tenantId/spaces/:spaceId/domains/erase\"",
  "workers/spaces/src/index.ts PUT `${spaceSharedProjectKnowledgePath}/:instanceId/knowledge-grants`",
  "workers/spaces/src/index.ts PATCH \"/spaces/:spaceId/shared-extension-installations/:instanceId/filesystem-grants\"",
  "workers/spaces/src/index.ts POST \"/spaces/:spaceId/member-invitations\"",
  "workers/spaces/src/index.ts DELETE \"/spaces/:spaceId/member-invitations/:invitationId\"",
  "workers/spaces/src/index.ts POST \"/spaces/:spaceId/member-invitations/:invitationId/redeem\"",
  "workers/spaces/src/index.ts POST \"/spaces/:spaceId/member-role-reviews\"",
  "workers/spaces/src/index.ts DELETE \"/spaces/:spaceId/member-role-reviews/:reviewId\"",
  "workers/spaces/src/index.ts PUT projectExtensionResourceGrantsPath",
  "workers/spaces/src/index.ts DELETE projectExtensionResourceGrantsPath",
  "workers/spaces/src/index.ts POST botOwnershipTransferRequestPath",
  "workers/spaces/src/index.ts POST botOwnershipTransferActionPath",
  "workers/spaces/src/index.ts POST \"/spaces/:spaceId/projects/:projectId/members\"",
  "workers/spaces/src/index.ts DELETE \"/spaces/:spaceId/projects/:projectId/members/:userId\"",
  "workers/spaces/src/index.ts POST \"/spaces/:spaceId/projects/:projectId/learnings/:suggestionId/:decision{approve|reject}\"",
  "workers/spaces/src/index.ts POST \"/spaces/:spaceId/local-grants\"",
  "workers/spaces/src/index.ts DELETE \"/spaces/:spaceId/local-grants/:grantId\"",
  "workers/spaces/src/index.ts POST \"/spaces/:spaceId/sub-spaces/:subId/members\"",
  "workers/spaces/src/index.ts DELETE \"/spaces/:spaceId/sub-spaces/:subId/members/:userId\"",
  "workers/spaces/src/index.ts POST \"/spaces/:spaceId/scheduled-jobs\"",
  "workers/spaces/src/index.ts PATCH \"/spaces/:spaceId/scheduled-jobs/:jobId\"",
  "workers/spaces/src/index.ts DELETE \"/spaces/:spaceId/scheduled-jobs/:jobId\"",
  "workers/spaces/src/index.ts POST scheduledJobManualRunsPath",
  "workers/spaces/src/index.ts POST scheduledJobRunReconciliationsPath",
  "workers/spaces/src/index.ts POST \"/spaces/:spaceId/groups/:threadId/invites\"",
  "workers/spaces/src/index.ts DELETE \"/spaces/:spaceId/groups/:threadId/members/:botId\"",
  "workers/spaces/src/index.ts POST `/spaces/:spaceId/group-invitations/:membershipId/${action}`",
  "workers/spaces/src/member-role-change.ts PATCH MEMBERSHIP_PATH",
  "workers/spaces/src/member-role-change.ts DELETE MEMBER_PATH",
  "workers/spaces/src/routes/bot-app-grants.ts PUT BOT_APP_GRANTS_PATH",
  "workers/spaces/src/space-ownership-transfer.ts POST `${base}/:transferId/accept`",
  "workers/spaces/src/space-ownership-transfer.ts POST `${base}/:transferId/cancel`",
]);

describe("sensitive mutating routes call an audit writer (D19.8.8, T0-13)", () => {
  const routes = mutatingRoutes();

  it("the scan finds the mutating routes it is meant to check", () => {
    expect(routes.length).toBeGreaterThan(100);
    expect(routes.filter((r) => r.sensitive).length).toBeGreaterThan(0);
  });

  it("no sensitive route is unaudited beyond the baseline", () => {
    const newlyUnaudited = routes
      .filter((r) => r.sensitive && !r.audited && !UNAUDITED_SENSITIVE_BASELINE.has(r.key))
      .map((r) => r.key);
    expect(newlyUnaudited).toEqual([]);
  });

  it("the baseline is not stale: every baselined route still exists and is still unaudited", () => {
    const current = new Map(routes.map((r) => [r.key, r]));
    const stale = [...UNAUDITED_SENSITIVE_BASELINE].filter((k) => {
      const r = current.get(k);
      return !r || r.audited || !r.sensitive;
    });
    expect(stale).toEqual([]);
  });
});
