// Shared OpenRouter caller for the benchmark scripts: cheapest non-4-bit routing and a hard spend cap per run.
export const ROUTING = { sort: "price", require_parameters: true, quantizations: ["fp8", "fp16", "bf16", "unknown"],
  preferred_min_throughput: { p90: 50 }, preferred_max_latency: { p90: 3 } };
export const spend = { usd: 0, calls: 0, failed: 0 };

export async function call(path, body, maxUsd) {
  if (spend.usd >= maxUsd) throw new Error(`spend cap $${maxUsd} reached`);
  let last = "";
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = await fetch(`https://openrouter.ai/api/v1${path}`, {
        method: "POST", signal: AbortSignal.timeout(120_000),
        headers: { "content-type": "application/json", authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      spend.usd += json.usage?.cost ?? 0;
      if (res.ok && !json.error) { spend.calls++; return json; }
      last = `${res.status} ${JSON.stringify(json.error ?? json).slice(0, 200)}`;
      if (res.status === 401 || res.status === 402 || res.status === 403) break;
    } catch (error) { last = String(error).slice(0, 200); }
    await new Promise((done) => setTimeout(done, 2000 * (attempt + 1)));
  }
  spend.failed++;
  console.error(`call failed: ${last}`);
  return undefined;
}

export async function pool(items, size, work) {
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < items.length) { const i = next++; await work(items[i], i); }
  }));
}
