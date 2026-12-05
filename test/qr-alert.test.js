import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { rmSync, writeFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import { temporary } from './helpers.js';
import { QrAlert, qrAlertPolicy, qrAlertDefaults, qrAlertTitles, qrAlertCommands, runInBackground, desktopListening } from '../src/qr-alert.js';
import { createServer } from 'node:http';
import { once } from 'node:events';

class Backend extends EventEmitter { verification = null; }
const QR = 'C:\\data\\live\\login-qr.png';
// One play is written into each branch of the PowerShell fallback, so two mentions mean one chime.
const chimes = command => command[1].at(-1).match(/PlaySync\(\)|Exclamation\.Play\(\)/g).length / 2;
// The Windows QR window is a PowerShell script carried as UTF-16 in -EncodedCommand.
// The third slot of what `run` receives is the optional completion callback.
const viewer = ([command, args, , options]) => {
  assert.equal(command, 'powershell.exe');
  assert.deepEqual(args.slice(0, 4), ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand']);
  return { script: Buffer.from(args[4], 'base64').toString('utf16le'), options };
};
// What `qrAlertCommands` returns, in the shape the gateway hands to `run`.
const asRun = ([command, args, options]) => [command, args, undefined, options];

// `desktop` defaults to null here: without the handshake every window opens at
// once and synchronously, which is what the other cases assert. The handshake has
// its own test below.
function fixture({ policy, platform = 'win32', verification = null, run = () => {}, desktop = null } = {}) {
  const backend = new Backend(); backend.verification = verification;
  const ran = [], lines = [], timers = [];
  let cleared = 0;
  const alert = new QrAlert(policy, backend, { platform, run: (...command) => ran.push(command), log: line => lines.push(line),
    setInterval: (fn, ms) => { const timer = { fn, ms, unrefs: 0, unref() { this.unrefs++; } }; timers.push(timer); return timer; },
    clearInterval: timer => { cleared++; timers.splice(timers.indexOf(timer), 1); },
    now: () => 2000000, desktop });
  return { backend, alert, ran, lines, timers, cleared: () => cleared };
}
const demand = { blocking: true, deadline_at: 2180000 };
const settled = () => new Promise(done => setImmediate(done));

test('policy defaults bring a QR to the desktop and reject unknown or out-of-range options', () => {
  assert.deepEqual(qrAlertPolicy(), qrAlertDefaults);
  assert.equal(qrAlertPolicy().open, true); assert.equal(qrAlertPolicy().sound, true);
  assert.equal(qrAlertPolicy().console, 'http://127.0.0.1:6712');
  for (const policy of [null, { open: 'yes' }, { sound: 1 }, { remindMs: 4999 }, { remindMs: 600001 }, { remindMS: 0 }, { beep: true },
    { console: 'http://localhost:6712' }, { console: 'https://127.0.0.1:6712' }, { console: 'http://127.0.0.1' }, { console: 6712 },
    { console: 'http://127.0.0.1:0' }, { console: 'http://127.0.0.1:70000' }, { console: 'http://example.org:6712' }])
    assert.throws(() => qrAlertPolicy(policy));
  assert.equal(qrAlertPolicy({ remindMs: 0 }).remindMs, 0);
  assert.equal(qrAlertPolicy({ console: null }).console, null, 'null turns the handshake off');
});

test('the desktop app takes the QR — window and bell — when it is listening; any other answer gives both here', async () => {
  const asked = [];
  const listening = fixture({ verification: { blocking: false }, desktop: async url => { asked.push(url); return true; } });
  listening.alert.start(); listening.backend.emit('qr', QR);
  await settled();
  assert.deepEqual(asked, ['http://127.0.0.1:6712']);
  // Whoever shows the QR rings for it: with the app listening nothing is run here, or one QR would be shown and rung for twice.
  assert.deepEqual(listening.ran, []);
  for (const desktop of [async () => false, async () => { throw new Error('server down'); }, () => { throw new Error('sync failure'); }, () => undefined]) {
    const alone = fixture({ verification: { blocking: false }, desktop });
    alone.alert.start(); alone.backend.emit('qr', QR); await settled();
    // Both follow the answer: the window, then one chime for it.
    assert.deepEqual(alone.ran.map(([command]) => command), ['powershell.exe', 'powershell.exe']);
    assert.ok(viewer(alone.ran[0]).script.includes(`$path = '${QR}'`));
    assert.equal(alone.ran[0][3].windowsHide, false, 'the viewer opts out of the hidden window');
    assert.equal(chimes(alone.ran[1]), 1);
  }
  // With the handshake turned off nobody is asked, and both come at once.
  const off = fixture({ policy: { console: null }, desktop: async () => { throw new Error('must not be asked'); } });
  off.alert.start(); off.backend.emit('qr', QR); await settled();
  assert.deepEqual(off.ran.map(([command]) => command), ['powershell.exe', 'powershell.exe']);
  assert.ok(viewer(off.ran[0]).script.includes(`$path = '${QR}'`));
  assert.equal(chimes(off.ran[1]), 1);
  // A demand that is handed over still gets its own countdown in the log, but neither its three chimes nor the reminder's.
  const handed = fixture({ verification: demand, desktop: async () => true });
  handed.alert.start(); handed.backend.emit('qr', QR); await settled();
  assert.deepEqual(handed.ran, []);
  assert.equal(handed.lines.length, 1); assert.equal(handed.timers.length, 1);
  handed.timers[0].fn();
  assert.equal(handed.lines.length, 2); assert.deepEqual(handed.ran, []);
  // A window the operator turned off in the gateway is not the app's window: with a listener nothing is run here; without one only the bell is left to this process.
  const mute = fixture({ policy: { open: false }, verification: demand, desktop: async () => true });
  mute.alert.start(); mute.backend.emit('qr', QR); await settled();
  assert.deepEqual(mute.ran, []);
  const blind = fixture({ policy: { open: false }, verification: demand, desktop: async () => false });
  blind.alert.start(); blind.backend.emit('qr', QR); await settled();
  assert.deepEqual(blind.ran.map(([command]) => command), ['powershell.exe']);
  assert.equal(chimes(blind.ran[0]), 3);
});

test('the handshake is one loopback request that only a listening app answers yes to', async t => {
  let seen = 0;
  const server = createServer((req, res) => {
    seen++;
    // The console server refuses a request without its header, like the real one.
    if (req.url !== '/api/desktop' || req.headers['x-neoluna-console'] !== '1') { res.writeHead(403).end(); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ listening: true }));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(done => server.close(done)));
  const url = `http://127.0.0.1:${server.address().port}`;
  assert.equal(await desktopListening(url), true);
  assert.equal(seen, 1);
  assert.equal(await desktopListening(null), false);
  // Nothing listens on this port: refused, not thrown.
  const closed = createServer(); closed.listen(0, '127.0.0.1'); await once(closed, 'listening');
  const dead = `http://127.0.0.1:${closed.address().port}`;
  await new Promise(done => closed.close(done));
  assert.equal(await desktopListening(dead), false);
  // A server that never answers costs at most the timeout.
  const slow = createServer(() => {}); slow.listen(0, '127.0.0.1'); await once(slow, 'listening');
  t.after(() => new Promise(done => slow.close(done)));
  const started = Date.now();
  assert.equal(await desktopListening(`http://127.0.0.1:${slow.address().port}`, { timeoutMs: 200 }), false);
  assert.ok(Date.now() - started < 2000);
});

test('a login QR is opened and announced once, with nothing left running', () => {
  const f = fixture({ verification: { blocking: false } });
  f.alert.start(); f.backend.emit('qr', QR);
  assert.deepEqual(f.ran.map(([command]) => command), ['powershell.exe', 'powershell.exe']);
  const login = viewer(f.ran[0]);
  assert.ok(login.script.includes(`$path = '${QR}'`));
  assert.match(login.script, /\$title = 'QQ 登录：请用手机 QQ 扫码'\n/);
  assert.match(login.script, /\$deadline = 0\n/, 'a login QR has no deadline to count down to');
  assert.match(login.script, /\$form\.TopMost = \$true/);
  // The window has to be seen. Node's hide-console flag would keep it invisible.
  assert.deepEqual(login.options, { windowsHide: false });
  assert.equal(chimes(f.ran[1]), 1);
  // The entry point already prints where a login QR is; a login has no countdown.
  assert.deepEqual(f.lines, []); assert.deepEqual(f.timers, []);
});

test('the QR window is always on top, closes at the challenge deadline and survives any path', { skip: process.platform !== 'win32' }, () => {
  const demand = viewer(asRun(qrAlertCommands.win32.open("C:\\data\\o'brien's QR.png", { title: "it's a demand", deadline: 2180000.9 })));
  assert.ok(demand.script.includes("$path = 'C:\\data\\o''brien''s QR.png'\n"), 'a quote in a path must not end the literal');
  assert.ok(demand.script.includes("$title = 'it''s a demand'\n"));
  assert.match(demand.script, /\$deadline = 2180000\n/);
  // The worker deletes the QR file on every way out of the QR state; the window follows the file.
  assert.match(demand.script, /!\(\[IO\.File\]::Exists\(\$path\)\)/);
  assert.match(demand.script, /\$deadline -gt 0 -and \$now -ge \$deadline/);
  assert.match(demand.script, /\$now -ge \$hardLimit/, 'a login QR outlives its viewer at most 16 minutes');
  // The file is read once into memory, so the worker can still delete it while the window is open.
  assert.match(demand.script, /\[IO\.File\]::ReadAllBytes\(\$path\)/);
  // A QR without a deadline is not hidden either; only the countdown is absent.
  const plain = viewer(asRun(qrAlertCommands.win32.open(QR, { deadline: NaN })));
  assert.equal(plain.options.windowsHide, false); assert.match(plain.script, /\$deadline = 0\n/);
  assert.deepEqual(qrAlertTitles, { login: 'QQ 登录：请用手机 QQ 扫码', challenge: '设备确认：请立即用手机 QQ 扫码' });
});

test('a device challenge is opened, announced with its remaining time and reminded about until the session moves on', () => {
  const f = fixture({ verification: demand });
  f.alert.start(); f.backend.emit('qr', QR);
  assert.deepEqual(f.ran.map(([command]) => command), ['powershell.exe', 'powershell.exe']);
  // The demand's window counts down to the lane's own deadline and says what it is.
  const window = viewer(f.ran[0]);
  assert.match(window.script, /\$title = '设备确认：请立即用手机 QQ 扫码'\n/);
  assert.match(window.script, /\$deadline = 2180000\n/);
  // Three chimes for a demand, where a login gets one.
  assert.equal(chimes(f.ran[1]), 3);
  assert.deepEqual(f.lines, [`DEVICE CONFIRMATION REQUIRED — 180s left: scan ${QR} with QQ on the phone. Requests stay blocked until then.`]);
  assert.deepEqual(f.timers.map(timer => timer.ms), [30000]);
  // The reminder must not be what keeps a stopping gateway alive.
  assert.equal(f.timers[0].unrefs, 1);
  f.timers[0].fn(); f.timers[0].fn();
  assert.equal(f.ran.length, 4);
  assert.equal(chimes(f.ran[2]), 1); assert.equal(chimes(f.ran[3]), 1);
  assert.equal(f.lines.length, 3);
  assert.equal(f.lines[1], `Still waiting for the device confirmation — 180s left: scan ${QR} with QQ on the phone. Requests stay blocked until then.`);
  f.backend.emit('state', 'online');
  assert.deepEqual(f.timers, []); assert.equal(f.cleared(), 1);
});

test('reminders stop on confirmation, cancellation, expiry and the end of the session', () => {
  for (const state of ['online', 'offline', 'stopped', 'starting']) {
    const f = fixture({ verification: demand });
    f.alert.start(); f.backend.emit('qr', QR);
    // The same state again is not a change of window.
    f.backend.emit('state', 'awaiting_user'); assert.equal(f.timers.length, 1, state);
    f.backend.emit('state', state); assert.deepEqual(f.timers, [], state);
  }
  // A demand that is announced twice still leaves one reminder behind.
  const twice = fixture({ verification: demand });
  twice.alert.start(); twice.backend.emit('qr', QR); twice.backend.emit('qr', QR);
  assert.equal(twice.timers.length, 1); assert.equal(twice.cleared(), 1);
});

test('the operator can silence either channel', () => {
  const quiet = fixture({ policy: { open: false, sound: false, remindMs: 0 }, verification: demand });
  quiet.alert.start(); quiet.backend.emit('qr', QR);
  assert.deepEqual(quiet.ran, []); assert.equal(quiet.lines.length, 1); assert.deepEqual(quiet.timers, []);
  const mute = fixture({ policy: { sound: false }, verification: demand });
  mute.alert.start(); mute.backend.emit('qr', QR); mute.timers[0].fn();
  assert.deepEqual(mute.ran.map(([command]) => command), ['powershell.exe']);
  assert.equal(mute.lines.length, 2);
  const blind = fixture({ policy: { open: false }, verification: demand });
  blind.alert.start(); blind.backend.emit('qr', QR);
  assert.deepEqual(blind.ran.map(([command]) => command), ['powershell.exe']);
});

test('each platform has its own opener and sound, and an unknown one stays silent', () => {
  for (const [platform, opener, sound] of [['win32', 'powershell.exe', 'powershell.exe'], ['darwin', 'open', 'afplay'], ['linux', 'xdg-open', 'paplay']]) {
    const f = fixture({ platform, verification: { blocking: false } });
    f.alert.start(); f.backend.emit('qr', QR);
    assert.deepEqual(f.ran.map(([command]) => command), [opener, sound], platform);
  }
  // Without a deadline to read, the demand still says that time is short.
  const f = fixture({ platform: 'freebsd', verification: { blocking: true } });
  f.alert.start(); f.backend.emit('qr', QR);
  assert.deepEqual(f.ran, []);
  assert.deepEqual(f.lines, [`DEVICE CONFIRMATION REQUIRED — a short time left: scan ${QR} with QQ on the phone. Requests stay blocked until then.`]);
  assert.equal(f.lines[0].includes('NaN'), false);
});

test('an alert that cannot be shown never reaches the session', () => {
  const broken = fixture({ verification: demand, run() { throw new Error('opener failed'); } });
  broken.alert.start();
  assert.doesNotThrow(() => broken.backend.emit('qr', QR));
  assert.equal(broken.lines.length, 1); assert.equal(broken.timers.length, 1);
  // A missing command reports itself asynchronously; nothing may turn that into a crash.
  assert.doesNotThrow(() => runInBackground('neoluna-no-such-command-9f3a', ['--x']));
  const f = fixture({ verification: demand });
  f.alert.start();
  for (const path of [undefined, null, '', 42, {}]) f.backend.emit('qr', path);
  assert.deepEqual(f.ran, []); assert.deepEqual(f.lines, []); assert.deepEqual(f.timers, []);
});

// Silent on purpose: it asks PowerShell to wait, not to play. A detached
// powershell.exe exits with status 0 without running its script, and that is
// exactly how the chime was found returning in 105 ms while playing nothing.
test('the runner really executes a console program it starts', { skip: process.platform !== 'win32', timeout: 20000 }, async () => {
  const started = Date.now();
  const outcome = await new Promise(resolve => {
    const keepAlive = setTimeout(() => resolve({ error: new Error('no outcome within 15s') }), 15000);
    runInBackground('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Start-Sleep -Milliseconds 1200'],
      (error, code) => { clearTimeout(keepAlive); resolve({ error, code, ms: Date.now() - started }); });
  });
  assert.ifError(outcome.error);
  assert.equal(outcome.code, 0);
  assert.ok(outcome.ms >= 1200, `PowerShell returned after ${outcome.ms} ms without running its script`);
});

// The real window with the real script. A script that does not parse exits at
// once; one that never reaches its timer never returns. The viewer must live
// until the challenge deadline, and follow the QR file when the worker deletes it.
test('the QR window really runs to its deadline, and closes when the QR file is gone', { skip: process.platform !== 'win32', timeout: 30000 }, async t => {
  const directory = temporary(t), path = join(directory, 'login-qr.png');
  writeFileSync(path, solidPng(96, 96));
  const show = (deadline) => {
    const [command, args, options] = qrAlertCommands.win32.open(path, { title: 'NeoLuna test window (closes by itself)', deadline });
    const started = Date.now();
    return new Promise(resolve => {
      const keepAlive = setTimeout(() => resolve({ error: new Error('no outcome within 15s') }), 15000);
      runInBackground(command, args, (error, code) => { clearTimeout(keepAlive); resolve({ error, code, ms: Date.now() - started }); }, options);
    });
  };
  const timed = await show(Date.now() + 3000);
  assert.ifError(timed.error); assert.equal(timed.code, 0);
  assert.ok(timed.ms >= 2900, `the window closed after ${timed.ms} ms, before its deadline`);
  const followed = show(Date.now() + 60000);
  setTimeout(() => rmSync(path), 2000);
  const result = await followed;
  assert.ifError(result.error); assert.equal(result.code, 0);
  assert.ok(result.ms < 8000, `the window stayed ${result.ms} ms after its QR was deleted`);
});

// 96x96 of one colour is enough for the viewer to draw.
function solidPng(width, height) {
  const row = Buffer.alloc(width * 3 + 1), raw = Buffer.concat(Array.from({ length: height }, () => row));
  const chunk = (type, data) => {
    const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
    const name = Buffer.from(type, 'ascii'), sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(Buffer.concat([name, data])));
    return Buffer.concat([length, name, data, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
