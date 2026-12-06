import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { temporary } from './helpers.js';

const script = fileURLToPath(new URL('../scripts/session-report.js', import.meta.url));
function run(args) {
  const child = spawn(process.execPath, [script, ...args], { windowsHide: true });
  let out = '', err = '';
  child.stdout.on('data', chunk => { out += chunk; }); child.stderr.on('data', chunk => { err += chunk; });
  return once(child, 'close').then(([code]) => ({ code, out, err }));
}

test('session report summarizes the offline snapshot and the risk counts', async t => {
  const directory = temporary(t), end = 1796211581000;
  writeFileSync(join(directory, 'last-offline.json'), JSON.stringify({ time: 1796211581, category: 'KICKED_VERIFICATION_REQUIRED',
    reason: '设备确认', session_health: { time: end, online_since: end - 9000000, credential_issued_at: end - 8900000,
      renewal: { enabled: false, phase: 'disabled', successes: 0 },
      transport: { retries: 2, heartbeat_failures: 1, last_event: { time: end - 1000, code: 'CORE_HEARTBEAT_REJECTED', server_code: -100 } },
      risk: { enabled: true, counts: { read: 12, message: 4, management: 1, sensitive: 0 }, blocked: 2, sends_last_hour: 4,
        cycle_due: false, active_now: true, policy: { activeHours: null } } } }));
  const { code, out } = await run(['--data', directory]);
  assert.equal(code, 0);
  assert.match(out, /KICKED_VERIFICATION_REQUIRED/);
  assert.match(out, /heartbeat failures 1/);
  assert.match(out, /read 12, message 4/);
  assert.match(out, /No active-hours window/);
  assert.match(out, /complete it on the phone/);
});

test('session report says which signing rule produced the session', async t => {
  const directory = temporary(t), end = 1796211581000;
  writeFileSync(join(directory, 'last-offline.json'), JSON.stringify({ time: 1796211581, category: 'KICKED_SESSION_EXPIRED',
    session_health: { time: end, online_since: end - 9000000, credential_issued_at: end - 8900000,
      signing: { scope: 'OFFICIAL_ENGINE_LIST', protocol_version: '3.2.35-54395', profile: 'linux-54395-basic', explicit_unsigned: 0 } } }));
  const { code, out } = await run(['--data', directory]);
  assert.equal(code, 0);
  assert.match(out, /Signing\s+scope OFFICIAL_ENGINE_LIST, protocol 3\.2\.35-54395, profile linux-54395-basic/);
  assert.match(out, /commands outside it went out unsigned/);
  const asJson = await run(['--data', directory, '--json']);
  assert.deepEqual(JSON.parse(asJson.out).signing, { scope: 'OFFICIAL_ENGINE_LIST', protocol_version: '3.2.35-54395',
    profile: 'linux-54395-basic', explicit_unsigned: 0 });
});

test('session report explains a demand the lane refused under its cooldown', async t => {
  const directory = temporary(t), end = 1796211581000;
  writeFileSync(join(directory, 'last-offline.json'), JSON.stringify({ time: 1796211581, category: 'SESSION_VERIFICATION_COOLDOWN',
    session_health: { time: end, online_since: end - 9000000, credential_issued_at: end - 8900000,
      verification: { state: 'idle', attempts_24h: 2, max_per_day: 4, last: { outcome: 'unanswered' } } } }));
  const { code, out } = await run(['--data', directory]);
  assert.equal(code, 0);
  assert.match(out, /SESSION_VERIFICATION_COOLDOWN/);
  assert.match(out, /previous demand went unanswered/);
});

test('session report does not point at behaviour for a kick that followed zero requests', async t => {
  const directory = temporary(t), end = 1796452713568;
  writeFileSync(join(directory, 'last-offline.json'), JSON.stringify({ time: 1796452713, category: 'KICKED_SESSION_EXPIRED',
    reason: '下线通知: 你的账号当前登录已失效，请重新登录。', session_health: { time: end, online_since: end - 5067743, credential_issued_at: end - 472568,
      risk: { enabled: true, counts: { read: 0, message: 0, management: 0, sensitive: 0 }, blocked: 0,
        policy: { activeHours: null } } } }));
  const { code, out } = await run(['--data', directory]);
  assert.equal(code, 0);
  assert.match(out, /KICKED_SESSION_EXPIRED/);
  assert.match(out, /made no requests and the server still ended it/);
  assert.doesNotMatch(out, /strongest local behavioural lever/);
  assert.doesNotMatch(out, /lower messagesPerHour/);
});

test('session report compares the scope that ran with the scope on paper', async t => {
  const directory = temporary(t), end = 1796211581000;
  mkdirSync(join(directory, 'signing-scope'), { recursive: true });
  writeFileSync(join(directory, 'signing-scope', 'baseline.json'), JSON.stringify({ time: end - 60000,
    signing: { scope: 'OFFICIAL_ENGINE_LIST', protocol_version: '3.2.35-54395', profile: null, explicit_unsigned: 0 } }));
  writeFileSync(join(directory, 'last-offline.json'), JSON.stringify({ time: 1796211581, category: 'KICKED_SESSION_EXPIRED',
    session_health: { time: end, online_since: end - 9000000, credential_issued_at: end - 8900000,
      signing: { scope: 'ALL_COMMANDS', protocol_version: '3.2.35-54395', profile: null, explicit_unsigned: 0 } } }));
  const { code, out } = await run(['--data', directory]);
  assert.equal(code, 0);
  assert.match(out, /Signing baseline\s+OFFICIAL_ENGINE_LIST/);
  assert.match(out, /this session ran under ALL_COMMANDS/);
  assert.match(out, /but the baseline recorded OFFICIAL_ENGINE_LIST \(scope differ\)/);
});

test('session report keeps kicks from two signing scopes apart', async t => {
  const directory = temporary(t);
  writeFileSync(join(directory, 'offline-history.jsonl'), [
    JSON.stringify({ time: 1, category: 'KICKED_SESSION_EXPIRED', online_ms: 600000, signing: { scope: 'ALL_COMMANDS' } }),
    JSON.stringify({ time: 2, category: 'KICKED_SESSION_EXPIRED', online_ms: 600000, signing: { scope: 'ALL_COMMANDS' } }),
    JSON.stringify({ time: 3, category: 'KICKED_SESSION_EXPIRED', online_ms: 600000, signing: { scope: 'OFFICIAL_ENGINE_LIST' } }),
    JSON.stringify({ time: 4, category: 'PLANNED_STOP', online_ms: 60000, signing: { scope: 'OFFICIAL_ENGINE_LIST' } })
  ].join('\n'));
  const { code, out } = await run(['--data', directory]);
  assert.equal(code, 0);
  assert.match(out, /Session ends split by signing scope \(kicked\/sessions\): ALL_COMMANDS 2\/2, OFFICIAL_ENGINE_LIST 1\/2/);
  const asJson = await run(['--data', directory, '--json']);
  assert.deepEqual(JSON.parse(asJson.out).history.by_scope.ALL_COMMANDS,
    { sessions: 2, kicked: 2, verification: 0, categories: { KICKED_SESSION_EXPIRED: 2 } });
});

test('session report lists the ends behind its verdict when asked', async t => {
  const directory = temporary(t);
  writeFileSync(join(directory, 'offline-history.jsonl'), [
    JSON.stringify({ time: 1796539478, category: 'KICKED_NO_TEXT', online_ms: 126000, credential_age_ms: 132000, push_state: 'EMPTY' }),
    JSON.stringify({ time: 1796557487, category: 'KICKED_SESSION_EXPIRED', online_ms: 7946493, credential_age_ms: 2632868, push_state: 'TEXT' })
  ].join('\n'));
  const { code, out } = await run(['--data', directory, '--sessions']);
  assert.equal(code, 0);
  assert.match(out, /Sessions\s+2 end\(s\)/);
  assert.match(out, /online 132m 26s\s+ticket 43m 53s\s+KICKED_SESSION_EXPIRED\s+TEXT/);
  assert.match(out, /online 2m 6s\s+ticket 2m 12s\s+KICKED_NO_TEXT\s+EMPTY/);
  const asJson = await run(['--data', directory, '--sessions', '--json']);
  assert.deepEqual(JSON.parse(asJson.out).ledger.map(row => row.category), ['KICKED_NO_TEXT', 'KICKED_SESSION_EXPIRED']);
  // Without the flag the report stays a summary: the table is fourteen rows of
  // noise for anyone who only wants the verdict.
  const plain = await run(['--data', directory]);
  assert.doesNotMatch(plain.out, /Sessions\s+\d+ end\(s\)/);
  assert.equal(JSON.parse((await run(['--data', directory, '--json'])).out).ledger, undefined);
});

test('session report fails clearly with no diagnostics and with invalid JSON', async t => {
  const directory = temporary(t);
  const empty = await run(['--data', directory]);
  assert.equal(empty.code, 1);
  assert.match(empty.err, /No session diagnostics/);
  writeFileSync(join(directory, 'session-health.json'), '{not json');
  const invalid = await run(['--data', directory]);
  assert.equal(invalid.code, 1);
  assert.match(invalid.out, /not valid JSON/);
});
