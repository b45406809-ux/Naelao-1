import { readFile } from 'node:fs/promises';

const quality = new URL('../../docs/quality/', import.meta.url);
const readJson = async (name) => JSON.parse(await readFile(new URL(name, quality), 'utf8'));
const issues = [];
const check = (condition, message) => { if (!condition) issues.push(message); };
const unique = (items, key, label) => {
  const values = items.map((item) => item?.[key]);
  check(values.every((value) => typeof value === 'string' && value.length > 0), `${label}: missing ${key}`);
  check(new Set(values).size === values.length, `${label}: duplicate ${key}`);
};
const defects = (await readFile(new URL('defects.jsonl', quality), 'utf8')).trim().split('\n').map((line, index) => {
  try { return JSON.parse(line); } catch { issues.push(`defects.jsonl:${index + 1}: invalid JSON`); return null; }
}).filter(Boolean);
const defectSchema = await readJson('defects.schema.json');
check(defectSchema.$schema === 'https://json-schema.org/draft/2020-12/schema', 'defects schema must use JSON Schema 2020-12');
check(defects.length >= 25, `expected at least 25 defects, found ${defects.length}`);
unique(defects, 'id', 'defects.jsonl');
const classes = new Set(['bug','missing_feature','config','entitlement','deploy_drift','provider','ux','unknown']);
const severities = new Set(['S0','S1','S2','S3','S4']);
for (const defect of defects) {
  check(classes.has(defect.class), `${defect.id}: invalid class`);
  check(severities.has(defect.severity), `${defect.id}: invalid severity`);
  check(['open','fixed'].includes(defect.status), `${defect.id}: invalid status`);
  check(Array.isArray(defect.evidence) && defect.evidence.length > 0, `${defect.id}: evidence required`);
}
const journeys = await readJson('journeys.json');
const journeySchema = await readJson('journeys.schema.json');
check(journeySchema.$schema === 'https://json-schema.org/draft/2020-12/schema', 'journey schema must use JSON Schema 2020-12');
check(journeys.journeys.length === 15, `expected 15 journey groups, found ${journeys.journeys.length}`);
unique(journeys.journeys, 'id', 'journeys');
const cases = journeys.journeys.flatMap((journey) => journey.cases);
check(cases.length >= 50, `expected at least 50 journey cases, found ${cases.length}`);
unique(cases, 'id', 'journey cases');
check(journeys.roles.length === 7 && journeys.plans.length === 4 && journeys.viewports.length === 4, 'journey role, plan, or viewport matrix incomplete');
const capabilities = await readJson('capabilities.json');
const capabilitySchema = await readJson('capabilities.schema.json');
check(capabilitySchema.$schema === 'https://json-schema.org/draft/2020-12/schema', 'capability schema must use JSON Schema 2020-12');
check(capabilities.capabilities.length >= 22, `expected at least 22 capabilities, found ${capabilities.capabilities.length}`);
unique(capabilities.capabilities, 'id', 'capabilities');
const resultSchema = await readJson('results.schema.json');
check(resultSchema.$schema === 'https://json-schema.org/draft/2020-12/schema', 'results schema must use JSON Schema 2020-12');
if (issues.length) { console.error(issues.join('\n')); process.exitCode = 1; }
else console.log(`Quality registers valid: ${defects.length} defects, ${journeys.journeys.length} journey groups / ${cases.length} cases, ${capabilities.capabilities.length} capabilities.`);
