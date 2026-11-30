import { readFile } from 'node:fs/promises';

const root = new URL('../../docs/quality/', import.meta.url);
const readJson = async (name) => JSON.parse(await readFile(new URL(name, root), 'utf8'));
const fail = (message) => { console.error(message); process.exitCode = 1; };
const defects = (await readFile(new URL('defects.jsonl', root), 'utf8')).trim().split('\n').map((line, index) => {
  try { return JSON.parse(line); } catch { fail(`defects.jsonl:${index + 1} is invalid JSON`); return null; }
}).filter(Boolean);
const unique = (items, key, label) => {
  const seen = new Set();
  for (const item of items) { if (!item?.[key] || seen.has(item[key])) fail(`${label}: missing or duplicate ${key} ${item?.[key] ?? ''}`); seen.add(item?.[key]); }
};
unique(defects, 'id', 'defects.jsonl');
if (defects.length !== 25) fail(`expected 25 defects, found ${defects.length}`);
for (const [file, key, count] of [['journeys.json', 'journeys', 11], ['capabilities.json', 'capabilities', 22]]) {
  const data = await readJson(file); const items = data[key];
  if (!Array.isArray(items) || items.length !== count) fail(`${file}: expected ${count} ${key}`);
  else unique(items, 'id', file);
}
const resultSchema = await readJson('results.schema.json');
if (resultSchema.$schema !== 'https://json-schema.org/draft/2020-12/schema') fail('results.schema.json has unsupported schema version');
if (process.exitCode) process.exit(process.exitCode);
console.log(`Quality registers valid: ${defects.length} defects, 11 journeys, 22 capabilities.`);
