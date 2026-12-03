// One JSONL line per session end, written by the protocol worker. It exists so
// that "kicked after ~2.5h" can be checked against a distribution instead of a
// single remembered incident: a fixed boundary and a risk score look completely
// different once there are five or more samples.
const kicked = category => typeof category === 'string' && category.startsWith('KICKED');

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
    categories, duration, ticket,
    verification_prompts: kickedRows.filter(record => record.category === 'KICKED_VERIFICATION_REQUIRED').length,
    verdict,
    reading: verdict === 'fixed_boundary' ? '在线时长高度集中在同一量级：更像票据/定时边界，优先查续期链路。'
      : verdict === 'variable' ? '在线时长离散度大：更像评分判定，优先收窄行为面与在线时段。'
        : verdict === 'mixed' ? '介于两者之间：再攒几次下线再判断，不要先改参数。'
          : '样本不足 3 次被踢，不下结论。'
  };
}
