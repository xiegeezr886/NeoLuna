import test from 'node:test';
import assert from 'node:assert/strict';
import { commandPolicy, commandText, isStatusCommand, statusReport, commandDefaults, allowedByCooldown } from '../src/builtin-commands.js';

const text = value => [{ type: 'text', data: { text: value } }];

test('command policy rejects unknown keys and unusable triggers', () => {
  assert.deepEqual(commandPolicy(), commandDefaults);
  assert.throws(() => commandPolicy({ prefix: '#' }), /unknown option/);
  assert.throws(() => commandPolicy({ enabled: 'yes' }), /must be boolean/);
  assert.throws(() => commandPolicy({ statusTrigger: '' }), /single-token/);
  assert.throws(() => commandPolicy({ statusTrigger: '   ' }), /single-token/);
  assert.throws(() => commandPolicy({ statusTrigger: '#nl now' }), /single-token/);
  assert.throws(() => commandPolicy({ statusTrigger: '#'.repeat(33) }), /single-token/);
  assert.throws(() => commandPolicy({ cooldownMs: -1 }), /cooldownMs/);
  assert.throws(() => commandPolicy({ cooldownMs: 600001 }), /too large/);
  assert.equal(commandPolicy({ statusTrigger: '  #nl  ' }).statusTrigger, '#nl');
  assert.equal(commandPolicy({ cooldownMs: 0 }).cooldownMs, 0, 'zero means no cooldown');
});

test('the reply is rate limited per conversation', () => {
  const policy = commandPolicy({ cooldownMs: 5000 });
  const state = new Map();
  assert.equal(allowedByCooldown(state, 'group:1', policy, 1000), true);
  assert.equal(allowedByCooldown(state, 'group:1', policy, 4000), false, 'same chat is held for 5s');
  assert.equal(allowedByCooldown(state, 'group:2', policy, 4000), true, 'a different chat is unaffected');
  assert.equal(allowedByCooldown(state, 'group:1', policy, 6000), true);
  const off = commandPolicy({ cooldownMs: 0 });
  assert.equal(allowedByCooldown(state, 'group:1', off, 6001), true);
  assert.equal(allowedByCooldown(state, 'group:1', off, 6001), true);
});

test('only pure text messages are treated as commands', () => {
  assert.equal(commandText(text('#nl')), '#nl');
  assert.equal(commandText(text(' #nl ')), '#nl');
  assert.equal(commandText([{ type: 'text', data: { text: '#nl' } }, { type: 'text', data: { text: '' } }]), '#nl');
  assert.equal(commandText([{ type: 'text', data: { text: '#nl' } }, { type: 'image', data: { file: 'x' } }]), null);
  assert.equal(commandText([{ type: 'at', data: { qq: 'all' } }, { type: 'text', data: { text: '#nl' } }]), null);
  assert.equal(commandText([]), null);
  assert.equal(commandText(null), null);
});

test('the trigger must be the whole message', () => {
  const policy = commandPolicy();
  assert.equal(isStatusCommand(text('#nl'), policy), true);
  assert.equal(isStatusCommand(text('  #nl  '), policy), true);
  assert.equal(isStatusCommand(text('#nl 帮我看看'), policy), false, 'appended text is not the command');
  assert.equal(isStatusCommand(text('你好 #nl'), policy), false, 'prefixed chat is not the command');
  assert.equal(isStatusCommand(text('#NL'), policy), true, 'matching ignores case, like SnowLuma #sl');
  assert.equal(isStatusCommand(text('#Nl'), policy), true);
  assert.equal(isStatusCommand(text('#nl'), commandPolicy({ enabled: false })), false);
  assert.equal(isStatusCommand(text('#status'), commandPolicy({ statusTrigger: '#status' })), true);
});

test('the report has a title line and the three requested fields', () => {
  const report = statusReport({ version: '0.8.0', platform: 'win32-x64', uptimeMs: 19 * 60000 + 42000 });
  assert.deepEqual(report.split('\n'), ['Neoluna 状态', '版本: 0.8.0', '平台: win32-x64', '运行时长: 19 分钟 42 秒']);
});

test('runtime switches resolution at one hour and at one day', () => {
  const at = ms => statusReport({ version: '1', platform: 'p', uptimeMs: ms }).split('\n')[3];
  assert.equal(at(0), '运行时长: 0 分钟 00 秒');
  assert.equal(at(5000), '运行时长: 0 分钟 05 秒');
  assert.equal(at(59 * 60000 + 59000), '运行时长: 59 分钟 59 秒', 'just under an hour stays in minutes');
  assert.equal(at(3600000), '运行时长: 1 小时 00 分钟');
  assert.equal(at(90 * 60000), '运行时长: 1 小时 30 分钟');
  assert.equal(at(23 * 3600000 + 59 * 60000), '运行时长: 23 小时 59 分钟', 'just under a day stays in hours');
  assert.equal(at(86400000), '运行时长: 1 天 00 小时');
  assert.equal(at(25 * 3600000 + 5 * 60000), '运行时长: 1 天 01 小时');
  assert.equal(at(50 * 3600000 + 30 * 60000), '运行时长: 2 天 02 小时');
  assert.equal(at(Number.NaN), '运行时长: 0 分钟 00 秒', 'a missing clock must not print NaN');
  assert.equal(at(-5000), '运行时长: 0 分钟 00 秒');
});

test('swallow can be turned off so the application also sees the command', () => {
  const policy = commandPolicy({ swallow: false });
  assert.equal(policy.swallow, false);
  assert.equal(commandPolicy().swallow, true, 'default stays true: the gateway is not the application');
  assert.throws(() => commandPolicy({ swallow: 'yes' }), /must be boolean/);
});
