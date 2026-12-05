import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import policy from './signing-policy.json' with { type: 'json' };
import official from './official-sign-list.json' with { type: 'json' };

const union = new Set([...policy.linux, ...policy.mac]);
const platformLists = new Map([['linux', new Set(policy.linux)], ['mac', new Set(policy.mac)]]);
const requiredFor = platform => platformLists.get(platform) ?? union;
const officialSigned = new Set(official.signed);
// Derived from AppInfo; never accepted as a user-supplied signer configuration key.
export function signingPlatform(appInfo) {
  const os = typeof appInfo.Os === 'string' ? appInfo.Os.toLowerCase() : '';
  return os === 'linux' ? 'linux' : ['mac', 'macos'].includes(os) ? 'mac' : 'unclassified';
}
export const validCommand = value => typeof value === 'string' && /^[A-Za-z0-9_.-]{1,256}$/.test(value);
export const isProtectedCommand = (command, platform) => requiredFor(platform).has(command);
export const SIGN_SCOPES = ['ALL_COMMANDS', 'OFFICIAL_ENGINE_LIST'];
export const OFFICIAL_LIST_PROTOCOL = official.protocolVersion;
// The official engine list is evidence for one exact build, nothing broader.
export const officialListCovers = protocolVersion => protocolVersion === official.protocolVersion;
export const officialListSigns = command => officialSigned.has(command);

// Round 4 showed the official engine signs only what its own command lists
// name, while Acidify upstream signs only its whitelist. The default keeps the
// earlier sign-everything rule; the scoped form is an explicit operator choice.
export function signatureRequired(command, signer = {}) {
  if (isProtectedCommand(command, signer.policyPlatform)) return true;
  if (signer.unsignedCommands?.includes(command)) return false;
  if (signer.signScope === 'OFFICIAL_ENGINE_LIST' && officialListCovers(signer.protocolVersion)) return officialSigned.has(command);
  return true;
}

export function officialSignListReport() {
  return { protocol_version: official.protocolVersion, module_sha256: official.moduleSha256, basis: official.basis,
    live_verified: official.liveVerified, signed_commands: officialSigned.size,
    lists: official.lists.map(list => ({ id: list.id,
      copies: list.copies.map(copy => ({ start: copy.start, end: copy.end, command_count: copy.commandCount })) })),
    required_commands_covered: policy.linux.filter(command => officialSigned.has(command)).length, note: official.note };
}

export function signingPolicyReport(unsignedCommands = [], platform = 'unclassified', details = {}) {
  const scope = details.signScope ?? 'ALL_COMMANDS';
  const scoped = scope === 'OFFICIAL_ENGINE_LIST' && officialListCovers(details.protocolVersion);
  return { core_version: policy.coreVersion, source_commit: policy.sourceCommit,
    platform, protected_commands: requiredFor(platform).size, known_required_commands: union.size,
    unsigned_profile: details.unsignedProfile ?? null,
    explicit_unsigned_commands: details.configuredUnsignedCount ?? unsignedCommands.length,
    profile_unsigned_commands: details.profileUnsignedCount ?? 0,
    effective_unsigned_commands: unsignedCommands.length,
    sign_scope: scope,
    official_engine_list: { protocol_version: official.protocolVersion, signed_commands: officialSigned.size,
      module_sha256: official.moduleSha256, applies_to_protocol: officialListCovers(details.protocolVersion),
      live_verified: official.liveVerified },
    unknown_command_behavior: scoped ? 'UNSIGNED_UNLESS_IN_OFFICIAL_ENGINE_LIST' : 'SIGNATURE_REQUIRED' };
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
  // The official-engine scope signs nothing the lists omit, so it may never omit
  // a command this policy requires.
  if (official.signed.length !== officialSigned.size) throw new Error('Official engine list contains duplicate commands');
  for (const command of policy.linux)
    if (!officialSigned.has(command)) throw new Error('Official engine list does not cover the pinned required-signature policy');
  return signingPolicyReport();
}
