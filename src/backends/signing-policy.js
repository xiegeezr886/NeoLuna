import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import policy from './signing-policy.json' with { type: 'json' };

const union = new Set([...policy.linux, ...policy.mac]);
const platformLists = new Map([['linux', new Set(policy.linux)], ['mac', new Set(policy.mac)]]);
const requiredFor = platform => platformLists.get(platform) ?? union;
// Derived from AppInfo; never accepted as a user-supplied signer configuration key.
export function signingPlatform(appInfo) {
  const os = typeof appInfo.Os === 'string' ? appInfo.Os.toLowerCase() : '';
  return os === 'linux' ? 'linux' : ['mac', 'macos'].includes(os) ? 'mac' : 'unclassified';
}
export const validCommand = value => typeof value === 'string' && /^[A-Za-z0-9_.-]{1,256}$/.test(value);
export const isProtectedCommand = (command, platform) => requiredFor(platform).has(command);
export function signingPolicyReport(unsignedCommands = [], platform = 'unclassified', details = {}) {
  return { core_version: policy.coreVersion, source_commit: policy.sourceCommit,
    platform, protected_commands: requiredFor(platform).size, known_required_commands: union.size,
    unsigned_profile: details.unsignedProfile ?? null,
    explicit_unsigned_commands: details.configuredUnsignedCount ?? unsignedCommands.length,
    profile_unsigned_commands: details.profileUnsignedCount ?? 0,
    effective_unsigned_commands: unsignedCommands.length,
    unknown_command_behavior: 'SIGNATURE_REQUIRED' };
}

export function verifySigningPolicy() {
  const artifact = readFileSync(new URL(import.meta.resolve('@acidify/core')));
  if (createHash('sha256').update(artifact).digest('hex') !== policy.artifactSha256)
    throw new Error('Installed Acidify artifact does not match the audited signing policy');
  // Check embedded lists as well as the fingerprint, so policy edits cannot drift silently.
  for (const name of ['linux', 'mac']) {
    const block = artifact.toString().match(new RegExp(name + 'CommandWhitelist = setOf_0\\(\\[([\\s\\S]*?)\\]\\)'))?.[1];
    if (!block) throw new Error('Installed signing command list is unavailable');
    const commands = JSON.parse('[' + block.replace(/,\s*$/, '') + ']');
    if (JSON.stringify(commands) !== JSON.stringify(policy[name])) throw new Error('Audited signing command list differs from installed Acidify');
  }
  return signingPolicyReport();
}
