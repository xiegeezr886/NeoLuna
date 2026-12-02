import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { temporary } from './helpers.js';
import { ScriptActions } from '../src/scripts.js';
import { Store } from '../src/store.js';
import { Actions } from '../src/actions.js';
import { MockBackend } from '../src/backends/mock.js';
import { loadConfig } from '../src/config.js';
import { preflight } from '../src/preflight.js';

function moduleFile(t, source) { const path = join(temporary(t), 'actions.mjs'); writeFileSync(path, source); return path; }
test('explicit local scripts register custom actions and call validated built-ins with nested journals', { timeout: 10000 }, async t => {
  const path = moduleFile(t, `export const actions = { custom_send: async (p, {call}) => call('send_private_msg', p) };`);
  const store = new Store(':memory:', 'mock:1'), backend = new MockBackend('1', store); await backend.start();
  const actions = new Actions(backend, store), scripts = actions.scripts = new ScriptActions([path], (action, params) => actions.handle({ action, params }));
  try {
    await scripts.start();
    const result = await actions.handle({ action: 'custom_send', params: { user_id: 2, message: 'script message' }, echo: 123 });
    assert.equal(result.status, 'ok'); assert.equal(result.echo, 123);
    assert.equal(store.getMessage(result.data.message_id).message[0].data.text, 'script message');
    assert.deepEqual(store.db.prepare('SELECT state FROM actions').all().map(x => x.state), ['succeeded', 'succeeded']);
  } finally { await scripts.stop(); store.close(); }
});
test('scripts cannot shadow built-ins or register duplicate names', { timeout: 10000 }, async t => {
  for (const source of ["export const actions = { get_status: async () => true };", "export const actions = { custom_ok: 1 };"]) {
    const host = new ScriptActions([moduleFile(t, source)], () => {});
    await assert.rejects(host.start(), /failed/); await host.stop();
  }
  const a = moduleFile(t, 'export const actions = { custom_same: async () => null };');
  const b = moduleFile(t, 'export const actions = { custom_same: async () => null };');
  const host = new ScriptActions([a, b], () => {}); await assert.rejects(host.start(), /failed/); await host.stop();
});
test('CPU-bound scripts time out in the owned worker and cannot hang OneBot', { timeout: 10000 }, async t => {
  const host = new ScriptActions([moduleFile(t, 'export const actions = { custom_loop: async () => { while(true) {} } };')], () => {}, { timeoutMs: 1000 });
  try { await host.start(); await assert.rejects(host.invoke('custom_loop', {}), { code: 'OUTCOME_UNKNOWN' }); assert.equal(host.failed, true); }
  finally { await host.stop(); }
});
test('recursive custom calls are denied and script errors do not leak raw details', { timeout: 10000 }, async t => {
  const host = new ScriptActions([moduleFile(t, `export const actions = {
    custom_recurse: async (_, {call}) => call('custom_recurse'), custom_fail: async () => { throw new Error('secret-token') }
  };`)], () => { throw new Error('should not dispatch'); });
  try {
    await host.start();
    for (const action of ['custom_recurse', 'custom_fail']) await assert.rejects(host.invoke(action, {}), e => e.code === 'OUTCOME_UNKNOWN' && !e.message.includes('secret'));
  } finally { await host.stop(); }
});
test('a script returning before its side effect completes cannot report success', { timeout: 10000 }, async t => {
  let release; const gate = new Promise(resolve => { release = resolve; });
  const host = new ScriptActions([moduleFile(t, `export const actions = { custom_forget: async (_, {call}) => { void call('send_msg'); return true; } };`)], async () => { await gate; return { status: 'ok', data: null }; });
  try { await host.start(); await assert.rejects(host.invoke('custom_forget', {}), { code: 'OUTCOME_UNKNOWN' }); }
  finally { release(); await host.stop(); }
});

test('configuration preflight checks script paths without importing or executing them', async t => {
  const directory = temporary(t), path = join(directory, 'script.mjs'), marker = join(directory, 'executed.txt');
  writeFileSync(path, `import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'must not run'); export const actions = {};`);
  const config = join(directory, 'config.json');
  writeFileSync(config, JSON.stringify({ backend: 'mock', account: '1', scripts: ['script.mjs'], reverseWs: { url: 'ws://127.0.0.1:1/', token: 'test' } }));
  const report = await preflight(loadConfig(config));
  assert.equal(report.scripts_configured, 1); assert.equal(report.scripts_executed, false); assert.equal(existsSync(marker), false);
});
