import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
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
