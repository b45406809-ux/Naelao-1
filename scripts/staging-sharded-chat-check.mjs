// D12.8.10 on staging: a synthetic Space with a Slack channel whose signing secret this script made, so it can sign the
// inbound webhook itself. Four customers each send one tiny message; each must reach their part of the split bot and
// show up answered in the joined inbox. No model call, and nothing leaves Naelao (no Slack bot token is stored, so the
// reply cannot be delivered). Run: NODE_USE_ENV_PROXY=1 node scripts/staging-sharded-chat-check.mjs
import { createHmac, randomBytes } from "node:crypto";

const R = "https://naelao-router-staging.crzzphillip.workers.dev", P = "5e6dd7ed-966d-40a6-8021-1cb90bd9c21e";
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let session;
async function call(method, path, body) {
  const response = await fetch(R + path, { method, headers: { "content-type": "application/json", "user-agent": "qa-check/1.0",
    ...(session ? { authorization: `Bearer ${session.session_token}`, "x-naelao-end-user-id": session.end_user_id } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(60_000) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path.replace(/[0-9a-f-]{36}/g, ":id")} -> ${response.status} ${text.slice(0, 200)}`);
  return JSON.parse(text || "{}");
}
/** The same FNV-1a as communications/customer-shards.ts. */
const shard = (sender) => [...sender].reduce((hash, c) => Math.imul(hash ^ c.charCodeAt(0), 0x01000193) >>> 0, 0x811c9dc5) % 16;

session = await call("POST", `/v1/spaces/${P}/end-users/signup`, { email: `qa-shard-${randomBytes(5).toString("hex")}@example.com`, password: randomBytes(18).toString("base64url") });
await call("POST", `/v1/spaces/${P}/spaces`, { name: "Sharded chat check" });
let space;
for (let i = 0; i < 40 && !space; i += 1) {
  await wait(3000);
  const made = (await call("GET", `/v1/spaces/${P}/my-spaces`)).data?.[0];
  if (made && (made.status === undefined ? i > 14 : made.status === "active")) space = made.id;
}
if (!space) throw new Error("no active space after two minutes");
const project = (await call("GET", `/v1/spaces/${space}/projects`)).data?.[0]?.id
  ?? await call("POST", `/v1/spaces/${space}/projects`, { name: "Sharded chat" }).then((p) => p.id ?? p.data?.id ?? p.project?.id);

const secret = randomBytes(24).toString("hex");
await call("POST", `/v1/spaces/${space}/assistant/channels`, { action: "connect", channel: "slack", secret, project_id: project });
const id = "ext_shard";
const manifest = { id, releaseVersion: "1.0.0", type: "extension", declaredPermissions: [], capabilityRequirements: ["channel.invoke"], gadgets: [], daemons: [], commands: [],
  bundle: { schemaVersion: "1.0", kind: "extension_bundle", id, version: "1.0.0",
    primitives: [{ schemaVersion: "1.0", kind: "channel", id: "echo", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {}, provider: "slack",
      connectionId: "workspace", handlerScript: "./handler.ts", context: "channel_only", inboundEvents: ["message.received"], outboundEvents: ["message.reply"], knowledgeCollections: [] }],
    connections: [{ id: "workspace", provider: "slack", purpose: "Receive test messages", required: true }] } };
const handler = `export async function run(_args: Record<string, never>, ctx: { channel: { reply(message: { text: string }): Promise<unknown> } }) {
  await ctx.channel.reply({ text: "ok" });
  return {};
}
`;
await call("POST", `/v1/spaces/${space}/projects/${project}/channel-extensions`, { manifest, handlerSources: { "./handler.ts": handler }, scope: "PROJECT_BOUND" });
const listed = await call("GET", `/v1/spaces/${space}/assistant/channel-extensions?project_id=${project}`);
const installed = listed.extensions ?? listed.data ?? listed.installations ?? [];
const instance = (installed.find((e) => (e.extension_id ?? e.manifest?.id ?? e.id) === id) ?? installed[0])?.instance_id;
if (!instance) throw new Error(`no installed extension in ${JSON.stringify(listed).slice(0, 300)}`);
await call("POST", `/v1/spaces/${space}/assistant/channels`, { action: "bind_extension", channel: "slack", project_id: project, extension_instance_id: instance });

const senders = ["U0SHARD01", "U0SHARD02", "U0SHARD03", "U0SHARD04"];
for (const [index, user] of senders.entries()) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const body = JSON.stringify({ type: "event_callback", event: { type: "message", user, channel: `D0SHARD0${index}`, text: `ping ${index + 1}`, ts: `${timestamp}.00000${index}` } });
  const started = Date.now();
  const response = await fetch(`${R}/v1/channels/slack/inbound/${space}`, { method: "POST", body, signal: AbortSignal.timeout(60_000),
    headers: { "content-type": "application/json", "x-slack-request-timestamp": timestamp,
      "x-slack-signature": "v0=" + createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex") } });
  console.log(`sent ping ${index + 1} to part ${shard(user)}: ${response.status} ${(await response.text()).slice(0, 120)} ${Date.now() - started} ms`);
}

let events = [];
for (let i = 0; i < 45 && !(events.length === senders.length && events.every((e) => e.reply_text || e.error_code)); i += 1) {
  await wait(2000);
  events = (await call("GET", `/v1/spaces/${space}/projects/${project}/channel-extensions/${instance}/inbox`)).events ?? [];
}
for (const e of [...events].reverse()) console.log(`inbox: ${e.text} -> status ${e.status}, reply ${JSON.stringify(e.reply_text)}, error ${e.error_code ?? "none"}`);
// The reply itself cannot be delivered without a bot token, so "handled" is a reply written by the handler.
const handled = events.filter((e) => e.reply_text === "ok").length;
console.log(`space ${space}: ${events.length}/${senders.length} in the joined inbox, ${handled}/${senders.length} handled`);
process.exit(handled === senders.length ? 0 : 1);
