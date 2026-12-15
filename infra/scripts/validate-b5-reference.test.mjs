import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { validateB5 } from './validate-b5-reference.mjs';

function fixtures() {
  const cutoff = '2026-12-15T20:00:00.000Z';
  const prompts = Array.from({ length: 30 }, (_, i) => ({
    id: `B5-${String(i + 1).padStart(2, '0')}`, prompt: `Example case ${i + 1} at ${cutoff}`
  }));
  const reference = { cutoff, labels: prompts.map(({ id }) => ({
    id, answer: 'synthetic', units: 'none', reference_period: 'synthetic',
    source_url: 'https://example.com/report', retrieved_at: cutoff
  })) };
  return [prompts, reference];
}
test('accepts 30 separately stored, matched cases', () => assert.deepEqual(validateB5(...fixtures()), []));
test('rejects duplicate case and reports missing case', () => {
  const [p, r] = fixtures(); r.labels[29].id = r.labels[28].id;
  assert.match(validateB5(p, r).join(' '), /duplicate.*missing B5-30/);
});
test('rejects label metadata in prompt input', () => {
  const [p, r] = fixtures(); p[0].answer = 'synthetic';
  assert.match(validateB5(p, r).join(' '), /only id and prompt/);
});
test('rejects bad cutoff, missing prompt cutoff, and early retrieval', () => {
  const [p, r] = fixtures(); p[0].prompt = 'missing cutoff';
  r.labels[1].retrieved_at = '2026-12-15T19:59:59.000Z';
  assert.equal(validateB5(p, r).length, 2);
  assert.match(validateB5(p, { ...r, cutoff: '2026-02-30T20:00:00.000Z' })[0], /canonical UTC/);
});
test('rejects credential-bearing URLs and incomplete labels', () => {
  const [p, r] = fixtures(); r.labels[0].source_url = 'https://unused:unused@example.com/';
  r.labels[1].units = '';
  assert.equal(validateB5(p, r).length, 2);
});
test('CLI uses caller-supplied files and fails without leaking values', () => {
  const dir = mkdtempSync(join(tmpdir(), 'b5-fixture-'));
  try {
    const [p, r] = fixtures(); const a = join(dir,'prompts.json'); const b = join(dir,'reference.json');
    writeFileSync(a, JSON.stringify(p)); writeFileSync(b, JSON.stringify(r));
    const script = new URL('./validate-b5-reference.mjs', import.meta.url).pathname;
    assert.match(execFileSync(process.execPath, [script,a,b], {encoding:'utf8'}), /Shape only/);
    p[0].answer = 'not-for-stdout'; writeFileSync(a, JSON.stringify(p));
    const denied = spawnSync(process.execPath,[script,a,b],{encoding:'utf8'});
    assert.equal(denied.status, 1); assert.doesNotMatch(denied.stderr, /not-for-stdout/);
    assert.equal(spawnSync(process.execPath,[script,a],{encoding:'utf8'}).status, 2);
  } finally { rmSync(dir, {recursive:true, force:true}); }
});
