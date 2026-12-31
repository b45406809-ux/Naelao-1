import { WorkflowEntrypoint, WorkflowEvent, WorkflowStep } from "cloudflare:workers";
import { readBoundedResponseJson } from "@naelao/http";
import { isWithinScheduledQuietHours } from "@naelao/types";
import type { Env } from "../env.js";
import { traced, traceClass } from "@naelao/tracing";

export interface ScheduledReminderParams { spaceId: string; tenantId: string; from?: string; }
export interface ReminderResult { scanned: number; called: number; updated: number; skipped: number; }

/** No reminder call rings between these local times, in the contact's zone (UTC when none is recorded). */
const CALL_QUIET_HOURS = { start: "21:00", end: "08:00" };

/** Class 1 scheduled workflow: deterministic orchestration, no conversational agent loop. */
export class ScheduledReminderWorkflow extends WorkflowEntrypoint<Env, ScheduledReminderParams> {
  async run(event: WorkflowEvent<ScheduledReminderParams>, step: WorkflowStep): Promise<ReminderResult> {
    const from = event.payload.from ?? new Date().toISOString();
    const to = new Date(Date.parse(from) + 24 * 60 * 60 * 1000).toISOString();
    const events = await step.do("query-tomorrows-confirmed-bookings", async () => {
      const response = await traced(this.env.SPACES_WORKER).fetch(`http://spaces-do/internal/calendar/reminders?space_id=${encodeURIComponent(event.payload.spaceId)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
      if (!response.ok) throw new Error(`Calendar reminder query failed (${response.status})`);
      const rows = (await readBoundedResponseJson<{ events: Array<{ id: string; start_at: string; client_details: { phone?: string; phone_number?: string; reminder_consent?: boolean; timezone?: string } }> }>(response, 4 * 1024 * 1024)).events;
      if (!Array.isArray(rows) || rows.length > 1000) throw new Error("Calendar reminder result exceeds its event limit");
      return rows.map((row) => ({ id: row.id, start_at: row.start_at, phone: String(row.client_details.phone ?? row.client_details.phone_number ?? ""),
        consent: row.client_details.reminder_consent === true, timeZone: row.client_details.timezone ?? "UTC" }));
    });
    let called = 0;
    let updated = 0;
    let skipped = 0;
    for (const appointment of events) {
      const phone = appointment.phone;
      // Only a contact who agreed to reminder calls is rung, and not at night where they are.
      if (!phone || !appointment.consent || !this.env.VOICE_CALLS) { skipped++; continue; }
      const quiet = await step.do(`reminder-window-${appointment.id}`, async () =>
        isWithinScheduledQuietHours({ ...CALL_QUIET_HOURS, timeZone: appointment.timeZone }, Date.now()));
      if (quiet) { skipped++; continue; }
      // One key per appointment per day: if the call was accepted but this step is retried, or the
      // workflow is started twice, the calling service returns the first outcome instead of dialling again.
      const idempotencyKey = `reminder:${appointment.id}:${appointment.start_at.slice(0, 10)}`;
      const outcome = await step.do(`one-minute-reminder-${appointment.id}`, { retries: { limit: 2, delay: 1000, backoff: "exponential" }, timeout: "2 minutes" }, async () => {
        const response = await traced(this.env.VOICE_CALLS!).fetch("https://calls.naelao/internal/outbound", {
          method: "POST", headers: { "content-type": "application/json", "idempotency-key": idempotencyKey },
          body: JSON.stringify({ to: phone, max_duration_seconds: 60, purpose: "appointment_reminder", appointment: { id: appointment.id, start_at: appointment.start_at, phone }, idempotency_key: idempotencyKey }),
        });
        if (!response.ok) throw new Error(`Outbound reminder failed (${response.status})`);
        const result = await readBoundedResponseJson<{ response: "confirmed" | "reschedule_requested" }>(response, 64 * 1024);
        return result.response;
      });
      called++;
      const status = outcome === "reschedule_requested" ? "RESCHEDULE_REQUESTED" : "CONFIRMED";
      await step.do(`record-reminder-${appointment.id}`, async () => {
        const response = await traced(this.env.SPACES_WORKER).fetch("http://spaces-do/internal/calendar/reminders/outcome", {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ event_id: appointment.id, status }),
        });
        if (!response.ok) throw new Error(`Reminder outcome update failed (${response.status})`);
        return { ok: true };
      });
      updated++;
    }
    return { scanned: events.length, called, updated, skipped };
  }
}
traceClass(ScheduledReminderWorkflow);
