import { parseArgs } from 'node:util';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseHistory, summarizeHistory } from '../src/offline-history.js';

// Reads the account's own diagnostic files and prints a bounded, secret-free
// summary. It never contacts QQ, the signer, or the gateway.
const { values } = parseArgs({ options: {
  data: { type: 'string', default: 'data' },
  json: { type: 'boolean', default: false }
} });

const directory = resolve(values.data);
const read = name => {
  const path = resolve(directory, name);
  if (!existsSync(path)) return null;
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch { return { invalid: true }; }
};

const offline = read('last-offline.json'), health = read('session-health.json');
const historyPath = resolve(directory, 'offline-history.jsonl');
const history = existsSync(historyPath)
  ? summarizeHistory(parseHistory(readFileSync(historyPath, 'utf8'))) : null;
if (!offline && !health) {
  console.error(`No session diagnostics under ${directory}. Start the gateway once with a live backend.`);
  process.exitCode = 1;
} else {
  const snapshot = offline?.session_health ?? health;
  const offlineMs = Number.isFinite(offline?.time) ? offline.time * 1000 : null;
  const endMs = Number.isFinite(snapshot?.time) ? snapshot.time : offlineMs;
  const online = Number.isFinite(snapshot?.online_since) && Number.isFinite(endMs) ? Math.max(0, endMs - snapshot.online_since) : null;
  const ticket = Number.isFinite(snapshot?.credential_issued_at) && Number.isFinite(endMs)
    ? Math.max(0, endMs - snapshot.credential_issued_at) : null;
  const risk = snapshot?.risk ?? null, transport = snapshot?.transport ?? null, renewal = snapshot?.renewal ?? null;
  const minutes = ms => ms === null ? 'unknown' : `${Math.floor(ms / 60000)}m ${Math.round(ms % 60000 / 1000)}s`;
  const iso = ms => Number.isFinite(ms) ? new Date(ms).toISOString() : 'unknown';

  const report = {
    data_dir: directory,
    last_offline: offline ? { at: iso(offlineMs), category: offline.category ?? null, reason: offline.reason ?? null } : null,
    session: snapshot ? { time: iso(endMs), online_for: minutes(online), ticket_age: minutes(ticket),
      online_since: iso(snapshot.online_since ?? NaN), credential_issued_at: iso(snapshot.credential_issued_at ?? NaN) } : null,
    renewal: renewal ? { enabled: renewal.enabled, phase: renewal.phase, successes: renewal.successes } : null,
    transport: transport ? { retries: transport.retries, heartbeat_failures: transport.heartbeat_failures,
      last_event: transport.last_event ? { code: transport.last_event.code, server_code: transport.last_event.server_code ?? null,
        at: iso(transport.last_event.time) } : null } : null,
    risk: risk ? { enabled: risk.enabled, counts: risk.counts, blocked: risk.blocked,
      sends_last_hour: risk.sends_last_hour, cycle_due: risk.cycle_due, active_now: risk.active_now,
      policy: risk.policy } : null,
    history,
    notes: []
  };

  if (offline?.invalid || health?.invalid) report.notes.push('One diagnostic file is not valid JSON; delete it after inspecting it by hand.');
  if (offline?.category === 'KICKED_VERIFICATION_REQUIRED')
    report.notes.push('Server asked for verification: complete it on the phone, wait for the offline cooldown, then start once. Do not retry in a loop.');
  if (offline?.category === 'KICKED_SESSION_EXPIRED')
    report.notes.push('Server considered the session expired. Compare the phone notification time; do not assume the cause without it.');
  if (risk && risk.policy?.activeHours === null)
    report.notes.push('No active-hours window is configured. Limiting mutations to daytime hours is the strongest local behavioural lever.');
  if (risk && risk.counts?.message > 0)
    report.notes.push(`This session sent ${risk.counts.message} messages. If the offline time is close to a burst, lower messagesPerHour or enable activeHours.`);
  if (risk && risk.counts?.sensitive > 0)
    report.notes.push('Sensitive actions were executed. They are the most visible surface for a session that claims to be a desktop client.');
  if (transport?.heartbeat_failures > 0) report.notes.push('Heartbeat failures were observed; a transport problem can precede a kick.');
  if (history && history.verdict !== 'insufficient_data') report.notes.push(`History verdict: ${history.verdict} — ${history.reading}`);
  if (history && history.verification_prompts > 0) report.notes.push(`${history.verification_prompts} of ${history.kicked} kicks carried a verification prompt; treat that as a server-side challenge, not a bug.`);
  if (!report.notes.length) report.notes.push('No local signal stands out. Collect the next incident before changing thresholds.');

  if (values.json) console.log(JSON.stringify(report, null, 2));
  else {
    console.log(`Account diagnostics  ${directory}`);
    if (report.last_offline) console.log(`Last offline        ${report.last_offline.at}  ${report.last_offline.category ?? 'unknown'}`);
    if (report.last_offline?.reason) console.log(`Server text         ${report.last_offline.reason}`);
    if (report.session) console.log(`Session             online ${report.session.online_for}, ticket age ${report.session.ticket_age}`);
    if (report.transport) console.log(`Transport           retries ${report.transport.retries}, heartbeat failures ${report.transport.heartbeat_failures}`
      + (report.transport.last_event ? `, last ${report.transport.last_event.code}${report.transport.last_event.server_code === null ? '' : `(${report.transport.last_event.server_code})`}` : ''));
    if (report.risk) console.log(`Local risk budget   read ${report.risk.counts.read}, message ${report.risk.counts.message}, management ${report.risk.counts.management}, `
      + `sensitive ${report.risk.counts.sensitive}, blocked ${report.risk.blocked}`);
    if (history) {
      const median = history.duration.median === null ? 'unknown' : `${Math.floor(history.duration.median / 60000)}m`;
      console.log(`History             ${history.sessions} session(s), ${history.kicked} kicked, ${history.planned_stops} planned stop(s), `
        + `median kicked session ${median}, spread ${history.duration.spread ?? 'unknown'}, verdict ${history.verdict}`);
    }
    console.log('Notes');
    for (const note of report.notes) console.log(`- ${note}`);
  }
  if (offline?.invalid || health?.invalid) process.exitCode = 1;
}
