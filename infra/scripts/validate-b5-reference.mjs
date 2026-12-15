// Offline schema preflight only. This does not judge answers or read staging receipts.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const IDS = Array.from({ length: 30 }, (_, i) => `B5-${String(i + 1).padStart(2, '0')}`);
const UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
function time(value) {
  if (typeof value !== 'string' || !UTC.test(value)) return NaN;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value ? parsed : NaN;
}
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const shape = (row, keys) =>
  row !== null && typeof row === 'object' && !Array.isArray(row) &&
  Object.keys(row).length === keys.length && keys.every(key => Object.hasOwn(row, key));

function referenceLink(value) {
  if (!nonempty(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password &&
      url.hostname.includes('.') && !url.hostname.endsWith('.localhost');
  } catch {
    return false;
  }
}

export function validateB5(prompts, reference) {
  const issues = [];
  const cutoff = time(reference?.cutoff);
  if (!shape(reference, ['cutoff', 'labels']) || !Number.isFinite(cutoff)) {
    issues.push('Reference needs only a canonical UTC cutoff and labels.');
  }

  function index(rows, name, validateRow) {
    const seen = new Set();
    if (!Array.isArray(rows)) {
      issues.push(`${name} must be an array.`);
      return;
    }
    for (const [i, row] of rows.entries()) {
      const where = `${name} row ${i + 1}`;
      if (!IDS.includes(row?.id) || seen.has(row.id)) {
        issues.push(`${where}: unknown or duplicate case ID.`);
        continue;
      }
      seen.add(row.id);
      validateRow(row, where);
    }
    for (const id of IDS) if (!seen.has(id)) issues.push(`${name}: missing ${id}.`);
  }

  index(prompts, 'Prompts', (row, where) => {
    if (!shape(row, ['id', 'prompt']) || !nonempty(row.prompt) ||
        !Number.isFinite(cutoff) || !row.prompt.includes(reference.cutoff)) {
      issues.push(`${where}: expected only id and prompt, with the frozen UTC cutoff in the prompt.`);
    }
  });

  index(reference?.labels, 'Labels', (row, where) => {
    if (!shape(row, ['id', 'answer', 'units', 'reference_period', 'source_url', 'retrieved_at']) ||
        ![row.answer, row.units, row.reference_period].every(nonempty) ||
        !referenceLink(row.source_url) || !Number.isFinite(time(row.retrieved_at)) ||
        !Number.isFinite(cutoff) || time(row.retrieved_at) < cutoff) {
      issues.push(`${where}: incomplete label, invalid source link, or retrieval before cutoff.`);
    }
  });
  return issues;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length !== 2) {
    console.error('Usage: node infra/scripts/validate-b5-reference.mjs <prompts.json> <reference.json>');
    process.exitCode = 2;
  } else {
    try {
      const issues = validateB5(...args.map(file => JSON.parse(readFileSync(file, 'utf8'))));
      if (issues.length) {
        for (const issue of issues) console.error(issue);
        process.exitCode = 1;
      } else {
        console.log('B5 preflight: 30 prompt IDs and 30 reference IDs match. Shape only; evidence not verified.');
      }
    } catch {
      console.error('Could not read the two supplied JSON files.');
      process.exitCode = 2;
    }
  }
}
