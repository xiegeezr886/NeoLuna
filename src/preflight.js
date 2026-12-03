import { readFileSync } from 'node:fs';
import { signingPolicyReport } from './backends/signing-policy.js';
import { verifyCommandCatalog } from './backends/unsigned-profiles.js';
import { operations } from './operations.js';
import { protocolSubscriptions } from './protocol-events.js';
import { safetyPolicy } from './account-safety.js';
import { riskPolicy } from './risk-control.js';
import { readCachePolicy } from './read-cache.js';
import { readBudgetPolicy } from './read-budget.js';
import { commandPolicy } from './builtin-commands.js';
import { renewalPolicy } from './session-renewal.js';

// Offline only: no Bot.login, socket connection, signer call, session file, or data directory.
export async function preflight(config) {
  const report = { configuration_valid: true, backend: config.backend, network_started: false,
    live_login: 'NOT_TESTED', signature_validity: 'NOT_TESTED', scripts_configured: config.scripts?.length ?? 0,
    scripts_executed: false, checks: ['configuration', 'token_presence'] };
  if (config.backend === 'mock') return report;
  if (config.backend === 'upstream') {
    // No QQ identity, signer, AppInfo or session belongs to this backend, so
    // none of the acidify checks apply. Connectivity is still not proven here:
    // preflight must stay offline.
    report.checks.push('upstream_configuration');
    report.upstream = { transport: 'onebot11-forward-websocket',
      url_host: (() => { try { return new URL(config.upstream.url).host; } catch { return null; } })(),
      token_configured: config.upstream.token !== undefined,
      session_owner: 'upstream_and_official_client', connectivity: 'NOT_TESTED' };
    report.note = 'This process holds no QQ session. Connectivity, upstream compatibility and OneBot action coverage are not proven by this check.';
    return report;
  }
  report.account_safety = { policy: safetyPolicy(config.acidify.safety), lock_scope: 'same_os_user',
    state_checked: false, core_transport_reconnect: 'not_controlled' };
  report.session_renewal = { policy: renewalPolicy(config.acidify.sessionRenewal), scheduling_basis: 'credential_issue_time', live_verified: false };
  // Local surface reduction only. It cannot make an unsanctioned protocol
  // session indistinguishable from an official client.
  report.risk_control = { policy: riskPolicy(config.acidify.risk), live_verified: false,
    scope: 'local_workload_and_surface_rules', server_side_detection: 'not_controlled' };
  // Collapsing repeated identity queries is the one server-side trigger a local
  // layer can actually remove: one OIDB 0xfe7_3 per inbound message is a known
  // ban pattern, and pacing alone does not bound it.
  report.read_cache = { policy: readCachePolicy(config.acidify.readCache), live_verified: false,
    scope: 'local_query_coalescing', server_side_detection: 'not_controlled' };
  report.read_budget = { policy: readBudgetPolicy(config.acidify.readBudget), live_verified: false,
    scope: 'hard per-family miss ceiling', server_side_detection: 'not_controlled' };
  report.commands = { policy: commandPolicy(config.acidify.commands), scope: 'gateway-builtin',
    note: 'A matched message is answered locally and is not forwarded to the OneBot application.' };
  const declaredOs = String(config.acidify.appInfo?.Os ?? '').toLowerCase().replace(/[^a-z]/g, '');
  const hostOs = ({ win32: 'windows', linux: 'linux', darwin: 'macos' })[process.platform];
  if (declaredOs && hostOs && declaredOs !== hostOs)
    (report.warnings ??= []).push(`AppInfo declares ${config.acidify.appInfo.Os}, but this host is ${process.platform}: `
      + 'run the protocol worker on the declared platform so its transport behaviour matches the identity it presents.');
  const core = await import('@acidify/core');
  const pkg = JSON.parse(readFileSync(new URL('../node_modules/@acidify/core/package.json', import.meta.url)));
  if (pkg.version !== '1.7.3') throw new Error('This adapter requires the pinned Acidify 1.7.3 package');
  verifyCommandCatalog();
  report.signing_policy = signingPolicyReport(config.acidify.signer.unsignedCommands, config.acidify.signer.policyPlatform, config.acidify.signer);
  let app;
  try { app = core.AppInfo.fromJson(JSON.stringify(config.acidify.appInfo)); }
  catch { throw new Error('AppInfo is incomplete or invalid for the installed Acidify package'); }
  if (app.currentVersion !== config.acidify.signer.protocolVersion) throw new Error('Protocol identity does not match signer configuration');
  const scope = new core.CoroutineScope(true);
  // PacketContext starts a connection job in its constructor. Cancel the parent BEFORE
  // constructing Bot, so even an eager scheduler cannot start that job in offline checks.
  scope.cancel();
  let signCalled = false;
  try {
    const bot = core.Bot.create(app, core.SessionStore.empty(), {
      [core.SignProvider.Symbol]: true,
      async sign() { signCalled = true; throw new Error('Signing is forbidden in offline preflight'); }
    }, scope, core.LogLevel.ERROR, { [core.LogHandler.Symbol]: true, handleLog() {} });
    for (const method of new Set(['login', 'renewSession', 'offline', 'onSessionStoreUpdated', 'onQRCodeGenerated', 'onQRCodeStateQuery', 'onBotOffline', 'onMessageReceive',
      'sendFriendMessage', 'sendGroupMessage', 'recallFriendMessage', 'recallGroupMessage', ...Object.keys(protocolSubscriptions(config.account)),
      ...Object.values(operations).flatMap(x => x.methods)]))
      if (typeof bot[method] !== 'function') throw new Error('Required protocol API is unavailable');
    if (bot.isLoggedIn || signCalled) throw new Error('Offline initialization behaved unexpectedly');
  } finally { scope.cancel(); }
  report.checks.push('pinned_core', 'signing_policy_fingerprint', 'command_catalog', 'appinfo_parse', 'signer_version_declaration',
    'cancelled_scope_before_construction', 'offline_bot_construction', 'adapter_methods');
  if (config.acidify.signer.unsignedProfile) report.checks.push('unsigned_profile_binding');
  report.protocol_version = app.currentVersion;
  report.note = 'Configuration and API checks do not prove signer availability, signature validity, or QQ compatibility.';
  return report;
}
