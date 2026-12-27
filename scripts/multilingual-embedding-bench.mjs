// D05.8.19 / Ruling R-B9: does a multilingual embedding beat the English default for finding a passage?
// XQuAD (google/xquad, CC BY-SA 4.0): the same 240 paragraphs and questions, translated by people into each language.
// Usage: OPENROUTER_API_KEY=... node scripts/multilingual-embedding-bench.mjs [questions per language]
const QUESTIONS = Number(process.argv[2] ?? 100);
const LANGUAGES = ["en", "ar", "de", "es", "hi", "ru", "th", "tr", "vi", "zh"];
const MODELS = ["baai/bge-large-en-v1.5", "baai/bge-m3", "intfloat/multilingual-e5-large"];
// Under the 512-token limit of the smallest model in every language, as product chunks are.
const PASSAGE_CHARS = 400;

async function retry(work) {
  for (let attempt = 0; ; attempt++) {
    try { return await work(); } catch (error) {
      if (attempt === 5) throw error;
      await new Promise((done) => setTimeout(done, 3000 * (attempt + 1)));
    }
  }
}
const load = async (language) => {
  const rows = [];
  for (let offset = 0; offset < 1190; offset += 100) {
    const page = await retry(async () => {
      const res = await fetch(`https://datasets-server.huggingface.co/rows?dataset=google%2Fxquad&config=xquad.${language}&split=validation&offset=${offset}&length=100`);
      if (!res.ok) throw new Error(`dataset ${res.status}`);
      return res.json();
    });
    rows.push(...page.rows.map(({ row }) => row));
  }
  return rows;
};
let tokens = 0;
const embed = async (model, input) => {
  const out = [];
  for (let i = 0; i < input.length; i += 32) {
    out.push(...await retry(async () => {
      const res = await fetch("https://openrouter.ai/api/v1/embeddings", { method: "POST", signal: AbortSignal.timeout(60_000),
        headers: { "content-type": "application/json", authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` },
        body: JSON.stringify({ model, input: input.slice(i, i + 32) }) });
      const body = await res.json();
      if (!res.ok || !body.data) throw new Error(`embedding ${res.status} ${JSON.stringify(body.error ?? "").slice(0, 200)}`);
      tokens += body.usage?.prompt_tokens ?? 0;
      return body.data.sort((a, b) => a.index - b.index).map(({ embedding }) => {
        const length = Math.hypot(...embedding);
        return embedding.map((value) => value / length);
      });
    }));
  }
  return out;
};
const table = {};
for (const language of LANGUAGES) {
  const rows = await load(language);
  // Only questions whose answer is in the part of the paragraph that is kept.
  const contexts = [...new Set(rows.map((row) => row.context))];
  const picked = Array.from({ length: QUESTIONS }, (_, i) => rows[Math.floor((i * rows.length) / QUESTIONS)])
    .filter((row) => row.answers.answer_start[0] + row.answers.text[0].length <= PASSAGE_CHARS);
  const passages = contexts.map((context) => context.slice(0, PASSAGE_CHARS));
  for (const model of MODELS) {
    const e5 = model.includes("e5");
    const docs = await embed(model, passages.map((text) => (e5 ? `passage: ${text}` : text)));
    const asked = await embed(model, picked.map((row) => (e5 ? `query: ${row.question}` : row.question)));
    let ndcg = 0, first = 0;
    for (const [i, query] of asked.entries()) {
      const right = contexts.indexOf(picked[i].context);
      const score = (d) => d.reduce((sum, value, k) => sum + value * query[k], 0);
      const target = score(docs[right]);
      const rank = 1 + docs.filter((d, k) => k !== right && score(d) > target).length;
      if (rank <= 10) ndcg += 1 / Math.log2(rank + 1);
      if (rank === 1) first++;
    }
    (table[language] ??= { questions: picked.length, passages: passages.length })[model] = `${(ndcg / asked.length).toFixed(3)} (${(first / asked.length).toFixed(2)})`;
  }
  console.log(language, JSON.stringify(table[language]));
}
for (const model of MODELS) {
  const values = LANGUAGES.map((language) => parseFloat(table[language][model]));
  const others = values.slice(1);
  console.log(`${model}: English ${values[0]}, mean of ${others.length} other languages ${(others.reduce((a, b) => a + b, 0) / others.length).toFixed(3)}`);
}
console.log(`nDCG@10 (share ranked first); ${tokens} tokens, about $${((tokens * 0.01) / 1e6).toFixed(4)}`);
