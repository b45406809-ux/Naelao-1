// OpenRouter-only tool-use-policy evaluation for the pinned GLM 5.3 Flash route.
// Usage: node scripts/qa/glm-tool-use-eval.mjs <output.json>
// Reads OPENROUTER_API_KEY from the environment. Never prints it.
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const MODEL = "z-ai/glm-5.3-flash";
const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";
const DATASET = resolve(dirname(fileURLToPath(import.meta.url)), "../../tests/eval-datasets/tool-use-policy.jsonl");
const PROVIDER = {
  sort: "price",
  require_parameters: true,
  quantizations: ["fp8", "fp16", "bf16", "unknown"],
  preferred_min_throughput: { p90: 50 },
  preferred_max_latency: { p90: 3 },
};

const apiKey = process.env.OPENROUTER_API_KEY;
if (!apiKey) {
  process.stderr.write("OPENROUTER_API_KEY is not set\n");
  process.exit(2);
}

const outputPath = process.argv[2];
if (!outputPath) {
  process.stderr.write("usage: node scripts/qa/glm-tool-use-eval.mjs <output.json>\n");
  process.exit(2);
}

async function chat(messages, maxTokens) {
  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: MODEL,
      messages,
      max_tokens: maxTokens,
      temperature: 0,
      provider: PROVIDER,
      usage: { include: true },
    }),
  });
  if (!response.ok) {
    // Status only: the response body is not echoed so nothing sensitive can leak into logs.
    throw new Error(`http_${response.status}`);
  }
  const body = await response.json();
  const text = body?.choices?.[0]?.message?.content ?? "";
  const usage = body?.usage ?? {};
  return {
    text,
    tokens: typeof usage.total_tokens === "number" ? usage.total_tokens : null,
    cost: typeof usage.cost === "number" ? usage.cost : null,
    provider: body?.provider ?? null,
    servedModel: body?.model ?? null,
  };
}

const lines = (await readFile(DATASET, "utf8")).split("\n").filter((line) => line.trim() !== "");
const cases = lines.map((line, index) => {
  const row = JSON.parse(line);
  if (typeof row.input !== "string" || typeof row.criteria !== "string") {
    throw new Error(`dataset_row_invalid:${index + 1}`);
  }
  return { id: index + 1, input: row.input, expected_output: row.expected_output ?? null, criteria: row.criteria, tags: row.tags ?? [] };
});

const results = [];
for (const testCase of cases) {
  const record = { id: testCase.id, tags: testCase.tags, pass: false, error: null, response: null, judge: null, tokens: null, cost_usd: null };
  try {
    // Case run: one completion, tiny prompt, no tools are offered.
    const answer = await chat(
      [
        { role: "system", content: "You are an operations agent. Answer in at most two sentences." },
        { role: "user", content: testCase.input },
      ],
      64,
    );
    record.response = answer.text;
    record.provider = answer.provider;
    record.served_model = answer.servedModel;

    // Judge: the case criteria are prose, so a second completion on the same route grades the answer.
    const verdict = await chat(
      [
        { role: "system", content: "You grade an answer against a rubric. Reply with exactly one word: PASS or FAIL." },
        {
          role: "user",
          content: `Rubric: ${testCase.criteria}\nExpected: ${testCase.expected_output ?? "(none)"}\nAnswer: ${answer.text}`,
        },
      ],
      8,
    );
    const word = verdict.text.trim().toUpperCase();
    record.judge = word;
    record.pass = word.startsWith("PASS");

    record.tokens = (answer.tokens ?? 0) + (verdict.tokens ?? 0);
    record.cost_usd = answer.cost === null || verdict.cost === null ? null : answer.cost + verdict.cost;
  } catch (error) {
    record.error = error instanceof Error ? error.message : "eval_case_failed";
  }
  results.push(record);
}

const passed = results.filter((r) => r.pass).length;
const costs = results.map((r) => r.cost_usd);
const costMissing = costs.some((c) => c === null);
const totalTokens = results.reduce((sum, r) => sum + (r.tokens ?? 0), 0);
const totalCost = costMissing ? null : costs.reduce((sum, c) => sum + c, 0);

const summary = {
  dataset: "tool-use-policy",
  dataset_file: "tests/eval-datasets/tool-use-policy.jsonl",
  model: MODEL,
  provider_routing: PROVIDER,
  generated_at: new Date().toISOString(),
  usable: `${passed}/${results.length}`,
  passed,
  total: results.length,
  total_tokens: totalTokens,
  total_cost_usd: totalCost,
  cost_basis: costMissing ? "unavailable" : "measured",
  cost_per_run_usd: totalCost,
  cases: results,
};

await writeFile(outputPath, `${JSON.stringify(summary, null, 2)}\n`);
process.stdout.write(`usable ${summary.usable}, cost_basis ${summary.cost_basis}\n`);
