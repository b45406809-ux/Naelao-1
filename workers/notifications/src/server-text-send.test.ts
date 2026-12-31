import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
const part = (from: string, to: string) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));

describe("every send this worker words for a person goes through their language", () => {
  it.each([
    ["email", "async function sendEmailNow(", "const provider = selectEmailProvider"],
    ["browser push", "async function sendBrowserPush(", "const stale"],
    ["APNs push", 'case "push": {', "await recordNotificationDeliveryAttempt(env, msg, notificationId, \"apns\", \"provider_accepted\""],
    ["in-app", 'case "in_app": {', "break;\n        }\n\n        case \"webhook\""],
    ["WhatsApp window notice", "D12.M5.3", "window notice not saved"],
    ["unsubscribe footer", "let unsubscribeUrl", "notificationId);"],
  ])("%s", (_name, from, to) => expect(part(from, to)).toContain("localizeServerText("));
});
