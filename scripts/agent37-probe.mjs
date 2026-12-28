// Reports whether the staging workflow has an Agent37 key and whether the account answers. Prints no secret.
const names = ["AGENT37_API_KEY", "AGENT37_INSTANCE_KEY", "AGENT37_KEY", "AGENT37_APIKEY", "A37_API_KEY", "AGENT_37_API_KEY"];
const set = names.filter((name) => (process.env[name] ?? "").length > 0);
console.log(`set: ${set.join(", ") || "none of " + names.join(", ")}`);
const key = set.map((name) => process.env[name])[0];
if (!key) process.exit(1);
for (const path of ["/v1/instances?limit=20", "/v1/templates"]) {
  const response = await fetch(`https://api.agent37.com${path}`, { headers: { authorization: `Bearer ${key}` }, redirect: "manual" });
  const text = await response.text();
  let body; try { body = JSON.parse(text); } catch { body = undefined; }
  const rows = Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : [];
  // Ids, states, types and versions only: names and metadata can carry account details.
  console.log(`${path} -> ${response.status}; ${rows.length} rows`, JSON.stringify(rows.slice(0, 20).map((row) => ({
    id: row.id ?? row.instance_id, status: row.status ?? row.state, type: row.type, version: row.version ?? row.latest_version }))));
}
