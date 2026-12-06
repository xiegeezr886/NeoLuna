import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { temporary, until } from './helpers.js';

const script = fileURLToPath(new URL('../scripts/gateway-keepalive.sh', import.meta.url));

// The watchdog is bash, pgrep, and a gateway it has to recognise by its command
// line: only meaningful on Linux. Windows runs the same suite and skips here.
const linux = process.platform === 'linux';

test('a live gateway that holds no session gets a decision, not an arithmetic exit', { skip: !linux, timeout: 60000 }, async t => {
  const home = temporary(t);
  const config = `keepalive-${process.pid}.json`;
  const data = join(home, 'data');
  mkdirSync(join(home, 'bin'), { recursive: true });
  mkdirSync(data, { recursive: true });
  writeFileSync(join(home, config), JSON.stringify({ dataDir: 'data' }));
  // The gateway is alive and says `offline`: this is the path a kick leaves
  // behind, and the one that used to end the watchdog instead of the session.
  writeFileSync(join(data, 'gateway.log'), 'Backend state: offline\n');
  // Three lines, as written since 2026-12-06. Read as one blob this value turns
  // `$((now - last_start))` into an arithmetic syntax error, and bash ends the
  // whole script on one: 19:47:52 on 2026-12-06, then again every 180 s.
  writeFileSync(join(data, 'keepalive.state'), '0\n0\n0\n');
  writeFileSync(join(data, 'session-health.json'), JSON.stringify({ online_since: 1796549541375,
    account_safety: { login_not_before: 0 } }));
  // A stand-in gateway: it must look like `node src/cli.js --config <config>` on
  // its command line, because that is how the script recognises its own process.
  // The match is anchored, so a `systemd-run ... node src/cli.js` launcher does
  // not count as one. Real node, fake entrypoint: argv[0] is the node path, and
  // the command line then reads exactly as it does in production.
  mkdirSync(join(home, 'src'), { recursive: true });
  symlinkSync(process.execPath, join(home, 'bin', 'node'));
  writeFileSync(join(home, 'src', 'cli.js'), 'setInterval(() => {}, 1000);\n');
  t.after(() => { spawnSync('pkill', ['-f', `src/cli.js --config ${config}`]); });

  // HOME is where the account-safety state is read from. Kept inside the
  // temporary tree on purpose: inheriting the runner's home would put the
  // operator's live login cooldown into a test that is about arithmetic.
  const child = spawn('/bin/bash', [script], { cwd: home, env: { ...process.env, HOME: home, NEOLUNA_HOME: home, NEOLUNA_CONFIG: config,
    NEOLUNA_TICK: '1', NEOLUNA_OFFLINE_GRACE_SECONDS: '0', NEOLUNA_MIN_GAP_SECONDS: '3600',
    NEOLUNA_MAX_GAP_SECONDS: '3600', NEOLUNA_GATEWAY_SCOPE: '0', NEOLUNA_NODE: join(home, 'bin', 'node') } });
  let err = '';
  child.stderr.on('data', chunk => { err += chunk; });
  t.after(() => { child.kill(); });
  const log = () => existsSync(join(data, 'keepalive.log')) ? readFileSync(join(data, 'keepalive.log'), 'utf8') : '';

  await until(() => log().includes('started gateway in a plain child of this unit') || child.exitCode !== null, 20000);
  assert.equal(child.exitCode, null, `the watchdog exited instead of deciding: ${err}`);
  assert.match(log(), /started gateway in a plain child of this unit \(pid \d+\)/);

  // The line that crashed: the gateway is up, the session is not, and the grace
  // window has already passed.
  await until(() => /offline, but the last start was \d+s ago; waiting/.test(log()) || child.exitCode !== null, 20000);
  assert.equal(child.exitCode, null, `the watchdog exited on the offline decision: ${err}`);
  assert.match(log(), /offline, but the last start was \d+s ago; waiting/);
  assert.doesNotMatch(err, /arithmetic syntax error/);
});

// A start made while the account is in its post-kick cooldown cannot reach the
// login service: it prints `STARTUP_FAILED: … (LOGIN_COOLDOWN)` and is gone in
// under a second. On 2026-12-06 the watchdog made two of those (20:03, 20:23)
// because the snapshot it read was written by a process that had already
// exited, and the cooldown itself was only visible in safety.sqlite.
test('a positive login cooldown in the safety state is waited for, not retried against', { skip: !linux, timeout: 60000 }, async t => {
  const home = temporary(t);
  const config = `keepalive-held-${process.pid}.json`;
  const data = join(home, 'data');
  mkdirSync(data, { recursive: true });
  writeFileSync(join(home, config), JSON.stringify({ dataDir: 'data' }));
  writeFileSync(join(data, 'gateway.log'), '');
  writeFileSync(join(data, 'keepalive.state'), '0\n0\n0\n0\n');
  writeFileSync(join(data, 'session-health.json'), JSON.stringify({ online_since: 0, account_safety: { login_not_before: 0 } }));
  const account = join(home, '.neoluna', 'accounts', 'held');
  mkdirSync(account, { recursive: true });
  const db = new DatabaseSync(join(account, 'safety.sqlite'));
  db.exec('CREATE TABLE safety (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL);');
  db.prepare('INSERT INTO safety VALUES(1, ?)').run(JSON.stringify({
    loginNotBefore: Date.now() + 3600000, offlineNotBefore: Date.now() + 3600000, offlineCategory: 'KICKED_SESSION_EXPIRED' }));
  db.close();

  // HOME is what the script's python reads the account directory from; it is the
  // only reason the child's home is not the runner's.
  const child = spawn('/bin/bash', [script], { cwd: home, env: { ...process.env, HOME: home, NEOLUNA_HOME: home, NEOLUNA_CONFIG: config,
    NEOLUNA_TICK: '1', NEOLUNA_MIN_GAP_SECONDS: '0', NEOLUNA_MAX_GAP_SECONDS: '3600', NEOLUNA_GATEWAY_SCOPE: '0' } });
  let err = '';
  child.stderr.on('data', chunk => { err += chunk; });
  t.after(() => { child.kill(); });
  const log = () => existsSync(join(data, 'keepalive.log')) ? readFileSync(join(data, 'keepalive.log'), 'utf8') : '';

  await until(() => /the safety policy holds the next login until .*\(from safety:held\)/.test(log()) || child.exitCode !== null, 15000);
  assert.equal(child.exitCode, null, `the watchdog exited instead of waiting: ${err}`);
  assert.match(log(), /the safety policy holds the next login until \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \(from safety:held\), \d+s from now/);
  // Waiting is the whole point: no start may be attempted while the cooldown runs.
  assert.doesNotMatch(log(), /started gateway/);
});

test('a start the policy refused is not counted as a failed attempt', { skip: !linux, timeout: 60000 }, async t => {
  const home = temporary(t);
  const config = `keepalive-refused-${process.pid}.json`;
  const data = join(home, 'data');
  mkdirSync(data, { recursive: true });
  writeFileSync(join(home, config), JSON.stringify({ dataDir: 'data' }));
  // What the gateway left behind after the cooldown refused it. The fourth state
  // line is 0 here, which is the "state file from before the offset" fallback:
  // the whole log is read, and this is the only start in it.
  writeFileSync(join(data, 'gateway.log'),
    'Backend state: offline\nSTARTUP_FAILED: Protocol worker exited before ready (LOGIN_COOLDOWN)\n');
  writeFileSync(join(data, 'keepalive.state'), `${Math.floor(Date.now() / 1000) - 30}\n0\n0\n0\n`);
  writeFileSync(join(data, 'session-health.json'), JSON.stringify({ account_safety: { login_not_before: 0 } }));

  const child = spawn('/bin/bash', [script], { cwd: home, env: { ...process.env, HOME: home, NEOLUNA_HOME: home, NEOLUNA_CONFIG: config,
    NEOLUNA_TICK: '1', NEOLUNA_MIN_GAP_SECONDS: '3600', NEOLUNA_MAX_GAP_SECONDS: '3600', NEOLUNA_GATEWAY_SCOPE: '0' } });
  let err = '';
  child.stderr.on('data', chunk => { err += chunk; });
  t.after(() => { child.kill(); });
  const log = () => existsSync(join(data, 'keepalive.log')) ? readFileSync(join(data, 'keepalive.log'), 'utf8') : '';

  // Two lines are written in the same tick, microseconds apart; the second is the
  // consequence, so wait for it rather than for its cause.
  await until(() => /waiting \d+s before trying again \(short-start streak 0, gap 3600s\)/.test(log()) || child.exitCode !== null, 15000);
  assert.equal(child.exitCode, null, `the watchdog exited on the refused start: ${err}`);
  assert.match(log(), /the previous start was refused by the safety policy; not a failed attempt \(short-start streak 0\)/);
  // The streak is what would push a legitimate retry an hour away.
  assert.match(log(), /waiting \d+s before trying again \(short-start streak 0, gap 3600s\)/);
  assert.doesNotMatch(log(), /previous start lived/);
});

// `systemd-run --user --scope node src/cli.js …` is a launcher whose command line
// contains the gateway's own words, and systemd resolves `node` to
// `/usr/local/bin/node` before it runs the gateway. Both shapes have confused the
// pattern before: the launcher was once reported as the gateway (so killing it
// left the session alive), and an absolute program name made a live gateway
// invisible (2026-12-06 20:44:59, a second gateway answered INSTANCE_IN_USE).
test('a launcher that only mentions the gateway is not mistaken for one', { skip: !linux, timeout: 60000 }, async t => {
  const home = temporary(t);
  const config = `keepalive-launcher-${process.pid}.json`;
  const data = join(home, 'data');
  mkdirSync(join(home, 'bin'), { recursive: true });
  mkdirSync(join(home, 'src'), { recursive: true });
  mkdirSync(data, { recursive: true });
  writeFileSync(join(home, config), JSON.stringify({ dataDir: 'data' }));
  writeFileSync(join(data, 'gateway.log'), '');
  writeFileSync(join(data, 'keepalive.state'), '0\n0\n0\n0\n');
  writeFileSync(join(data, 'session-health.json'), JSON.stringify({ account_safety: { login_not_before: 0 } }));
  symlinkSync(process.execPath, join(home, 'bin', 'node'));
  writeFileSync(join(home, 'src', 'cli.js'), 'setInterval(() => {}, 1000);\n');
  // argv[0] carries spaces and starts with `systemd-run`, exactly as a scope
  // launcher's command line looks in /proc/<pid>/cmdline.
  const decoy = spawn('/bin/bash', ['-c',
    `exec -a "systemd-run --user --scope node src/cli.js --config ${config}" sleep 30`]);
  t.after(() => { decoy.kill(); });
  t.after(() => { spawnSync('pkill', ['-f', `src/cli.js --config ${config}`]); });

  const child = spawn('/bin/bash', [script], { cwd: home, env: { ...process.env, HOME: home, NEOLUNA_HOME: home, NEOLUNA_CONFIG: config,
    NEOLUNA_TICK: '1', NEOLUNA_OFFLINE_GRACE_SECONDS: '0', NEOLUNA_MIN_GAP_SECONDS: '3600', NEOLUNA_MAX_GAP_SECONDS: '3600',
    NEOLUNA_GATEWAY_SCOPE: '0', NEOLUNA_NODE: join(home, 'bin', 'node') } });
  let err = '';
  child.stderr.on('data', chunk => { err += chunk; });
  t.after(() => { child.kill(); });
  const log = () => existsSync(join(data, 'keepalive.log')) ? readFileSync(join(data, 'keepalive.log'), 'utf8') : '';

  // The decoy holds no session, so the watchdog must start a gateway of its own.
  await until(() => /started gateway in a plain child of this unit \(pid \d+\)/.test(log()) || child.exitCode !== null, 20000);
  assert.equal(child.exitCode, null, `the watchdog exited instead of starting: ${err}`);
  const started = Number(log().match(/started gateway in a plain child of this unit \(pid (\d+)\)/)[1]);
  assert.notEqual(started, decoy.pid, 'the launcher was reported as the gateway');
  // And the real gateway it started is found again on the next tick, even though
  // its program name is an absolute path.
  await until(() => /offline, but the last start was \d+s ago; waiting/.test(log()), 20000);
  assert.match(log(), /offline, but the last start was \d+s ago; waiting/);
});
