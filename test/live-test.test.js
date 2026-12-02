import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import * as core from '@acidify/core';
import { livePlan, liveTargets, observerUrl, startLiveObserver } from '../src/live-observer.js';
import { liveOptions, prepareLiveTest } from '../scripts/live-test.js';
import { temporary, until } from './helpers.js';

const status = online => ({ online, good: online, neoluna: {
  backend: 'acidify', simulated: false, protocol_connection_observed: false, terminal_failure: null
} });

async function receiver(t, options = {}) {
  const portServer = createServer(); portServer.listen(0, '127.0.0.1'); await once(portServer, 'listening');
  const port = portServer.address().port; await new Promise(resolve => portServer.close(resolve));
  const url = `ws://127.0.0.1:${port}/onebot/v11/ws`, events = [], queries = [];
  const observer = await startLiveObserver({ url, account: '10001', token: 'test-secret', report: e => events.push(e), ...options });
  t.after(() => observer.close());
  const connect = async ({ headers = {}, respond } = {}) => {
    const ws = new WebSocket(url, { headers: { Authorization: 'Bearer test-secret', 'X-Self-ID': '10001',
      'X-Client-Role': 'Universal', ...headers } });
    t.after(() => ws.terminate());
    ws.on('message', raw => {
      const q = JSON.parse(raw); queries.push(q);
      const data = respond ? respond(q) : ({ get_version_info: { app_name: 'NeoLuna', protocol_version: 'v11' },
        get_status: status(true), get_login_info: { user_id: 10001, nickname: 'private-name' } })[q.action];
      if (data !== undefined) ws.send(JSON.stringify({ echo: q.echo, status: 'ok', retcode: 0, data }));
    });
    await once(ws, 'open'); return ws;
  };
  return { url, events, queries, connect };
}

test('live observer only queries version, status and own identity; received text stays out of its log', async t => {
  const f = await receiver(t), ws = await f.connect();
  await until(() => f.events.some(e => e.type === 'account_verified'));
  ws.send(JSON.stringify({ post_type: 'message', message_type: 'private', self_id: 10001, user_id: 10002,
    message_id: 7, message: [{ type: 'text', data: { text: 'private-message-body' } }], raw_message: 'private-message-body' }));
  ws.send(JSON.stringify({ post_type: 'request', self_id: 10001, flag: 'private-flag', comment: 'private-comment' }));
  await until(() => f.events.some(e => e.type === 'request'));
  assert.deepEqual(f.queries.map(x => x.action), ['get_version_info', 'get_status', 'get_login_info']);
  assert.ok(f.queries.every(x => Object.keys(x.params).length === 0));
  assert.equal(JSON.stringify(f.events).includes('private-'), false);
  assert.equal(f.events.find(x => x.type === 'account_verified').message_delivery_tested, false);
  assert.equal(f.events.find(x => x.type === 'message_received').segment_count, 1);
});

test('observer waits for online heartbeat before querying login info and does not repeat it on every heartbeat', async t => {
  const f = await receiver(t);
  const ws = await f.connect({ respond: q => ({ get_version_info: { app_name: 'NeoLuna', protocol_version: 'v11' },
    get_status: status(false), get_login_info: { user_id: 10001 } })[q.action] });
  await until(() => f.events.some(e => e.type === 'status'));
  assert.deepEqual(f.queries.map(x => x.action), ['get_version_info', 'get_status']);
  const heartbeat = JSON.stringify({ post_type: 'meta_event', meta_event_type: 'heartbeat', self_id: 10001, status: status(true) });
  ws.send(heartbeat); ws.send(heartbeat);
  await until(() => f.events.some(e => e.type === 'account_verified'));
  assert.equal(f.queries.filter(q => q.action === 'get_login_info').length, 1);
});

test('observer rejects wrong identity in action response and refuses simulated status', async t => {
  for (const simulated of [false, true]) {
    const f = await receiver(t);
    await f.connect({ respond: q => ({ get_version_info: { app_name: 'NeoLuna', protocol_version: 'v11' },
      get_status: { ...status(true), neoluna: { ...status(true).neoluna, simulated } },
      get_login_info: { user_id: 10002 } })[q.action] });
    await until(() => f.events.some(e => e.type === 'failure'));
    assert.equal(f.events.find(e => e.type === 'failure').code, simulated ? 'UNEXPECTED_BACKEND_STATUS' : 'ACCOUNT_MISMATCH');
    assert.equal(f.events.some(e => e.type === 'account_verified'), false);
  }
});

test('observer checks token, account, role and full path before accepting a socket', async t => {
  const f = await receiver(t);
  for (const headers of [{ Authorization: 'Bearer wrong' }, { 'X-Self-ID': '2' }, { 'X-Client-Role': 'Event' }])
    await assert.rejects(f.connect({ headers }), /401/);
  const ws = new WebSocket(f.url + '/wrong', { headers: { Authorization: 'Bearer test-secret',
    'X-Self-ID': '10001', 'X-Client-Role': 'Universal' } });
  t.after(() => ws.terminate()); await assert.rejects(once(ws, 'open'), /401/);
  assert.equal(f.events.length, 0); assert.equal(f.queries.length, 0);
});

test('observer reports missing response and terminal account failure', async t => {
  const f = await receiver(t, { timeoutMs: 100 }); await f.connect({ respond: () => undefined });
  await until(() => f.events.some(e => e.code === 'OBSERVATION_TIMEOUT'));
  const g = await receiver(t), ws = await g.connect();
  await until(() => g.events.some(e => e.type === 'account_verified'));
  ws.send(JSON.stringify({ post_type: 'meta_event', meta_event_type: 'heartbeat', self_id: 10001,
    status: { ...status(false), neoluna: { ...status(false).neoluna, terminal_failure: 'ACCOUNT_OFFLINE' } } }));
  await until(() => g.events.some(e => e.code === 'PROTOCOL_SESSION_TERMINATED'));
});

function fixture(t, complete = false) {
  const dir = temporary(t), path = join(dir, 'config.json');
  const config = { backend: 'acidify', account: '10001', dataDir: 'runtime', scripts: [],
    reverseWs: { url: 'ws://127.0.0.1:6701/onebot/v11/ws', tokenEnv: 'NEOLUNA_ONEBOT_TOKEN' },
    acidify: { appInfoPath: 'appinfo.json', signer: { url: 'REPLACE_WITH_ENDPOINT', format: 'REPLACE_WITH_FORMAT',
      protocolVersion: 'REPLACE_WITH_VERSION', unsignedCommands: [] } } };
  if (complete) {
    config.acidify.signer = { url: 'http://127.0.0.1:1/', format: 'legacy', protocolVersion: '3.2.19-39038', unsignedCommands: [] };
    writeFileSync(join(dir, 'appinfo.json'), core.AppInfo.Bundled.Linux_39038.toJson());
  }
  writeFileSync(path, JSON.stringify(config)); return { dir, path, config };
}

async function run(path, ...args) {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../scripts/live-test.js', import.meta.url)), '--config', path, ...args],
    { windowsHide: true });
  let output = '', errors = ''; child.stdout.on('data', x => { output += x; }); child.stderr.on('data', x => { errors += x; });
  const [code] = await once(child, 'close'); return { code, output, errors };
}

test('incomplete live draft reports all prerequisites even with --live and creates no runtime directory', async t => {
  const { path, dir } = fixture(t);
  const result = await run(path, '--live');
  assert.equal(result.code, 2, result.errors);
  const report = JSON.parse(result.output);
  assert.equal(report.result, 'NEEDS_SETUP'); assert.equal(report.network_started, false);
  assert.deepEqual(report.missing, ['acidify.signer.url', 'acidify.signer.format', 'acidify.signer.protocolVersion', 'acidify.appInfoPath']);
  assert.equal(existsSync(join(dir, 'runtime')), false);
});

test('complete configuration defaults to offline preflight with ephemeral token and no runtime files', { timeout: 10000 }, async t => {
  const { path, dir } = fixture(t, true);
  const original = process.env.NEOLUNA_ONEBOT_TOKEN;
  const a = prepareLiveTest(path).config, b = prepareLiveTest(path).config;
  assert.notEqual(a.reverseWs.token, b.reverseWs.token);
  assert.equal(process.env.NEOLUNA_ONEBOT_TOKEN, original);
  const result = await run(path);
  assert.equal(result.code, 0, result.errors);
  const report = JSON.parse(result.output); assert.equal(report.result, 'OFFLINE_CHECK_PASSED');
  assert.equal(report.network_started, false); assert.equal(report.signer_availability, 'NOT_TESTED');
  assert.equal(existsSync(join(dir, 'runtime')), false);
  assert.equal(result.output.includes(a.reverseWs.token), false);
});

test('live test refuses scripts, signer token collisions and non-loopback observer URLs', t => {
  const { path, config } = fixture(t, true);
  config.scripts = ['anything.mjs']; writeFileSync(path, JSON.stringify(config));
  assert.throws(() => prepareLiveTest(path), /scripts/);
  config.scripts = []; config.acidify.signer.tokenEnv = 'NEOLUNA_ONEBOT_TOKEN'; writeFileSync(path, JSON.stringify(config));
  assert.throws(() => prepareLiveTest(path), /only for/);
  for (const url of ['ws://localhost:6701/', 'wss://example.com:443/', 'ws://0.0.0.0:6701/', 'ws://127.0.0.1:0/'])
    assert.throws(() => observerUrl(url));
});

const base = { get_version_info: { app_name: 'NeoLuna', protocol_version: 'v11' }, get_status: status(true), get_login_info: { user_id: 10001 } };
const finished = f => f.events.find(e => e.type === 'plan_finished');

test('plan steps run after verification; results carry counts and types, and only kept fields carry values', async t => {
  const plan = livePlan({ steps: [{ action: 'get_group_list', keep: ['group_id', 'member_count'] }, { action: 'get_group_member_list', foreach: 'groups' },
    { action: 'get_msg', params: { message_id: 9 }, keep: ['data.file', 'data.secret.nested', 'missing'] },
    { action: 'send_like', params: { user_id: 10002 } }, { action: 'not_an_action' }] });
  const f = await receiver(t, { stepDelayMs: 0, plan });
  await f.connect({ respond: q => ({ ...base, get_group_list: [{ group_id: 20001, group_name: 'secret-group', member_count: 2 },
    { group_id: 20002, group_name: 'secret-two', member_count: 9 }], get_group_member_list: [{ user_id: 1, nickname: 'secret-nick', card: '' }],
    get_msg: { message_id: 9, message: [{ type: 'image', data: { file: 'handle-value', url: 'secret-url' } }] } })[q.action] });
  await until(() => finished(f));
  const steps = f.events.filter(e => e.type === 'step');
  assert.deepEqual(steps.map(s => [s.action, s.target ?? null, s.ok]), [
    ['get_group_list', null, true], ['get_group_member_list', 'group:20001', true], ['get_group_member_list', 'group:20002', true],
    ['get_msg', null, true], ['send_like', null, false], ['not_an_action', null, false]]);
  assert.equal(steps[4].code, 'TARGET_NOT_DESIGNATED'); assert.equal(steps[5].code, 'UNKNOWN_ACTION');
  assert.deepEqual(steps[0].data, { count: 2, items: [{ group_id: 20001, member_count: 2 }, { group_id: 20002, member_count: 9 }] });
  assert.deepEqual(steps[2].data, { count: 1, item: { user_id: 'number', nickname: 'string', card: 'string' } });
  assert.deepEqual(steps[3].data, { message_id: 'number', message: { count: 1, items: [{ 'data.file': 'handle-value' }] } });
  assert.equal(JSON.stringify(f.events).includes('secret'), false);
  assert.equal(f.queries.some(q => q.action === 'send_like' || q.action === 'not_an_action'), false);
  assert.deepEqual(f.queries.filter(q => q.action === 'get_group_member_list').map(q => q.params), [{ group_id: '20001' }, { group_id: '20002' }]);
  assert.deepEqual([finished(f).source, finished(f).steps, finished(f).failed], ['startup', 5, 2]);
});

test('designated targets unlock mutating steps; messages sent by the plan can be recalled; impactful actions need confirmation', async t => {
  const targets = liveTargets({ private: ['10002'], group: ['20001'], user: ['10002'] });
  const plan = livePlan({ steps: [
    { action: 'send_private_msg', params: { user_id: 10002, message: 'private-body' }, keep: ['message_id'] },
    { action: 'send_private_msg', params: { user_id: 10003, message: 'private-body' } },
    { action: 'delete_msg', params: { message_id: 77 } },
    { action: 'delete_msg', params: { message_id: 78 } },
    { action: 'send_like', params: { user_id: 10002 } },
    { action: 'set_group_ban', params: { group_id: 20001, user_id: 10002, duration: 60 } },
    { action: 'set_group_ban', params: { group_id: 20001, user_id: 10002, duration: 60 }, confirm: 'set_group_ban' },
    { action: 'set_group_ban', params: { group_id: 20001, user_id: 10009, duration: 60 }, confirm: 'set_group_ban' }] });
  const f = await receiver(t, { stepDelayMs: 0, targets, plan });
  await f.connect({ respond: q => ({ ...base, send_private_msg: { message_id: 77 }, delete_msg: null, send_like: null, set_group_ban: null })[q.action] });
  await until(() => finished(f));
  const steps = f.events.filter(e => e.type === 'step');
  assert.deepEqual(steps.map(s => s.ok), [true, false, true, false, true, false, true, false]);
  assert.deepEqual(steps.filter(s => !s.ok).map(s => s.code),
    ['TARGET_NOT_DESIGNATED', 'TARGET_NOT_DESIGNATED', 'CONFIRMATION_REQUIRED', 'TARGET_NOT_DESIGNATED']);
  assert.deepEqual(steps[0].data, { message_id: 77 });
  assert.equal(JSON.stringify(f.events).includes('private-body'), false);
  assert.deepEqual(f.queries.filter(q => !['get_version_info', 'get_status', 'get_login_info'].includes(q.action)).map(q => q.action),
    ['send_private_msg', 'delete_msg', 'send_like', 'set_group_ban']);
  assert.equal(finished(f).failed, 4);
});

test('a step that gets no answer is reported with an unknown outcome and the plan continues', async t => {
  const plan = livePlan({ steps: [{ action: 'get_group_list' }, { action: 'get_friend_list' }] });
  const f = await receiver(t, { stepDelayMs: 0, stepTimeoutMs: 100, plan });
  await f.connect({ respond: q => q.action === 'get_group_list' ? undefined : ({ ...base, get_friend_list: [] })[q.action] });
  await until(() => finished(f));
  const steps = f.events.filter(e => e.type === 'step');
  assert.deepEqual(steps.map(s => [s.action, s.ok, s.code ?? null]), [['get_group_list', false, 'STEP_TIMEOUT'], ['get_friend_list', true, null]]);
  assert.equal(f.events.some(e => e.type === 'failure'), false);
});

test('inbox plans wait for verification, run once and are filed under done or invalid', async t => {
  const inbox = join(temporary(t), 'live-inbox');
  const f = await receiver(t, { stepDelayMs: 0, pollMs: 20, settleMs: 0, inbox });
  writeFileSync(join(inbox, 'broken.json'), '{ "steps": [');
  await f.connect({ respond: q => ({ ...base, get_group_list: [] })[q.action] });
  await until(() => f.events.some(e => e.type === 'plan_rejected'));
  assert.ok(f.events.findIndex(e => e.type === 'account_verified') < f.events.findIndex(e => e.type === 'plan_rejected'));
  assert.equal(existsSync(join(inbox, 'invalid', 'broken.json')), true);
  writeFileSync(join(inbox, 'later.json'), JSON.stringify({ steps: [{ action: 'get_group_list' }] }));
  await until(() => finished(f) && existsSync(join(inbox, 'done', 'later.json')));
  assert.deepEqual([finished(f).source, finished(f).steps, finished(f).failed], ['later.json', 1, 0]);
  assert.deepEqual(readdirSync(inbox).sort(), ['done', 'invalid', 'running']);
});

const outbound = { action: 'send_private_msg', params: { user_id: 10002, message: 'test' } };
const beat = value => JSON.stringify({ self_id: 10001, post_type: 'meta_event', meta_event_type: 'heartbeat', status: value });

test('a transport reconnect opens a new observation and never replays the startup send', async t => {
  const f = await receiver(t, { plan: livePlan({ steps: [outbound] }),
    targets: liveTargets({ private: [10002] }), stepDelayMs: 0 });
  const respond = q => ({ ...base, send_private_msg: { message_id: 7 } })[q.action];
  const first = await f.connect({ respond });
  await until(() => finished(f));
  first.send(JSON.stringify({ post_type: 'message', self_id: 10001, message_type: 'private', message_id: 8, user_id: 10002 }));
  first.send(beat(status(true)));
  await until(() => f.events.some(e => e.type === 'status' && e.received_events === 1));
  first.terminate();
  await until(() => f.events.some(e => e.type === 'disconnected'));
  const end = f.events.find(e => e.type === 'observation_ended');
  assert.equal(end.reason, 'TRANSPORT_DISCONNECTED'); assert.equal(end.send_actions_accepted, 1);
  assert.ok(Number.isFinite(Date.parse(end.observed_at)));
  const second = await f.connect({ respond });
  await until(() => f.events.filter(e => e.type === 'account_verified').length === 2);
  second.send(beat(status(true)));
  await until(() => f.events.at(-1)?.received_events === 0);
  assert.equal(f.events.at(-1).send_actions_accepted, 0);
  assert.equal(f.queries.filter(q => q.action === outbound.action).length, 1);
});

test('a missing heartbeat ends the window at the last online sample, not at timeout', async t => {
  const f = await receiver(t, { heartbeatTimeoutMs: 180 }), ws = await f.connect();
  await until(() => f.events.some(e => e.type === 'account_verified'));
  ws.send(beat(status(true)));
  await until(() => f.events.some(e => e.type === 'observation_ended'));
  const end = f.events.find(e => e.type === 'observation_ended');
  assert.equal(end.reason, 'STATUS_GAP');
  assert.equal(end.observed_online_ms, f.events.findLast(e => e.type === 'status').observed_online_ms);
  assert.equal(f.queries.filter(q => q.action === 'get_login_info').length, 1);
});

test('offline before the identity reply cannot authorize a plan', async t => {
  const f = await receiver(t, { plan: livePlan({ steps: [outbound] }), targets: liveTargets({ private: [10002] }) });
  const ws = await f.connect({ respond: q => q.action === 'get_login_info' ? undefined : base[q.action] });
  await until(() => f.queries.some(q => q.action === 'get_login_info'));
  ws.send(beat(status(false)));
  ws.send(JSON.stringify({ echo: f.queries.at(-1).echo, status: 'ok', retcode: 0, data: base.get_login_info }));
  await until(() => f.events.some(e => e.code === 'ACCOUNT_WENT_OFFLINE'));
  assert.equal(f.queries.some(q => q.action === outbound.action), false);
  assert.equal(f.events.some(e => e.type === 'account_verified'), false);
});

test('a timed out inbox send stays interrupted and no following send runs', async t => {
  const inbox = join(temporary(t), 'live-inbox');
  const f = await receiver(t, { inbox, pollMs: 10, settleMs: 0, stepTimeoutMs: 120,
    stepDelayMs: 0, targets: liveTargets({ private: [10002] }) });
  writeFileSync(join(inbox, 'send.json'), JSON.stringify({ steps: [outbound, outbound] }));
  await f.connect();
  await until(() => f.queries.some(q => q.action === outbound.action));
  assert.ok(existsSync(join(inbox, 'running', 'send.json')));
  await until(() => existsSync(join(inbox, 'interrupted', 'send.json')));
  assert.ok(f.events.some(e => e.code === 'MUTATION_OUTCOME_UNKNOWN'));
  assert.equal(finished(f).interrupted, true);
  assert.equal(f.queries.filter(q => q.action === outbound.action).length, 1);
  assert.equal(existsSync(join(inbox, 'done', 'send.json')), false);
});

test('live test validates a plan offline and reports designated target counts without echoing them', async t => {
  const { path, dir } = fixture(t, true), plan = join(dir, 'plan.json');
  writeFileSync(plan, JSON.stringify({ steps: [{ action: 'get_group_list' }] }));
  const result = await run(path, '--plan', plan, '--allow-private', '10002', '--allow-group', '20001');
  assert.equal(result.code, 0, result.errors);
  const report = JSON.parse(result.output);
  assert.equal(report.plan_steps, 1);
  assert.deepEqual(report.designated_targets, { private: 1, group: 1, user: 0, qzone: false });
  assert.equal(result.output.includes('10002'), false);
  writeFileSync(plan, JSON.stringify({ steps: [{ action: 'get_group_list', foreach: 'members' }] }));
  const invalid = await run(path, '--plan', plan);
  assert.equal(invalid.code, 1); assert.match(invalid.errors, /LIVE_PLAN_INVALID: Live plan foreach/);
  assert.throws(() => liveOptions({ 'allow-user': ['abc'] }), /decimal IDs/);
});
