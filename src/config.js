import { readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { decimal, safeNumber, isObject } from './util.js';
import { isProtectedCommand, validCommand, signingPlatform } from './backends/signing-policy.js';
import { resolveUnsignedProfile } from './backends/unsigned-profiles.js';
import { safetyPolicy } from './account-safety.js';
import { renewalPolicy } from './session-renewal.js';

export function endpoint(value, protocols) {
  if (typeof value !== 'string' || /[\x00-\x20]/.test(value)) throw new Error('Endpoint must be a URL without whitespace');
  let url;
  try { url = new URL(value); } catch { throw new Error('Invalid endpoint URL'); }
  if (!protocols.includes(url.protocol) || url.username || url.password || url.hash)
    throw new Error('Endpoint must have a supported protocol and no embedded credentials or fragment');
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  if (!local && ['ws:', 'http:'].includes(url.protocol)) throw new Error('Remote endpoints require TLS');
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
  keys(c, ['appInfoPath', 'signer', 'loginTimeoutMs', 'safety', 'sessionRenewal'], 'acidify');
  c.safety = safetyPolicy(c.safety);
  c.sessionRenewal = renewalPolicy(c.sessionRenewal);
  keys(c.signer, ['url', 'format', 'protocolVersion', 'qua', 'unsignedCommands', 'unsignedProfile', 'timeoutMs', 'tokenEnv'], 'acidify.signer');
  if (typeof c.appInfoPath !== 'string' || !c.appInfoPath.trim()) throw new Error('appInfoPath is required');
  c.appInfoPath = resolve(root, c.appInfoPath);
  c.appInfo = readJson(c.appInfoPath, 'AppInfo');
  if (!isObject(c.appInfo)) throw new Error('AppInfo must be an object');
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
  keys(c, ['backend', 'account', 'dataDir', 'reverseWs', 'acidify', 'scripts'], 'Configuration');
  c.scripts ??= [];
  if (!Array.isArray(c.scripts) || c.scripts.length > 8 || c.scripts.some(x => typeof x !== 'string' || !/\.(?:mjs|js)$/.test(x))) throw new Error('scripts must list at most 8 explicit local JS module paths');
  c.scripts = c.scripts.map(x => resolve(root, x));
  if (new Set(c.scripts).size !== c.scripts.length || c.scripts.some(x => !statSync(x).isFile())) throw new Error('Script files must exist and be unique');
  if (!['mock', 'acidify'].includes(c.backend)) throw new Error('backend must be mock or acidify');
  c.account = decimal(c.account, 'account'); safeNumber(c.account, 'account', 1);
  if (c.dataDir !== undefined && (typeof c.dataDir !== 'string' || !c.dataDir.trim())) throw new Error('dataDir must be a nonempty path');
  c.dataDir = resolve(root, c.dataDir ?? 'data');
  keys(c.reverseWs, ['url', 'tokenEnv', 'token', 'heartbeatMs', 'reconnectMs'], 'reverseWs');
  c.reverseWs.url = endpoint(c.reverseWs.url, ['ws:', 'wss:']);
  c.reverseWs.token = token(c.reverseWs.tokenEnv, c.backend === 'mock' ? c.reverseWs.token : undefined);
  for (const [key, fallback] of [['heartbeatMs', 15000], ['reconnectMs', 3000]]) {
    c.reverseWs[key] = safeNumber(c.reverseWs[key] ?? fallback, key, 10);
    if (c.reverseWs[key] > 3600000) throw new Error(`${key} is too large`);
  }
  if (c.backend === 'acidify') {
    if (!live) throw new Error('Live QQ networking requires the explicit --live CLI flag');
    c.acidify = acidifyConfig(c.acidify, root);
  }
  return c;
}
