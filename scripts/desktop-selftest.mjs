// Proves the desktop shell on this machine, against a console server that is
// thrown away afterwards. Nothing here touches a real account: the fixture is a
// temporary "NeoLuna directory" whose console server is the real one bound to a
// stub front-end and a stub configuration.
//
//   node scripts/desktop-selftest.mjs [--exe <neoluna-desktop.exe>]
//
// The shell runs its own `--selftest` sequence and prints a JSON report; the one
// thing it cannot do from inside is take the console server away, so it says so
// on stdout and this script does that. Build the shell first (`cd desktop &&
// pnpm desktop`), or name another build with --exe.

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
const built = ['release', 'debug'].map(kind => join(root, 'desktop/src-tauri/target', kind, 'neoluna-desktop.exe'))
  .find(file => existsSync(file));
const named = args.indexOf('--exe');
const exe = named >= 0 ? resolve(args[named + 1]) : built;
if (!exe || !existsSync(exe)) {
  console.error('Build the desktop shell first: cd desktop && pnpm desktop');
  process.exit(2);
}

const header = { 'X-NeoLuna-Console': '1' };
const pause = ms => new Promise(done => setTimeout(done, ms));

async function freePort() {
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(done => probe.close(done));
  return port;
}

async function answers(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/check`, { headers: header, signal: AbortSignal.timeout(700) });
    return res.ok && (await res.json()).state === 'unknown';
  } catch { return false; }
}

async function waitFor(condition, limitMs, stepMs = 250) {
  const until = Date.now() + limitMs;
  while (Date.now() < until) {
    if (await condition()) return true;
    await pause(stepMs);
  }
  return condition();
}

// The fixture: a directory that holds "the project" as far as the shell can
// tell, a front-end build in the exact shape the console server exposes, and a
// configuration that points at an empty data directory.
// Under the project's data, not the system temp directory: a guarded machine can
// refuse an unknown program (which a fresh build is) a write under the user's
// profile, and the shell then cannot even start there.
const dir = mkdtempSync(join(root, 'data', 'desktop-selftest-'));
const home = join(dir, 'home'), data = join(home, 'data'), ui = join(dir, 'ui');
for (const sub of ['scripts', 'data']) mkdirSync(join(home, sub), { recursive: true });
mkdirSync(join(ui, 'assets'), { recursive: true });
writeFileSync(join(home, 'package.json'), '{"name":"neoluna-desktop-selftest","private":true,"type":"module"}');
// The server also reports what it served and with which Fetch-Metadata headers,
// which is how the run shows that the embedded page really loaded and that the
// window's own navigation passed the server's cross-site refusal.
writeFileSync(join(home, 'scripts/console.js'), [
  '// Selftest fixture: the real console server, bound to the fixture\'s front-end build.',
  "import http from 'node:http';",
  "import { fileURLToPath } from 'node:url';",
  'const serve = http.Server.prototype.emit;',
  'http.Server.prototype.emit = function (event, ...rest) {',
  "  if (event === 'request') {",
  '    const [request, response] = rest;',
  "    const headers = { site: request.headers['sec-fetch-site'] ?? '-', mode: request.headers['sec-fetch-mode'] ?? '-', origin: request.headers.origin ?? '-' };",
  "    response.on('finish', () => process.stderr.write(`served ${request.method} ${request.url} ${response.statusCode} site=${headers.site} mode=${headers.mode} origin=${headers.origin}\\n`));",
  '  }',
  '  return serve.call(this, event, ...rest);',
  '};',
  `const real = new URL(${JSON.stringify(pathToFileURL(join(root, 'scripts/console.js')).href)});`,
  'process.argv[1] = fileURLToPath(real);',
  // The front-end directory is given here: the shell does not pass one.
  `process.argv.push('--ui-dir', ${JSON.stringify(ui)});`,
  'await import(real.href);',
  '',
].join('\n'));
for (const file of ['index.html', 'assets/app.js', 'assets/index.css', 'logo.png', 'favicon.svg', 'LICENSE.txt'])
  writeFileSync(join(ui, file), 'fixture: ' + file);
const config = join(home, 'config.json');
writeFileSync(config, JSON.stringify({ backend: 'acidify', account: '10001', dataDir: data }));

const port = await freePort();
let output = '', errors = '', dropped = false, fixtureExit;
// Every response the fixture server sent, as its "served" lines report them.
const served = [];
const note = chunk => {
  const text = chunk.toString();
  for (const line of text.split('\n').filter(line => line.startsWith('served '))) served.push(line.trim());
  errors += '[fixture] ' + text;
};
// With the fixture configuration: without one the server would pick a real account's.
const fixture = spawn(process.execPath, [join(home, 'scripts/console.js'), '--port', String(port), '--config', config], { cwd: home, stdio: ['ignore', 'pipe', 'pipe'] });
fixture.stdout.on('data', note);
fixture.stderr.on('data', note);
fixture.on('exit', code => { fixtureExit = code; });

let code, failed = false;
try {
  if (!await waitFor(() => answers(port), 15000)) throw new Error(`the fixture console server did not come up on ${port}\n${errors}`);
  console.log(`Selftest against ${exe} on port ${port}`);
  const shell = spawn(exe, ['--selftest', '--port', String(port), '--home', home, '--config', config, '--node', process.execPath, '--qr-dir', data],
    { cwd: home, stdio: ['ignore', 'pipe', 'pipe'] });
  let pending = '';
  shell.stdout.on('data', chunk => {
    output += chunk; pending += chunk;
    let end;
    while ((end = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, end).trim(); pending = pending.slice(end + 1);
      // The one step the shell cannot do itself: the server it did not start goes away.
      if (line === 'selftest: drop the server' && !dropped) { dropped = true; fixture.kill(); }
    }
  });
  shell.stderr.on('data', chunk => { errors += chunk; });
  const timer = setTimeout(() => shell.kill(), 150000);
  [code] = await once(shell, 'exit');
  clearTimeout(timer);
  output += pending;
} catch (error) {
  failed = true; code = code ?? 1; errors += String(error.message ?? error) + '\n';
} finally {
  if (fixtureExit === undefined) fixture.kill();
}

// The report is the last JSON object the shell printed.
const start = output.lastIndexOf('\n{');
const report = start >= 0 ? JSON.parse(output.slice(start + 1)) : null;
const leftBehind = report ? !await waitFor(async () => !(await answers(port)), 4000) : false;
if (report) {
  for (const [name, passed] of Object.entries(report.checks))
    console.log(`${passed ? 'ok  ' : 'FAIL'} ${name} (${report.ms[name] ?? '?'} ms)`);
  for (const name of report.failed ?? []) console.log(`FAIL ${name}`);
  // What the embedded window actually fetched: this script itself only ever asks for /api/check.
  const page = served.find(line => /^served GET \/ \d+/.test(line));
  const assets = ['/', '/assets/app.js', '/assets/index.css']
    .map(path => served.find(line => line.startsWith(`served GET ${path} `))?.match(/^served GET \S+ (\d+)/)?.[1]);
  console.log(`page ${page ? `GET ${page.slice('served GET '.length)}` : 'was never requested'}; assets ${assets.join('/')}`);
  if (page?.includes(' 200 ')) console.log('ok   console page loaded in the embedded window');
  else { console.log('FAIL console page loaded in the embedded window'); code = 1; }
} else console.log('No report was printed.\n' + errors.slice(-2000));
if (leftBehind) console.log('FAIL the console server the shell started is still on the port');
console.log(leftBehind ? `The fixture directory was kept because a process still uses it: ${dir}` : '');
// The WebView2 processes outlive the shell for a moment and still hold their files.
if (!leftBehind) rmSync(dir, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
const ok = !failed && code === 0 && !!report?.ok && !leftBehind;
console.log(ok ? 'Desktop selftest passed.' : 'Desktop selftest FAILED.');
process.exit(ok ? 0 : 1);
