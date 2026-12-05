import { readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { decimal, safeNumber, isObject } from './util.js';
import { isProtectedCommand, validCommand, signingPlatform, SIGN_SCOPES, officialListCovers, OFFICIAL_LIST_PROTOCOL } from './backends/signing-policy.js';
import { resolveUnsignedProfile } from './backends/unsigned-profiles.js';
import { safetyPolicy } from './account-safety.js';
import { riskPolicy } from './risk-control.js';
import { readCachePolicy } from './read-cache.js';
import { readBudgetPolicy } from './read-budget.js';
import { deviceNamePolicy } from './device-name.js';
import { commandPolicy } from './builtin-commands.js';
import { renewalPolicy } from './session-renewal.js';
import { verificationPolicy } from './verification-lane.js';
import { qrAlertPolicy } from './qr-alert.js';

// Loopback and the RFC1918 ranges are the operator's own network: a WSL2 host
// address, a LAN signer, a home router. Demanding TLS there protects nothing and
// blocks the arrangement this project documents (worker in WSL, application on the
// host), so plain ws/http stays allowed on those addresses. Anything routable
// publicly still has to be wss/https.
function ownNetwork(hostname) {
  if (['127.0.0.1', '[::1]', 'localhost', '::1'].includes(hostname)) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (!m) return false;
  const octets = m.slice(1, 5).map(Number);
  if (octets.some(n => n > 255)) return false;
  const [a, b] = octets;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

export function endpoint(value, protocols) {
  if (typeof value !== 'string' || /[\x00-\x20]/.test(value)) throw new Error('Endpoint must be a URL without whitespace');
  let url;
  try { url = new URL(value); } catch { throw new Error('Invalid endpoint URL'); }
  if (!protocols.includes(url.protocol) || url.username || url.password || url.hash)
    throw new Error('Endpoint must have a supported protocol and no embedded credentials or fragment');
  // A DNS name is never treated as local: it can resolve anywhere, so it keeps the
  // TLS requirement that a literal private address can safely drop.
  if (!ownNetwork(url.hostname) && ['ws:', 'http:'].includes(url.protocol)) throw new Error('Remote endpoints require TLS');
  return url.toString();
}

function keys(object, allowed, name) {
  if (!isObject(object)) throw new Error(`${name} must be an object`);
  if (Object.keys(object).some(key => !allowed.includes(key))) throw new Error(`${name} contains an unknown option`);
}
function readJson(path, name) {
  const raw = readFileSync(path, 'utf8');
  try { return JSON.parse(raw); } catch { throw new Error(`${name} is not valid JSON`); }
}
function token(envName, fallback) {
  if (envName !== undefined && (typeof envName !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(envName)))
    throw new Error('Token environment variable name is invalid');
  const value = (envName ? process.env[envName] : undefined) || fallback;
  if (typeof value !== 'string' || !value || /[^\x21-\x7e]/.test(value)) throw new Error('Token must be set and contain only visible ASCII characters without spaces');
  return value;
}
function acidifyConfig(c, root) {
  keys(c, ['appInfoPath', 'signer', 'loginTimeoutMs', 'safety', 'sessionRenewal', 'risk', 'readCache', 'readBudget', 'commands', 'deviceName', 'verification', 'qrAlert', 'allowForeignPlatform'], 'acidify');
  c.safety = safetyPolicy(c.safety);
  if (c.allowForeignPlatform !== undefined && typeof c.allowForeignPlatform !== 'boolean')
    throw new Error('acidify.allowForeignPlatform must be boolean');
  // Off unless the configuration turns it on: no warm-up, send budget or
  // sensitive-action block stands between the operator and their account. The
  // worker still only enables it when a policy is supplied, so offline tests and
  // tools that build a backend directly keep their previous behaviour.
  c.risk = riskPolicy(c.risk ?? {});
  c.readCache = readCachePolicy(c.readCache);
  c.readBudget = readBudgetPolicy(c.readBudget);
  c.commands = commandPolicy(c.commands);
  c.sessionRenewal = renewalPolicy(c.sessionRenewal);
  c.verification = verificationPolicy(c.verification);
  // Same arrangement: only the CLI entry point acts on it, and only when the
  // configuration supplies it, so no test or tool that builds a backend opens
  // a window or makes a sound.
  c.qrAlert = qrAlertPolicy(c.qrAlert);
  keys(c.signer, ['url', 'format', 'protocolVersion', 'qua', 'unsignedCommands', 'unsignedProfile', 'signScope', 'timeoutMs', 'tokenEnv'], 'acidify.signer');
  if (typeof c.appInfoPath !== 'string' || !c.appInfoPath.trim()) throw new Error('appInfoPath is required');
  c.appInfoPath = resolve(root, c.appInfoPath);
  c.appInfo = readJson(c.appInfoPath, 'AppInfo');
  if (!isObject(c.appInfo)) throw new Error('AppInfo must be an object');
  // Resolved after AppInfo is known: the default name must not borrow the host
  // name when the declared client platform and this host disagree.
  c.deviceName = deviceNamePolicy(c.deviceName, { declared: c.appInfo.Os, host: process.platform });
  c.loginTimeoutMs = safeNumber(c.loginTimeoutMs ?? 180000, 'loginTimeoutMs', 1000);
  if (c.loginTimeoutMs > 900000) throw new Error('loginTimeoutMs must not exceed 900000');
  const s = c.signer;
  s.policyPlatform = signingPlatform(c.appInfo);
  s.url = endpoint(s.url, ['http:', 'https:']);
  if (!['legacy', 'signserver', 'lagrange-v2'].includes(s.format)) throw new Error('Unknown signer format');
  if (typeof s.protocolVersion !== 'string' || !s.protocolVersion || s.protocolVersion !== c.appInfo.CurrentVersion)
    throw new Error('Signer protocolVersion must equal AppInfo.CurrentVersion');
  if (s.format === 'lagrange-v2' && (typeof s.qua !== 'string' || !s.qua.trim())) throw new Error('Explicit signer qua is required');
  if (s.format === 'lagrange-v2') {
    const platform = new Map([['windows', 'WIN'], ['mac', 'MAC'], ['macos', 'MAC'], ['linux', 'LNX']]).get(c.appInfo.Os?.toLowerCase?.());
    if (!platform || s.qua !== `V1_${platform}_NQ_${s.protocolVersion.replaceAll('-', '_')}_GW_B`)
      throw new Error('Signer qua must match the platform and version in AppInfo');
  }
  if (!Array.isArray(s.unsignedCommands) || s.unsignedCommands.some(x => !validCommand(x)) ||
    new Set(s.unsignedCommands).size !== s.unsignedCommands.length)
    throw new Error('unsignedCommands must be a unique explicit list of exact commands (empty is allowed)');
  if (s.unsignedCommands.some(command => isProtectedCommand(command, s.policyPlatform))) throw new Error('Commands required by the pinned signing policy cannot be configured as unsigned');
  const profileCommands = resolveUnsignedProfile(s.unsignedProfile, c.appInfo);
  s.configuredUnsignedCount = s.unsignedCommands.length;
  s.profileUnsignedCount = profileCommands.length;
  s.unsignedCommands = [...new Set([...s.unsignedCommands, ...profileCommands])].sort();
  // Off by default: signing everything unknown is the behaviour the account has
  // been running with. The scoped form changes what goes on the wire for every
  // command outside the official engine's lists, so it is an explicit choice,
  // and only for the one build whose lists are pinned.
  s.signScope = s.signScope ?? 'ALL_COMMANDS';
  if (!SIGN_SCOPES.includes(s.signScope)) throw new Error('Unknown signer signScope');
  if (s.signScope === 'OFFICIAL_ENGINE_LIST' && !officialListCovers(s.protocolVersion))
    throw new Error(`signScope OFFICIAL_ENGINE_LIST requires protocolVersion ${OFFICIAL_LIST_PROTOCOL}, the only build with a pinned official engine list`);
  s.timeoutMs = safeNumber(s.timeoutMs ?? 5000, 'signer timeout', 1);
  if (s.timeoutMs > 60000) throw new Error('Signer timeout must not exceed 60000');
  s.token = s.tokenEnv !== undefined ? token(s.tokenEnv) : undefined;
  return c;
}

// Standalone signer diagnostics require no OneBot token, QQ account or runtime directory.
export function loadSignerConfig(path) {
  const file = resolve(path);
  return acidifyConfig(readJson(file, 'Signer configuration'), dirname(file));
}

export function loadConfig(path, live = false) {
  const file = resolve(path), root = dirname(file);
  const c = readJson(file, 'Configuration');
  if (c?.backend !== 'acidify') throw new Error('Only backend: acidify is supported');
  keys(c, ['backend', 'account', 'dataDir', 'reverseWs', 'acidify', 'scripts'], 'Configuration');
  c.scripts ??= [];
  if (!Array.isArray(c.scripts) || c.scripts.length > 8 || c.scripts.some(x => typeof x !== 'string' || !/\.(?:mjs|js)$/.test(x))) throw new Error('scripts must list at most 8 explicit local JS module paths');
  c.scripts = c.scripts.map(x => resolve(root, x));
  if (new Set(c.scripts).size !== c.scripts.length || c.scripts.some(x => !statSync(x).isFile())) throw new Error('Script files must exist and be unique');
  c.account = decimal(c.account, 'account'); safeNumber(c.account, 'account', 1);
  if (c.dataDir !== undefined && (typeof c.dataDir !== 'string' || !c.dataDir.trim())) throw new Error('dataDir must be a nonempty path');
  c.dataDir = resolve(root, c.dataDir ?? 'data');
  keys(c.reverseWs, ['url', 'tokenEnv', 'token', 'heartbeatMs', 'reconnectMs'], 'reverseWs');
  c.reverseWs.url = endpoint(c.reverseWs.url, ['ws:', 'wss:']);
  c.reverseWs.token = token(c.reverseWs.tokenEnv);
  for (const [key, fallback] of [['heartbeatMs', 15000], ['reconnectMs', 3000]]) {
    c.reverseWs[key] = safeNumber(c.reverseWs[key] ?? fallback, key, 10);
    if (c.reverseWs[key] > 3600000) throw new Error(`${key} is too large`);
  }
  if (!live) throw new Error('Live QQ networking requires the explicit --live CLI flag');
  c.acidify = acidifyConfig(c.acidify, root);
  return c;
}
