import { readFileSync } from 'node:fs';
import { signingPolicyReport } from './backends/signing-policy.js';
import { verifyCommandCatalog } from './backends/unsigned-profiles.js';
import { operations } from './operations.js';
import { protocolSubscriptions } from './protocol-events.js';
import { safetyPolicy } from './account-safety.js';
import { renewalPolicy } from './session-renewal.js';

// Offline only: no Bot.login, socket connection, signer call, session file, or data directory.
export async function preflight(config) {
  const report = { configuration_valid: true, backend: config.backend, network_started: false,
    live_login: 'NOT_TESTED', signature_validity: 'NOT_TESTED', scripts_configured: config.scripts?.length ?? 0,
    scripts_executed: false, checks: ['configuration', 'token_presence'] };
  if (config.backend === 'mock') return report;
  report.account_safety = { policy: safetyPolicy(config.acidify.safety), lock_scope: 'same_os_user',
    state_checked: false, core_transport_reconnect: 'not_controlled' };
  report.session_renewal = { policy: renewalPolicy(config.acidify.sessionRenewal), scheduling_basis: 'credential_issue_time', live_verified: false };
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
    for (const method of new Set(['login', 'renewSession', 'onSessionStoreUpdated', 'onQRCodeGenerated', 'onQRCodeStateQuery', 'onBotOffline', 'onMessageReceive',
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
