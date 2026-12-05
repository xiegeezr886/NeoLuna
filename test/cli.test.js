import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configuration } from './fixtures/acidify-config.js';
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

test('CLI defaults to local Acidify config; only explicit live mode may log in', t => {
  const { dir, c } = configuration(t);
  writeFileSync(join(dir, 'config.local.json'), JSON.stringify(c));
  const run = args => spawnSync(process.execPath, [cli, ...args], { cwd: dir, encoding: 'utf8', timeout: 5000 });
  const bare = run([]); assert.equal(bare.status, 1); assert.match(bare.stderr, /--live/);
  const check = run(['--check']); assert.equal(check.status, 0, check.stderr);
  assert.equal(JSON.parse(check.stdout).backend, 'acidify'); assert.equal(JSON.parse(check.stdout).network_started, false);
  for (const backend of ['upstream', 'mock']) {
    writeFileSync(join(dir, 'config.local.json'), JSON.stringify({ ...c, backend }));
    const result = run(['--live']); assert.equal(result.status, 1); assert.match(result.stderr, /Only backend: acidify/);
  }
  assert.equal(existsSync(join(dir, 'runtime')), false);
});
