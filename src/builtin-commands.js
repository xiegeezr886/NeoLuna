import { isObject, safeNumber } from './util.js';

// A gateway-level diagnostic the operator can type in QQ without touching the
// application behind it. Deliberately narrow: the whole message must be exactly
// the trigger, so ordinary chat that happens to contain it is never swallowed.
// A per-conversation reply cooldown exists only when configured (default 0):
// like every other local send restriction, it was switched off on 2026-12-05.
export const commandDefaults = Object.freeze({ enabled: true, statusTrigger: '#nl', cooldownMs: 0, swallow: true });

export function commandPolicy(input = {}) {
  if (!isObject(input) || Object.keys(input).some(key => !Object.hasOwn(commandDefaults, key)))
    throw new Error('acidify.commands contains an unknown option or is not an object');
  const policy = { ...commandDefaults, ...input };
  if (typeof policy.enabled !== 'boolean') throw new Error('commands.enabled must be boolean');
  if (typeof policy.statusTrigger !== 'string') throw new Error('commands.statusTrigger must be a short single-token string');
  const trigger = policy.statusTrigger.trim();
  if (!trigger || trigger.length > 32 || /\s/.test(trigger))
    throw new Error('commands.statusTrigger must be a short single-token string');
  policy.statusTrigger = trigger;
  policy.cooldownMs = safeNumber(policy.cooldownMs, 'commands.cooldownMs', 0);
  if (policy.cooldownMs > 600000) throw new Error('commands.cooldownMs is too large');
  if (typeof policy.swallow !== 'boolean') throw new Error('commands.swallow must be boolean');
  return policy;
}

// Returns the message as plain text only when every segment is text; anything
// with an image, mention or reply is not a command and must stay on the normal
// forwarding path.
export function commandText(segments) {
  if (!Array.isArray(segments) || segments.length === 0) return null;
  let text = '';
  for (const segment of segments) {
    if (!isObject(segment) || segment.type !== 'text' || typeof segment.data?.text !== 'string') return null;
    text += segment.data.text;
  }
  return text.trim();
}

export function isStatusCommand(segments, policy) {
  if (!policy?.enabled) return false;
  const text = commandText(segments);
  if (text === null) return false;
  // Case-insensitive like SnowLuma's #sl: a phone keyboard's autocapitalisation
  // must not turn a diagnostic into a silent no-op.
  return text.toLowerCase() === policy.statusTrigger.toLowerCase();
}

// Per-conversation reply cooldown. State lives with the caller so the policy
// object stays immutable; the map is bounded because conversations are few.
export function allowedByCooldown(state, key, policy, time) {
  const last = state.get(key);
  if (last !== undefined && time - last < policy.cooldownMs) return false;
  state.set(key, time);
  if (state.size > 512) state.delete(state.keys().next().value);
  return true;
}

const two = value => String(value).padStart(2, '0');

// Three resolutions, one trailing unit each:
//   under an hour  -> minutes + seconds
//   under a day    -> hours + minutes
//   a day or more  -> days + hours
function formatDuration(totalSeconds) {
  if (totalSeconds < 3600) return `${Math.floor(totalSeconds / 60)} 分钟 ${two(totalSeconds % 60)} 秒`;
  if (totalSeconds < 86400) return `${Math.floor(totalSeconds / 3600)} 小时 ${two(Math.floor(totalSeconds % 3600 / 60))} 分钟`;
  return `${Math.floor(totalSeconds / 86400)} 天 ${two(Math.floor(totalSeconds % 86400 / 3600))} 小时`;
}

export function statusReport({ version, platform, uptimeMs }) {
  const total = Math.max(0, Math.floor((Number.isFinite(uptimeMs) ? uptimeMs : 0) / 1000));
  return [
    'Neoluna 状态',
    `版本: ${version}`,
    `平台: ${platform}`,
    `运行时长: ${formatDuration(total)}`
  ].join('\n');
}
