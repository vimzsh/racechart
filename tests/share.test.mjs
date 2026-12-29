import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const cli = (...args) => spawnSync(process.execPath, ['dist/cli.js', 'build', ...args], {encoding:'utf8'});
test('skipped-row diagnostics stay in the CLI, not in the shared player', t => {
  const dir = mkdtempSync(join(tmpdir(), 'private-sentinel-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const input = join(dir,'private-data.csv');
  const out = join(dir,'chart.html');
  writeFileSync(input, readFileSync('examples/bikes.csv','utf8') + '2014,Bad,NOT_A_NUMBER\n');
  const result = cli(input,'-o',out);
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stderr,/skipped/);
  const html = readFileSync(out,'utf8');
  assert.ok(!html.includes('Private Data') && !html.includes('fontFiles'));
  assert.ok(!html.includes(dir),'embedded local directory');
  assert.ok(!html.includes('NOT_A_NUMBER') && !html.includes('were skipped') && !html.includes('private-data.csv'));
});
test('CLI shows recovery hints', () => {
  const result = cli('examples/missing-input.csv');
  assert.notEqual(result.status,0);
  assert.match(result.stderr,/Pass a path to a CSV/);
});
