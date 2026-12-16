// D19.8.4 (T0-1): one trace id per request. withTrace(target, trace) stamps every service-binding
// fetch with a traceparent that keeps the trace id and mints a child span. The lint below is a
// ratchet: service-binding fetch sites that do not go through withTrace may not increase.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import {
  generateTraceId,
  parseTraceparent,
  traceparentFor,
  withTrace,
} from "../../packages/tracing/src/index.js";

const WORKERS = join(__dirname, "../../workers");
const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const PARENT_SPAN = "00f067aa0ba902b7";
const INCOMING = `00-${TRACE}-${PARENT_SPAN}-01`;

function recordingTarget() {
  const seen: Request[] = [];
  return {
    seen,
    target: {
      async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
        seen.push(new Request(input as RequestInfo, init));
        return new Response("ok");
      },
    },
  };
}

describe("trace propagation helper (D19.8.4, T0-1)", () => {
  it("withTrace stamps the outgoing request with the same trace id and a new child span", async () => {
    const { target, seen } = recordingTarget();
    const traced = withTrace(target, { traceId: TRACE, sampled: true });
    await traced.fetch(new Request("https://spaces.internal/x"));
    const sent = parseTraceparent(seen[0]!.headers.get("traceparent"));
    expect(sent).not.toBeNull();
    expect(sent!.traceId).toBe(TRACE);
    expect(sent!.parentSpanId).not.toBe(PARENT_SPAN);
    expect(seen[0]!.headers.get("x-trace-id")).toBe(TRACE);
  });

  it("each outgoing call gets its own child span id", async () => {
    const { target, seen } = recordingTarget();
    const traced = withTrace(target, { traceId: TRACE });
    await traced.fetch("https://a.internal/one");
    await traced.fetch("https://a.internal/two");
    const a = parseTraceparent(seen[0]!.headers.get("traceparent"))!;
    const b = parseTraceparent(seen[1]!.headers.get("traceparent"))!;
    expect(a.parentSpanId).not.toBe(b.parentSpanId);
  });

  it("withTrace keeps the sampled flag of the trace it was given", async () => {
    const { target, seen } = recordingTarget();
    await withTrace(target, { traceId: TRACE, sampled: false }).fetch("https://a.internal/x");
    expect(parseTraceparent(seen[0]!.headers.get("traceparent"))!.sampled).toBe(false);
  });

  it("traceparentFor reuses a valid incoming trace id and mints a fresh one otherwise", () => {
    const incoming = new Request("https://router.internal/v1/chat", { headers: { traceparent: INCOMING } });
    expect(traceparentFor(incoming).traceId).toBe(TRACE);
    const none = traceparentFor(new Request("https://router.internal/v1/chat"));
    expect(none.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(none.traceId).not.toBe(TRACE);
    const junk = traceparentFor(new Request("https://router.internal/", { headers: { traceparent: "00-zz-zz-01" } }));
    expect(junk.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(junk.traceId).not.toBe(generateTraceId());
  });

  it("withTrace does not overwrite a traceparent the caller already set", async () => {
    const { target, seen } = recordingTarget();
    const explicit = `00-${"a".repeat(32)}-${"b".repeat(16)}-01`;
    await withTrace(target, { traceId: TRACE }).fetch(new Request("https://a.internal/x", { headers: { traceparent: explicit } }));
    expect(seen[0]!.headers.get("traceparent")).toBe(explicit);
  });
});

// ── Lint ratchet ───────────────────────────────────────────────────────────────
// A service-binding call looks like `this.env.SPACES_WORKER.fetch(` or `ctx.env.spacesWorker.fetch(`.
// Calls wrapped as `withTrace(...).fetch(` or held in a traced variable do not match.
const BINDING_FETCH = /\b[A-Za-z_]*(?:WORKER|Worker|MCP_HUB)\??\.fetch\(/g;

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (full.endsWith(".ts") && !full.endsWith(".test.ts") && full.includes("/src/")) out.push(full);
  }
  return out;
}

function untracedBindingCalls(): Map<string, number> {
  const counts = new Map<string, number>();
  for (const file of sourceFiles(WORKERS)) {
    const hits = readFileSync(file, "utf8").match(BINDING_FETCH)?.length ?? 0;
    if (hits > 0) counts.set(relative(join(__dirname, "../.."), file), hits);
  }
  return counts;
}

// Baseline measured when the helper landed (D19.8.4). Callers are migrated to withTrace in worker
// files owned by other lanes; each migration lowers its row. Raising a row needs a Ruling.
const BASELINE: Record<string, number> = {
  "workers/agents/src/communications/agentmail.ts": 1,
  "workers/agents/src/communications/agentport-share-reconciliation.ts": 1,
  "workers/agents/src/communications/approval-decisions.ts": 1,
  "workers/agents/src/communications/conversations.ts": 2,
  "workers/agents/src/communications/core.ts": 5,
  "workers/agents/src/communications/delivery-policy.ts": 2,
  "workers/agents/src/communications/erasure.ts": 1,
  "workers/agents/src/communications/execution-pipeline.ts": 1,
  "workers/agents/src/communications/higgsfield-agentport.ts": 1,
  "workers/agents/src/communications/managed-carrier-billing.ts": 1,
  "workers/agents/src/communications/managed-resource-grants.ts": 1,
  "workers/agents/src/communications/managed-resource-registration.ts": 1,
  "workers/agents/src/communications/managed-service-billing.ts": 2,
  "workers/agents/src/communications/managed-service-cost-budgets.ts": 4,
  "workers/agents/src/communications/phone-provider.ts": 1,
  "workers/agents/src/communications/phone-webhooks.ts": 3,
  "workers/agents/src/communications/phones.ts": 5,
  "workers/agents/src/communications/routes.ts": 3,
  "workers/agents/src/communications/telnyx-account.ts": 4,
  "workers/agents/src/communications/telnyx-agentport.ts": 1,
  "workers/agents/src/communications/telnyx-extension-voice-runtime.ts": 1,
  "workers/agents/src/communications/telnyx-live-calls.ts": 2,
  "workers/agents/src/communications/telnyx-webhook.ts": 1,
  "workers/agents/src/communications/userport-agentport-sync.ts": 2,
  "workers/agents/src/connectors/calendar-connector.ts": 3,
  "workers/agents/src/do/LocalTunnelDO.ts": 1,
  "workers/agents/src/do/NaelaoAgentDO.ts": 135,
  "workers/agents/src/do/WorkflowRunDO.ts": 2,
  "workers/agents/src/index.ts": 119,
  "workers/agents/src/script-engine/loop.ts": 1,
  "workers/agents/src/script-engine/prebuilt/approvals.ts": 1,
  "workers/agents/src/script-engine/prebuilt/assistant-mail.ts": 1,
  "workers/agents/src/script-engine/prebuilt/attachments.ts": 1,
  "workers/agents/src/script-engine/prebuilt/code-exec.ts": 2,
  "workers/agents/src/script-engine/prebuilt/conversation.ts": 2,
  "workers/agents/src/script-engine/prebuilt/knowledge-base.ts": 1,
  "workers/agents/src/script-engine/prebuilt/notifications.ts": 3,
  "workers/agents/src/script-engine/prebuilt/project-coordination.ts": 2,
  "workers/agents/src/script-engine/prebuilt/schedule.ts": 1,
  "workers/agents/src/script-engine/prebuilt/skill-manager.ts": 1,
  "workers/agents/src/script-engine/prebuilt/space-blackboard.ts": 1,
  "workers/agents/src/script-engine/prebuilt/space-coordination.ts": 1,
  "workers/agents/src/script-engine/prebuilt/tasks.ts": 1,
  "workers/agents/src/script-engine/prebuilt/web-search.ts": 1,
  "workers/agents/src/script-engine/prebuilt/workspace-admin.ts": 1,
  "workers/agents/src/script-engine/project-memory-client.ts": 1,
  "workers/agents/src/script-engine/vault-proxy.ts": 1,
  "workers/agents/src/telemetry/customer-telemetry.ts": 1,
  "workers/agents/src/tunnels/host.ts": 2,
  "workers/agents/src/user-daily-digest.ts": 2,
  "workers/agents/src/voice/audio-usage-admission.ts": 1,
  "workers/agents/src/voice/dictation-stt.ts": 1,
  "workers/agents/src/voice/durable-turn.ts": 1,
  "workers/agents/src/voice/owner-voice-agent.ts": 1,
  "workers/agents/src/voice/planner-turn.ts": 1,
  "workers/agents/src/workflows/AgentTaskWorkflow.ts": 2,
  "workers/agents/src/workflows/company-automation-workflow.ts": 2,
  "workers/agents/src/workflows/generic-subagent-workflow.ts": 1,
  "workers/agents/src/workflows/outbound-reminder-workflow.ts": 2,
  "workers/agents/src/workflows/report-infra-usage.ts": 4,
  "workers/agents/src/workflows/workflow-host.ts": 4,
  "workers/agents/src/workflows/workflow-orchestration.ts": 3,
  "workers/agents/src/workspace/workspace-project-cleanup.ts": 2,
  "workers/auth/src/builder-password-reset-outbox.ts": 1,
  "workers/auth/src/index.ts": 1,
  "workers/billing/src/index.ts": 1,
  "workers/billing/src/usage-summary.ts": 1,
  "workers/browser/src/BrowserSessionDO.ts": 3,
  "workers/credentials/src/index.ts": 2,
  "workers/eval/src/index.ts": 2,
  "workers/knowledge/src/storage-usage.ts": 1,
  "workers/knowledge/src/website-refresh-usage.ts": 1,
  "workers/marketplace/src/index.ts": 1,
  "workers/mcp-hub/src/agentport-connector-gate.ts": 1,
  "workers/mcp-hub/src/index.ts": 3,
  "workers/mcp-hub/src/userport-revocation.ts": 1,
  "workers/notifications/src/index.ts": 2,
  "workers/provisioner/src/index.ts": 12,
  "workers/router/src/index.ts": 24,
  "workers/sandboxes/src/agent37-agentport-reconciliation.ts": 1,
  "workers/sandboxes/src/agent37-agentport.ts": 1,
  "workers/sandboxes/src/index.ts": 3,
  "workers/security-gateway/src/index.ts": 1,
  "workers/spaces/src/assistant-communication-erasure.ts": 1,
  "workers/spaces/src/do/SpaceDO.ts": 12,
  "workers/spaces/src/extension-storage-usage.ts": 1,
  "workers/spaces/src/index.ts": 35,
  "workers/spaces/src/product-auth-email-outbox.ts": 1,
  "workers/spaces/src/routes/gadget-mcp.ts": 4,
  "workers/spaces/src/routes/mcp.ts": 2,
  "workers/spaces/src/routes/website-connections.ts": 2,
  "workers/spaces/src/space-member-invitation-email-outbox.ts": 1,
  "workers/spaces/src/template-resource-requirements.ts": 2,
  "workers/spaces/src/template-runtime-profile.ts": 2,
  "workers/spaces/src/website-connection-erasure.ts": 1,
  "workers/spaces/src/workspace-compat.ts": 1,
  "workers/workflows/src/workflows/DataErasureWorkflow.ts": 2,
  "workers/workflows/src/workflows/erasure-cleanup.ts": 5,
  "workers/workflows/src/workflows/KbIngestionWorkflow.ts": 5,
  "workers/workflows/src/workflows/SpaceProvisioningWorkflow.ts": 1,
  "workers/ws-gateway/src/index.ts": 2,
};

describe("service-binding fetches carry the trace (D19.8.4, T0-1 lint)", () => {
  it("no file gains untraced service-binding fetch sites beyond its baseline", () => {
    const current = untracedBindingCalls();
    const grew: string[] = [];
    for (const [file, count] of current) {
      if (count > (BASELINE[file] ?? 0)) grew.push(`${file}: ${count} > ${BASELINE[file] ?? 0}`);
    }
    expect(grew).toEqual([]);
  });

  it("the ratchet baseline is not stale (every row still exists and is still needed)", () => {
    const current = untracedBindingCalls();
    for (const [file, allowed] of Object.entries(BASELINE)) {
      expect(current.get(file) ?? 0, `${file} baseline ${allowed} is stale`).toBeLessThanOrEqual(allowed);
    }
  });
});
