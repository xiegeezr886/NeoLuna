import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TrafficMeter, summarizeTraffic, trafficFamily, trafficThresholds } from '../src/traffic.js';
import { temporary } from './helpers.js';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const minute = 60000;

test('action names map to the families the report watches', () => {
  assert.equal(trafficFamily('get_group_member_info'), 'members');
  assert.equal(trafficFamily('members'), 'members');
  assert.equal(trafficFamily('get_stranger_info'), 'profile');
  assert.equal(trafficFamily('loginInfo'), 'profile');
  assert.equal(trafficFamily('get_group_list'), 'lists');
  assert.equal(trafficFamily('send_group_msg'), 'messages');
  assert.equal(trafficFamily('set_group_ban'), 'other');
});

test('the meter counts by action, by family and inside the last hour only', () => {
  let now = 1000;
  const meter = new TrafficMeter({ clock: () => now });
  meter.start(now);
  meter.record('get_group_member_info');
  meter.record('get_group_member_info');
  meter.record('send_group_msg');
  now += 2 * minute;
  meter.record('get_group_member_info');
  const snapshot = meter.snapshot(now);
  assert.equal(snapshot.total, 4);
  assert.deepEqual(snapshot.by_action, { get_group_member_info: 3, send_group_msg: 1 });
  assert.equal(snapshot.by_family.members, 3);
  assert.equal(snapshot.by_family.messages, 1);
  assert.equal(snapshot.last_hour.members, 3);
  assert.equal(snapshot.peak_per_minute.members.count, 2, 'two calls landed in the same minute');
  assert.equal(snapshot.online_ms, 2 * minute);
});

test('entries older than an hour leave the rolling window but stay in the totals', () => {
  let now = 0;
  const meter = new TrafficMeter({ clock: () => now });
  meter.start(now);
  meter.record('get_stranger_info');
  now += 61 * minute;
  meter.record('get_stranger_info');
  const snapshot = meter.snapshot(now);
  assert.equal(snapshot.total, 2);
  assert.equal(snapshot.last_hour.profile, 1, 'only the recent call is in the window');
});

test('summarize refuses to judge a session with almost no traffic', () => {
  const report = summarizeTraffic({ total: 3, online_ms: 5 * minute, by_family: { members: 3 }, last_hour: { members: 3 } });
  assert.equal(report.verdict, 'insufficient_data');
});

test('summarize flags a fan-out rate against the recorded ban magnitude', () => {
  const base = { total: 5000, online_ms: 60 * minute, by_family: { members: 1100, profile: 20 },
    last_hour: { members: 1100, profile: 20 },
    cache: { hits: 10, coalesced: 5, misses: 1085, failures: 0, entries: 120 } };
  const critical = summarizeTraffic(base);
  assert.equal(critical.verdict, 'fan_out_risk');
  assert.equal(critical.findings.find(f => f.family === 'members').level, 'critical');
  assert.equal(critical.per_hour.members, 1100);

  const moderate = summarizeTraffic({ ...base, by_family: { members: 400 }, last_hour: { members: 400 } });
  assert.equal(moderate.verdict, 'moderate');

  const quiet = summarizeTraffic({ ...base, by_family: { members: 40 }, last_hour: { members: 40 } });
  assert.equal(quiet.verdict, 'no_fan_out');
});

test('summarize reports how much of the repeat traffic the cache absorbed', () => {
  const report = summarizeTraffic({ total: 100, online_ms: 60 * minute, by_family: { members: 100 },
    last_hour: { members: 100 }, cache: { hits: 60, coalesced: 30, misses: 10, failures: 0, entries: 4 } });
  const cacheFinding = report.findings.find(f => f.family === 'cache');
  assert.equal(cacheFinding.merge_ratio, 0.9);
  assert.equal(report.verdict, 'no_fan_out');
});

test('the report script reads a snapshot and exits non-zero only on critical fan-out', t => {
  const dir = temporary(t);
  mkdirSync(join(dir, 'data'), { recursive: true });
  writeFileSync(join(dir, 'data', 'traffic.json'), JSON.stringify({ total: 2000, online_ms: 60 * minute,
    started_at: 0, now: minute, by_action: { get_group_member_info: 2000 }, by_family: { members: 2000 },
    last_hour: { members: 2000 }, peak_per_minute: { members: { count: 40, bucket: 0 } },
    cache: { enabled: true, hits: 0, coalesced: 0, misses: 2000, failures: 0, entries: 0 } }));
  const run = extra => spawnSync(process.execPath, [join(root, 'scripts', 'traffic-report.js'), '--data', join(dir, 'data'), ...extra],
    { cwd: root, encoding: 'utf8' });
  const critical = run(['--json']);
  assert.equal(critical.status, 1, critical.stderr);
  assert.equal(JSON.parse(critical.stdout).verdict, 'fan_out_risk');
  const relaxed = run(['--json', '--warn-per-hour', '5000', '--critical-per-hour', '6000']);
  assert.equal(relaxed.status, 0, relaxed.stderr);
  assert.equal(JSON.parse(relaxed.stdout).verdict, 'no_fan_out');
});

test('the report script says what is missing instead of inventing numbers', t => {
  const dir = temporary(t);
  const run = spawnSync(process.execPath, [join(root, 'scripts', 'traffic-report.js'), '--data', join(dir, 'empty')],
    { cwd: root, encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /No traffic snapshot/);
});

test('thresholds are documented as local guardrails, not server limits', () => {
  assert.equal(trafficThresholds.criticalPerHour, 1000);
  assert.equal(trafficThresholds.warnPerHour, 300);
});
