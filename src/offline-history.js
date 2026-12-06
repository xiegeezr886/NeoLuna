// One JSONL line per session end, written by the protocol worker. It exists so
// that "kicked after ~2.5h" can be checked against a distribution instead of a
// single remembered incident: a fixed boundary and a risk score look completely
// different once there are five or more samples.
import { kicksByScope } from './signing-scope.js';
const kicked = category => typeof category === 'string' && category.startsWith('KICKED');
// A challenge that ran out of time (or budget) ends the session too, but it is
// not a kick: the server asked and nothing answered. Keeping them apart is what
// lets the duration verdict stay about server behaviour.
const verification = category => typeof category === 'string' && category.startsWith('SESSION_VERIFICATION');
// The server ending a session says the ticket did not survive past that age, so
// long as it is the ticket the session logged in with: the interval is measured
// from login, and a ticket issued by a renewal starts its age again. A kick after
// a successful renewal would otherwise read as a boundary at "minutes since the
// last renewal". The same is not a lifetime boundary when the ticket was still
// good (a planned stop, a local failure), when another device displaced this one
// or the user signed it out (a decision), or when the session never got going:
// account safety already reads one shorter than its short-session line as a
// refusal rather than an expiry.
const lifetimeBoundary = (record, minOnlineMs) => {
  const category = record?.category;
  if (typeof category !== 'string' || category === 'KICKED_OTHER_DEVICE' || category === 'KICKED_SELF_INITIATED') return false;
  if (!/^(KICKED|SESSION_VERIFICATION)/.test(category) && category !== 'SESSION_RENEWAL_REJECTED') return false;
  const online = record.online_ms, age = record.credential_age_ms;
  if (!Number.isFinite(online) || !Number.isFinite(age) || age < online - 60000) return false;
  return online >= minOnlineMs && age > 300000;
};

// The shortest ticket age at which the server has ended one of this account's
// sessions, or null when nothing can be said yet. Renewal uses it to move inside
// the observed boundary instead of aiming at the configured interval. Only
// server-ended sessions on their login ticket qualify: taking the minimum over
// every row would let two ordinary restarts pull renewal down to the length of a
// coffee break. Two samples are required because one kick is an incident, not a
// boundary.
export function ticketLifetimeHint(records, { minOnlineMs = 600000 } = {}) {
  const ages = records.filter(record => lifetimeBoundary(record, minOnlineMs)).map(record => record.credential_age_ms);
  return ages.length >= 2 ? Math.min(...ages) : null;
}

export function parseHistory(text) {
  const records = [];
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line);
      if (record && typeof record === 'object' && Number.isFinite(record.time)) records.push(record);
    } catch { /* A truncated last line is expected after a hard kill. */ }
  }
  return records;
}

// The aggregate hides which sessions produced it. A median over fourteen ends is
// only checkable if every row can be read back, and the row that decides the
// reading is usually one specific session. `time` is written in seconds, so a
// row that already carries milliseconds is normalised here instead of being
// printed as year 58897.
export function sessionLedger(records, { limit = 500 } = {}) {
  return records.slice(-limit).map(record => ({
    at: record.time > 1e11 ? record.time : record.time * 1000,
    category: record.category ?? 'UNKNOWN',
    online_ms: Number.isFinite(record.online_ms) ? record.online_ms : null,
    credential_age_ms: Number.isFinite(record.credential_age_ms) ? record.credential_age_ms : null,
    push_state: record.push_state ?? null
  }));
}

const stats = values => {
  if (!values.length) return { count: 0, median: null, mean: null, min: null, max: null, spread: null };
  const sorted = [...values].sort((a, b) => a - b);
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
  return { count: values.length, median: sorted[Math.floor(sorted.length / 2)], mean: Math.round(mean),
    min: sorted[0], max: sorted.at(-1), spread: mean ? Number((Math.sqrt(variance) / mean).toFixed(3)) : null };
};

// `spread` is the coefficient of variation. A tight cluster means a clock; a
// wide one means a judgement call. The cut-offs are NeoLuna's own reading aid,
// not something Tencent documents.
export function summarizeHistory(records, { limit = 500 } = {}) {
  const rows = records.slice(-limit);
  const kickedRows = rows.filter(record => kicked(record.category));
  const planned = rows.filter(record => record.category === 'PLANNED_STOP');
  const durations = kickedRows.map(record => record.online_ms).filter(Number.isFinite);
  const ticketAges = kickedRows.map(record => record.credential_age_ms).filter(Number.isFinite);
  const categories = {};
  for (const record of rows) categories[record.category ?? 'UNKNOWN'] = (categories[record.category ?? 'UNKNOWN'] ?? 0) + 1;
  const duration = stats(durations), ticket = stats(ticketAges);
  const verdict = durations.length < 3 ? 'insufficient_data'
    : duration.spread !== null && duration.spread <= 0.15 ? 'fixed_boundary'
      : duration.spread !== null && duration.spread >= 0.35 ? 'variable'
        : 'mixed';
  return {
    sessions: rows.length, kicked: kickedRows.length, planned_stops: planned.length,
    categories, duration, ticket, lifetime_hint: ticketLifetimeHint(rows),
    // Kicks split by the signing rule that produced them: a scope change is only
    // readable if the two halves stay apart.
    by_scope: kicksByScope(rows),
    verification_prompts: kickedRows.filter(record => record.category === 'KICKED_VERIFICATION_REQUIRED').length,
    verification_failures: rows.filter(record => verification(record.category)).length,
    verdict,
    reading: verdict === 'fixed_boundary' ? '在线时长高度集中在同一量级：更像票据/定时边界，优先查续期链路。'
      : verdict === 'variable' ? '在线时长离散度大：更像评分判定，优先收窄行为面与在线时段。'
        : verdict === 'mixed' ? '介于两者之间：再攒几次下线再判断，不要先改参数。'
          : '样本不足 3 次被踢，不下结论。'
  };
}
