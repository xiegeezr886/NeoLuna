import { parseArgs } from 'node:util';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { summarizeTraffic, trafficThresholds } from '../src/traffic.js';

// Reads the account's own traffic snapshot. Never contacts QQ, the signer or the
// gateway: it answers one question — did this process emit more requests than a
// human-paced client would, and did the cache absorb the repeats.
const { values } = parseArgs({ options: {
  data: { type: 'string', default: 'data' },
  json: { type: 'boolean', default: false },
  'warn-per-hour': { type: 'string', default: '300' },
  'critical-per-hour': { type: 'string', default: '1000' }
} });

const directory = resolve(values.data);
const path = resolve(directory, 'traffic.json');
if (!existsSync(path)) {
  console.error(`No traffic snapshot under ${directory}. Run the gateway once with a live backend; it writes traffic.json after login.`);
  process.exitCode = 1;
} else {
  let snapshot;
  try { snapshot = JSON.parse(readFileSync(path, 'utf8')); }
  catch { console.error(`${path} is not valid JSON; delete it after inspecting it by hand.`); process.exitCode = 1; }
  if (snapshot) {
    const thresholds = { warnPerHour: Number(values['warn-per-hour']), criticalPerHour: Number(values['critical-per-hour']),
      minSamples: trafficThresholds.minSamples };
    const report = summarizeTraffic(snapshot, thresholds);
    if (values.json) console.log(JSON.stringify(report, null, 2));
    else {
      const hours = report.online_hours ?? 0;
      console.log(`Traffic             ${directory}  (online ${hours}h, ${report.total} requests)`);
      const rate = Object.entries(report.per_hour).filter(([, value]) => value !== null);
      if (rate.length) console.log(`Average per hour    ${rate.map(([family, value]) => `${family} ${value}`).join(', ')}`);
      const last = Object.entries(report.last_hour);
      if (last.length) console.log(`Last hour           ${last.map(([family, value]) => `${family} ${value}`).join(', ')}`);
      const peak = Object.entries(report.peak_per_minute);
      if (peak.length) console.log(`Peak per minute     ${peak.map(([family, value]) => `${family} ${value.count}`).join(', ')}`);
      if (report.cache) console.log(`Read cache          hits ${report.cache.hits}, coalesced ${report.cache.coalesced}, `
        + `misses ${report.cache.misses}, failures ${report.cache.failures}, entries ${report.cache.entries}`);
      console.log(`Verdict             ${report.verdict}`);
      for (const finding of report.findings) console.log(`- [${finding.level}] ${finding.message}`);
    }
    if (report.verdict === 'fan_out_risk') process.exitCode = 1;
  }
}
