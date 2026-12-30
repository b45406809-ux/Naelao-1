// D12.8.10/11 on staging: a synthetic Space with the example customer handler on its website chat. Prints the widget id to put
// on the test page (Worker naelao-widget-test).
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
const R = "https://naelao-router-staging.crzzphillip.workers.dev", P = "5e6dd7ed-966d-40a6-8021-1cb90bd9c21e", O = "https://naelao-widget-test.crzzphillip.workers.dev";
let s;
async function call(method, path, body) {
  const r = await fetch(R + path, { method, headers: { "content-type": "application/json", "user-agent": "qa-check/1.0", ...(s ? { authorization: `Bearer ${s.session_token}`, "x-naelao-end-user-id": s.end_user_id } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(60000) });
  const t = await r.text(); if (!r.ok) throw new Error(`${method} ${path} ${r.status} ${t.slice(0, 200)}`); return JSON.parse(t || "{}");
}
s = await call("POST", `/v1/spaces/${P}/end-users/signup`, { email: `qa-widget-${randomBytes(5).toString("hex")}@example.com`, password: randomBytes(18).toString("base64url") });
await call("POST", `/v1/spaces/${P}/spaces`, { name: "Website chat test" });
const space = (await call("GET", `/v1/spaces/${P}/my-spaces`)).data[0].id;
const project = (await call("GET", `/v1/spaces/${space}/projects`)).data?.[0]?.id ?? await call("POST", `/v1/spaces/${space}/projects`, { name: "Website chat" }).then((p) => p.id ?? p.data?.id ?? p.project?.id);
const E = new URL("../packages/agent-sdk/examples/customer-service-website/", import.meta.url).pathname;
const made = await call("POST", `/v1/spaces/${space}/assistant/channels`, { action: "connect", channel: "website", project_id: project, allowed_origins: [O] });
const manifest = JSON.parse(readFileSync(E + "manifest.json", "utf8"));
const installed = await call("POST", `/v1/spaces/${space}/projects/${project}/channel-extensions`, { manifest, handlerSources: { "./handler.ts": readFileSync(E + "handler.ts", "utf8") }, scope: "PROJECT_BOUND" });
const listed = await call("GET", `/v1/spaces/${space}/assistant/channel-extensions?project_id=${project}`);
console.log("listed " + JSON.stringify(listed).slice(0, 300));
const instance = (listed.extensions ?? listed.data ?? listed.installations ?? []).find((e) => (e.id ?? e.extension_id ?? e.manifest?.id) === "ext_customer_service_website" || e.name)?.instance_id;
console.log("bound " + JSON.stringify(await call("POST", `/v1/spaces/${space}/assistant/channels`, { action: "bind_extension", channel: "website", project_id: project, extension_instance_id: instance })));
console.log("widget " + made.widget_id);
console.log("space " + space);
