import { DatabaseSync } from 'node:sqlite';
import { openSync, closeSync, readSync, fstatSync, statSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { version } from './version.js';
import { operations } from './operations.js';

export function sourceConfig(root, file) {
  if (!file) {
    const locals = readdirSync(root).filter(n => /^config\.\d+\.local\.json$/.test(n));
    if (existsSync(join(root, 'config.local.json'))) file = 'config.local.json';
    else if (locals.length === 1) file = locals[0];
    else if (locals.length > 1) throw Error('Multiple accounts; pass --config <file>');
    else throw Error('No Acidify configuration found; pass --config <file>');
  }
  const path = resolve(root, file);
  const c = JSON.parse(readFileSync(path, 'utf8'));
  if (c.backend !== 'acidify' || !/^\d{1,20}$/.test(String(c.account)) ||
    (c.dataDir !== undefined && (typeof c.dataDir !== 'string' || !c.dataDir.trim()))) throw Error('Invalid console config');
  let localWsPort=null;
  try { const u=new URL(c.reverseWs?.url); if (['ws:','wss:'].includes(u.protocol)&&u.hostname==='127.0.0.1'&&!u.username&&!u.password) localWsPort=Number(u.port||(u.protocol==='wss:'?443:80)); } catch {}
  return { dir: resolve(dirname(path), c.dataDir ?? 'data'), account: String(c.account), backend: c.backend, localWsPort,
    heartbeat: Math.min(120000, Math.max(1000, Number(c.reverseWs?.heartbeatMs) || 15000)) };
}

// Read only the bounded tail, including PowerShell's UTF-16 LE tee output.
// Only interpret fixed observer state records; never return log lines or error text.
function observerLog(source, now) {
  let fd;
  try {
    fd = openSync(join(source.dir, 'live-test.log'), 'r');
    const { size, mtimeMs } = fstatSync(fd), start = Math.floor(Math.max(0, size - 65536)/2)*2;
    const bom = Buffer.alloc(2); readSync(fd, bom, 0, 2, 0);
    const utf16 = bom[0] === 255 && bom[1] === 254;
    const buf = Buffer.alloc(Math.min(size - start, 65538)), n = readSync(fd, buf, 0, buf.length, start);
    const lines = buf.subarray(0,n).toString(utf16 ? 'utf16le':'utf8').replace(/^\uFEFF/, '').trimEnd().split(/\r?\n/);
    if (start) lines.shift();
    let state = 'unknown';
    for (let i = lines.length - 1; i >= 0; --i) {
      let e; try { e = JSON.parse(lines[i]); } catch { continue; }
      if (e?.type === 'disconnected' || e?.type === 'failure' || e?.type === 'backend_state' && e.state === 'offline') { state = 'offline'; break; }
      if (e?.type === 'status' && typeof e.online === 'boolean') {
        // Old status anywhere in a newly touched log cannot prove freshness.
        if (i === lines.length-1 && now >= mtimeMs-1000 && now-mtimeMs <= source.heartbeat*3+5000)
          state = e.online ? 'online' : 'offline';
        break;
      }
      if (e?.type === 'backend_state' && e.state === 'starting') break;
    }
    return { state, at: Math.floor(mtimeMs) };
  } catch { return { state: 'unknown', at: null }; }
  finally { if (fd !== undefined) closeSync(fd); }
}

// Liveness has two sources. The observer log above only exists while the live
// test runner is up; a real deployment runs `src/cli.js`, which writes no such
// log. The protocol worker rewrites traffic.json every ten seconds while a
// session is up, so its mtime is the heartbeat there. last-offline.json is
// written at the instant a session ends, which is what separates "still online"
// from "wrote its final snapshot and exited".
const trafficFreshMs = 30000;
export function observation(source, now) {
  const fromLog = observerLog(source, now);
  if (fromLog.state !== 'unknown') return fromLog;
  try {
    const { mtimeMs } = statSync(join(source.dir, 'traffic.json'));
    let offlineAt = 0;
    try { offlineAt = Number(JSON.parse(readFileSync(join(source.dir, 'last-offline.json'), 'utf8')).time) * 1000; }
    catch { /* no session has ended yet */ }
    const hasEnd = Number.isFinite(offlineAt) && offlineAt > 0;
    if (now - mtimeMs > trafficFreshMs) {
      // The worker stopped writing. If the recorded end is at or after that last
      // snapshot the session is over; otherwise we merely lost sight of it and
      // must not claim either state.
      return hasEnd && offlineAt >= mtimeMs - 1000
        ? { state: 'offline', at: Math.floor(offlineAt) }
        : { state: 'unknown', at: Math.floor(mtimeMs) };
    }
    const ended = hasEnd && Math.abs(mtimeMs - offlineAt) < 5000;
    return { state: ended ? 'offline' : 'online', at: Math.floor(mtimeMs) };
  } catch { return { state: 'unknown', at: null }; }
}

const hours = 24, hourMs = 3600000;
export function snapshot(source, now=Date.now()) {
  const current = Math.floor(now/hourMs);
  const out = { version, at: now, backend: source.backend, account: '•••• '+source.account.slice(-4), observation: observation(source, now),
    storage: 'missing', totals: null, buckets: [], events: [], maxEvents: 100 };
  const path = join(source.dir,'messages.sqlite');
  if (!existsSync(path)) return out;
  let db;
  try {
    db = new DatabaseSync(path, {readOnly:true});
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=250; BEGIN');
    const account = source.backend+':'+source.account;
    const all = (q,...p) => db.prepare(q).all(account,...p);
    const one = (q) => db.prepare(q).get(account);
    const volumes = all("SELECT CAST(json_extract(body,'$.time')/3600 AS INTEGER) h, COUNT(*) n FROM outbox WHERE account=? AND event_key LIKE 'message:%' AND json_extract(body,'$.time') BETWEEN ? AND ? GROUP BY h", (current-hours+1)*3600,Math.floor(now/1000));
    const buckets = Array.from({length:hours},(_,i)=>({ at:(current-hours+1+i)*hourMs, count:volumes.find(r=>r.h===current-hours+1+i)?.n ?? 0 }));
    const total = one("SELECT COUNT(CASE WHEN event_key LIKE 'message:%' THEN 1 END) received, COUNT(CASE WHEN sent=0 THEN 1 END) pending FROM outbox WHERE account=?");
    const { requests } = one("SELECT COUNT(*) requests FROM requests WHERE account=? AND state='pending'");
    const { actions } = one('SELECT COUNT(*) actions FROM actions WHERE account=?');
    const raw = all("SELECT id, event_key LIKE 'message:%' msg, json_extract(body,'$.time') t, json_extract(body,'$.post_type') kind, json_extract(body,'$.message_type') scene, json_extract(body,'$.message_id') mid, sent FROM outbox WHERE account=? ORDER BY id DESC LIMIT 100");
    const diag = all('SELECT id,time AS t FROM diagnostics WHERE account=? ORDER BY id DESC LIMIT 100');
    const events = [...raw.map(r=>({ key:'e'+r.id, time:r.t, type:r.msg ? 'message':r.kind==='notice'?'notice':r.kind==='request'?'request':'event',
      scene:r.msg && ['group','private'].includes(r.scene) ? r.scene:null, messageId:r.msg && Number.isSafeInteger(r.mid)?r.mid:null, written:!!r.sent })),
      ...diag.map(r=>({key:'d'+r.id,time:r.t,type:'diagnostic',scene:null,messageId:null,written:null}))];
    db.exec('COMMIT');
    return {...out,storage:'ready',totals:{...total,requests,actions},buckets,
      events:events.filter(e=>Number.isSafeInteger(e.time) && e.time>=0).sort((a,b)=>b.time-a.time).slice(0,out.maxEvents)};
  } catch { return {...out,storage:'unavailable'}; }
  finally { db?.close(); }
}

export function actionCatalog() {
  return Object.values(operations).map(o=>({name:o.name, mode:o.mutates?'write':'read',
    params:Object.entries(o.spec).map(([name,s])=>({name,required:typeof s==='function'||(!s.optional&&!Object.hasOwn(s,'value'))}))}));
}

// The QR a human has to scan. The worker writes login-qr.png while a QR exists
// and removes it on every way out of that state, so the file is the signal; the
// session snapshot says whether it is a device challenge and how long it can be
// answered. The desktop app polls this; the gateway asks `/api/desktop` first
// so that one QR never opens two windows.
export function qrState(source, now = Date.now()) {
  const absent = { present: false, since: null, challenge: false, deadline_at: null, image: null };
  let image;
  try {
    image = readFileSync(join(source.dir, 'login-qr.png'));
    if (!image.length) return absent;
  } catch { return absent; }
  let since = null;
  try { since = Math.floor(statSync(join(source.dir, 'login-qr.png')).mtimeMs); } catch { return absent; }
  let verification;
  try { verification = JSON.parse(readFileSync(join(source.dir, 'session-health.json'), 'utf8')).verification; } catch { /* no snapshot yet */ }
  const deadline = verification?.blocking === true && Number.isFinite(verification.deadline_at) ? verification.deadline_at : null;
  // A snapshot from an earlier run can still say "blocking"; its deadline cannot be in the future.
  const live = deadline !== null && deadline > now;
  return { present: true, since, challenge: live, deadline_at: live ? deadline : null,
    image: `data:image/png;base64,${image.toString('base64')}` };
}
