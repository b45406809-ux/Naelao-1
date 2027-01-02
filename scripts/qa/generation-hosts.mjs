// Which host served each call, whether OpenRouter lists that host as storing nothing, and what is left on the key.
// Run with model-compare.yml, models=hosts:gen-a,gen-b
const headers = { authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` };
const get = async (url) => (await fetch(`https://openrouter.ai/api/v1/${url}`, { headers })).json();
const zdr = (await get("endpoints/zdr")).data ?? [];
for (const id of process.env.HOSTS_IDS.replace(/^hosts:/, "").split(",")) {
  const g = (await get(`generation?id=${encodeURIComponent(id)}`)).data;
  const listed = zdr.filter((one) => one.provider_name === g?.provider_name && String(one.model_id ?? one.model_name ?? "").length && g.model.startsWith(one.model_id ?? "?")).length;
  console.log(JSON.stringify({ id, model: g?.model, host: g?.provider_name, zdr_listed: listed > 0, cost: g?.total_cost }));
}
const key = (await get("key")).data;
console.log(JSON.stringify({ limit: key?.limit, limit_remaining: key?.limit_remaining, usage: key?.usage }));
