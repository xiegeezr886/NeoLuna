import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import catalog from './command-catalog.json' with { type: 'json' };
import { isProtectedCommand, verifySigningPolicy } from './signing-policy.js';
import { isObject } from '../util.js';

const canonical = value => JSON.stringify(Object.keys(value).sort().map(key => [key, value[key]]));
const profileEntries = new Map(catalog.profiles.map(profile => [profile.id, profile]));

function findProfile(name) {
  const profile = typeof name === 'string' ? profileEntries.get(name) : undefined;
  if (!profile) throw new Error('Unknown unsigned profile; inspect the available profiles before selecting one');
  return profile;
}

export function listUnsignedProfiles() {
  return catalog.profiles.map(p => ({ id: p.id, platform: p.platform, protocol_version: p.appInfo.CurrentVersion,
    basis: 'PINNED_SOURCE_REVIEW', live_verified: false }));
}

export function resolveUnsignedProfile(name, appInfo) {
  if (name === undefined) return [];
  const profile = findProfile(name);
  // The whole identity is bound: matching only CurrentVersion would miss changed AppId/SubAppId.
  if (!isObject(appInfo) || canonical(appInfo) !== canonical(profile.appInfo))
    throw new Error('Unsigned profile requires its exact bundled AppInfo identity');
  const commands = [...new Set(catalog.services.filter(entry => entry.unsignedPlatforms.includes(profile.platform)).map(entry => entry.command))].sort();
  if (commands.some(command => isProtectedCommand(command, profile.platform)))
    throw new Error('Unsigned profile conflicts with the pinned required-signature policy');
  return commands;
}

function constructorBody(source, name) {
  if (!/^[A-Za-z0-9_]+$/.test(name)) throw new Error('Invalid catalog service name');
  const matches = [...source.matchAll(new RegExp('^function ' + name + '\\([^\\n]*\\) \\{\\r?\\n([\\s\\S]*?)^\\}', 'gm'))];
  if (matches.length !== 1) throw new Error('Audited core service constructor is missing or ambiguous');
  return matches[0][1];
}

export function verifyCommandCatalog() {
  verifySigningPolicy();
  const artifact = readFileSync(new URL(import.meta.resolve('@acidify/core')));
  if (createHash('sha256').update(artifact).digest('hex') !== catalog.artifactSha256)
    throw new Error('Installed core does not match the command catalog');
  const source = artifact.toString('utf8');
  for (const entry of catalog.services) {
    const body = constructorBody(source, entry.symbol);
    // Decode only the pinned compiler's known constructor forms; never eval dependency text.
    const literal = body.match(/(?:Service|NoInputService|NoOutputService|NTLogin)\.call\(this, "([A-Za-z0-9_.-]+)"\)/);
    const oidb = body.match(/(?:OidbService|NoInputOidbService|NoOutputOidbService)\.call\(this, (\d+), (\d+)(?:, (?:true|false))?\)/);
    const wt = body.match(/WtLogin\.call\(this, "([a-z_]+)", \d+\)/);
    const command = literal?.[1] ?? (oidb ? `OidbSvcTrpcTcp.0x${Number(oidb[1]).toString(16)}_${oidb[2]}` : wt ? `wtlogin.${wt[1]}` : undefined);
    if (command !== entry.command) throw new Error('Audited service command differs from the installed core');
    for (const platform of entry.unsignedPlatforms) {
      if (isProtectedCommand(command, platform)) throw new Error('Audited exemption conflicts with required signing');
    }
  }
  return { core_version: catalog.coreVersion, source_commit: catalog.sourceCommit,
    service_definitions: catalog.services.length, distinct_commands: new Set(catalog.services.map(s => s.command)).size,
    profiles: listUnsignedProfiles() };
}

export function inspectUnsignedProfile(name) {
  const verified = verifyCommandCatalog();
  const profile = findProfile(name);
  const unsigned = resolveUnsignedProfile(name, profile.appInfo);
  return { ...verified, profile: profile.id, platform: profile.platform, protocol_version: profile.appInfo.CurrentVersion,
    network_started: false, live_login: 'NOT_TESTED', signature_validity: 'NOT_TESTED',
    scope: 'Selected startup, contacts and basic messaging service paths; not an exhaustive protocol inventory',
    suggested_signer_fields: { unsignedProfile: profile.id, unsignedCommands: [] },
    effective_unsigned_commands: unsigned,
    unknown_command_behavior: 'SIGNATURE_REQUIRED',
    flow_evidence: catalog.flowEvidence,
    services: catalog.services.map(s => ({ service: s.symbol, command: s.command, purpose: s.purpose,
      decision: unsigned.includes(s.command) ? 'UNSIGNED_BY_PROFILE' : 'SIGNATURE_REQUIRED', source: s.source })) };
}
