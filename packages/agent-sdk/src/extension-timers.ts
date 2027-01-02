/** Rules for a workflow that runs on a timer, shared by the install route, the runner and the SDK. */

/** What a timed run may call. Nobody is there to say yes, so nothing here sends, pays or changes outside data by itself
 * (`extension.app.request` only leaves a request that waits): it works
 * on the extension's own tables, reads the web and the apps picked at install, and tells the owner. */
export const TIMED_WORKFLOW_TOOLS: readonly string[] = Object.freeze(["extension.gadget.list", "extension.gadget.get",
  "extension.gadget.insert", "extension.gadget.update", "extension.gadget.delete", "notify.owner", "search",
  "document.summarize", "document.extract", "document.compress",
  "extension.app.call", "extension.app.request"]);

/** The shortest gap between two timed runs. */
export const TIMED_WORKFLOW_MIN_MINUTES = 15;

const FIELD = /^(\*|\d{1,2}(-\d{1,2})?)(\/\d{1,2})?(,(\*|\d{1,2}(-\d{1,2})?)(\/\d{1,2})?)*$/;

/** Five UTC cron fields whose minute is one number, or `*` followed by a step of at least 15. */
export function isTimedWorkflowSchedule(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 64) return false;
  const fields = value.split(" ");
  if (fields.length !== 5 || !fields.slice(1).every(field => FIELD.test(field))) return false;
  const minute = fields[0]!, step = /^\*\/(\d{2})$/.exec(minute);
  return step ? Number(step[1]) >= TIMED_WORKFLOW_MIN_MINUTES && Number(step[1]) <= 59 : /^([0-5]?\d)$/.test(minute);
}
