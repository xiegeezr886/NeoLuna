import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { observation } from '../src/console-data.js';

// The observer log only exists while the live-test runner is up. A real
// deployment runs src/cli.js, so liveness has to come from the worker's own
// ten-second traffic snapshot instead.
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'neoluna-obs-'));
  const source = { dir, backend: 'acidify', heartbeat: 15000 };
  const put = (name, body, mtimeSeconds) => {
    const path = join(dir, name);
    writeFileSync(path, typeof body === 'string' ? body : JSON.stringify(body));
    if (mtimeSeconds !== undefined) utimesSync(path, mtimeSeconds, mtimeSeconds);
  };
  return { dir, source, put };
}

test('a fresh traffic snapshot means the session is up', t => {
  const { source, put } = fixture(t);
  const now = Date.now();
  put('traffic.json', { started_at: now - 600000, total: 12 }, now / 1000 - 5);
  assert.equal(observation(source, now).state, 'online');
});

test('a kick written at the same moment as the last snapshot reads as offline', t => {
  const { source, put } = fixture(t);
  const now = Date.now();
  put('traffic.json', { started_at: now - 600000 }, now / 1000 - 2);
  put('last-offline.json', { time: Math.floor(now / 1000) - 2 }, now / 1000 - 2);
  assert.equal(observation(source, now).state, 'offline');
});

test('an old kick does not make a later session look offline', t => {
  const { source, put } = fixture(t);
  const now = Date.now();
  put('last-offline.json', { time: Math.floor(now / 1000) - 3600 }, now / 1000 - 3600);
  put('traffic.json', { started_at: now - 60000 }, now / 1000 - 3);
  assert.equal(observation(source, now).state, 'online');
});

test('a stale snapshot proves nothing', t => {
  const { source, put } = fixture(t);
  const now = Date.now();
  put('traffic.json', { started_at: now - 600000 }, now / 1000 - 120);
  assert.equal(observation(source, now).state, 'unknown');
  assert.equal(observation(source, now).at !== null, true, 'the mtime is still reported for context');
});

test('the observer log still wins when it has a verdict', t => {
  const { source, put } = fixture(t);
  const now = Date.now();
  put('live-test.log', '{"type":"status","online":true}\n', now / 1000 - 2);
  put('traffic.json', { started_at: now - 60000 }, now / 1000 - 2);
  assert.equal(observation(source, now).state, 'online');
  put('live-test.log', '{"type":"backend_state","state":"offline"}\n', now / 1000 - 1);
  assert.equal(observation(source, now).state, 'offline');
});

test('mock backends never claim a live session', t => {
  const { source } = fixture(t);
  assert.equal(observation({ ...source, backend: 'mock' }, Date.now()).state, 'mock');
});
