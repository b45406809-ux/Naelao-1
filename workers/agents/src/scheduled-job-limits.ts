import { parseScheduledJobRulesV1, scheduledContactHash, type ScheduledJobGateDecision, type ScheduledJobRulesV1 } from "@naelao/security";

/** D09.M5: what the schedule's active revision adds on top of the job row's grants. The row's
 * approved actions and credit ceiling stay the authority; the revision can only narrow them. */
export type ScheduledJobRevisionLimits =
  | { kind: "none" }
  | { kind: "unreadable" }
  | { kind: "rules"; rules: ScheduledJobRulesV1 };

export async function scheduledJobRevisionLimits(db: D1Database, jobId: string, tenantId: string): Promise<ScheduledJobRevisionLimits> {
  const row = await db.prepare(`SELECT j.active_revision_id AS revision_id, r.rules_json FROM scheduled_jobs j
      LEFT JOIN scheduled_job_revisions r ON r.id = j.active_revision_id AND r.job_id = j.id
      WHERE j.id = ? AND j.tenant_id = ?`).bind(jobId, tenantId).first<{ revision_id: string | null; rules_json: string | null }>();
  if (!row?.revision_id) return { kind: "none" };
  try {
    const parsed = parseScheduledJobRulesV1(JSON.parse(row.rules_json ?? ""));
    return parsed.ok ? { kind: "rules", rules: parsed.rules } : { kind: "unreadable" };
  } catch {
    return { kind: "unreadable" };
  }
}

/** Tool actions that send a message to someone, and the channel each uses. */
const OUTBOUND: Record<string, string> = {
  "mail.send": "email", "agentmail.send": "email", "agentmail.reply": "email", "agentmail.reply_all": "email", "phone.send": "phone",
};

/** Ruling: message limits apply once a revision names a channel or a cap; until the owner can set
 * them (D09.8.13), a revision without them leaves sending to the approved-action list. */
function limitsMessages(outbound: ScheduledJobRulesV1["outbound"]): boolean {
  return outbound.channels.length > 0 || outbound.recipient_allowlist.length > 0
    || outbound.max_messages_per_run > 0 || outbound.max_messages_per_day > 0;
}

/** The addresses one send goes to, or null when the action does not say (a draft id, a reply). */
async function addressesOf(db: D1Database, tenantId: string, action: string, params: Record<string, unknown>): Promise<string[] | null> {
  if (action === "agentmail.send") {
    const all = [params.to, params.cc, params.bcc].flatMap((value) => value === undefined || value === null ? [] : Array.isArray(value) ? value : [value]);
    return all.length > 0 && all.every((value): value is string => typeof value === "string") ? all : null;
  }
  if (action === "phone.send" && typeof params.id === "string") {
    const row = await db.prepare(`SELECT a.recipient FROM assistant_phone_actions a
        JOIN assistant_phone_bindings b ON b.id = a.binding_id
        JOIN assistant_communication_identities i ON i.id = b.identity_id
        WHERE a.id = ? AND i.tenant_id = ?`).bind(params.id, tenantId).first<{ recipient: string }>();
    return row ? [row.recipient] : null;
  }
  return null;
}

/** The extra check for one tool action of one run. `sentThisRun` is the run's own counter. */
export function scheduledJobLimitChecker(input: { db: D1Database; jobId: string; spaceId: string; tenantId: string; now?: () => number }) {
  let sentThisRun = 0;
  /** `record: false` judges without counting a message: nobody has said yes to it yet. */
  return async (action: string, params: Record<string, unknown> = {}, record = true): Promise<ScheduledJobGateDecision> => {
    const limits = await scheduledJobRevisionLimits(input.db, input.jobId, input.tenantId);
    if (limits.kind === "unreadable") return { allow: false, reason: "rules_unreadable" };
    if (limits.kind === "none") return { allow: true };
    const { rules } = limits;
    if (rules.denied_actions.includes(action)) return { allow: false, reason: "action_denied" };
    const channel = OUTBOUND[action];
    if (!channel || !limitsMessages(rules.outbound)) return { allow: true };
    if (!rules.outbound.channels.includes(channel)) return { allow: false, reason: "outbound_channel_denied" };
    // Every address must be on the list; a send that does not name its addresses is refused.
    if (rules.outbound.recipient_allowlist.length > 0) {
      const addresses = await addressesOf(input.db, input.tenantId, action, params);
      if (!addresses) return { allow: false, reason: "recipient_not_allowed" };
      for (const address of addresses) {
        const hash = await scheduledContactHash(address);
        if (!hash || !rules.outbound.recipient_allowlist.includes(hash)) return { allow: false, reason: "recipient_not_allowed" };
      }
    }
    if (sentThisRun >= rules.outbound.max_messages_per_run) return { allow: false, reason: "outbound_run_cap" };
    if (rules.outbound.max_messages_per_day < 1) return { allow: false, reason: "outbound_day_cap" };
    if (!record) return { allow: true };
    // One statement, so parallel workers of a run cannot both take the last message of the day.
    const day = Math.floor((input.now?.() ?? Date.now()) / 86_400_000);
    sentThisRun += 1;
    const reserved = await input.db.prepare(`INSERT INTO scheduled_job_outbound_counts (job_id, space_id, tenant_id, day, sent) VALUES (?, ?, ?, ?, 1)
        ON CONFLICT (job_id, day) DO UPDATE SET sent = sent + 1 WHERE sent < ? RETURNING sent`)
      .bind(input.jobId, input.spaceId, input.tenantId, day, rules.outbound.max_messages_per_day).first<{ sent: number }>();
    if (!reserved) { sentThisRun -= 1; return { allow: false, reason: "outbound_day_cap" }; }
    return { allow: true };
  };
}
