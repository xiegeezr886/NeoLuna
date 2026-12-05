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
import { verificationPolicy } from './verification-lane.js';
import { identityReport } from './device-name.js';
import { qrAlertPolicy } from './qr-alert.js';

// Offline only: no Bot.login, socket connection, signer call, session file, or data directory.
export async function preflight(config) {
  const report = { configuration_valid: true, backend: config.backend, network_started: false,
    live_login: 'NOT_TESTED', signature_validity: 'NOT_TESTED', scripts_configured: config.scripts?.length ?? 0,
    scripts_executed: false, checks: ['configuration', 'token_presence'] };
  if (config.backend !== 'acidify') throw new Error('Only backend: acidify is supported');
  const safety = safetyPolicy(config.acidify.safety);
  report.account_safety = { policy: safety, lock_scope: 'same_os_user',
    state_checked: false, core_transport_reconnect: 'not_controlled',
    limits: Object.values(safety).some(value => value > 0) ? 'configured' : 'off',
    note: 'The account lock and profile binding are always on. Login and send limits exist only where this policy sets them above zero.' };
  report.session_renewal = { policy: renewalPolicy(config.acidify.sessionRenewal), scheduling_basis: 'credential_issue_time', live_verified: false };
  // A server device check that carries a signature can be answered in place with
  // a QR. A demand without one is not answerable and still ends the session.
  const verification = verificationPolicy(config.acidify.verification);
  report.verification = { policy: verification, live_verified: false,
    scope: 'answerable_device_challenge', server_grace_period: 'not_observable',
    note: 'The local deadline is NeoLuna policy, not the server window.' + (verification.maxPerDay > 0
      ? ' Exceeding the daily budget means this route no longer fits the account.' : ' No daily budget or cooldown is set.') };
  // Bringing a QR to the operator is a desktop concern, not a protocol one: it
  // cannot be checked offline beyond its policy, and nothing plays or opens here.
  report.qr_alert = { policy: qrAlertPolicy(config.acidify.qrAlert), live_verified: false,
    scope: 'operator_desktop', host_platform: process.platform,
    note: 'A login QR is opened and announced once; a device challenge is opened, announced with its remaining time and reminded about until answered or closed.' };
  // Local surface reduction only. It cannot make an unsanctioned protocol
  // session indistinguishable from an official client.
  report.risk_control = { policy: riskPolicy(config.acidify.risk), live_verified: false,
    scope: 'local_workload_and_surface_rules', server_side_detection: 'not_controlled',
    note: 'Off unless enabled: with the policy off there is no warm-up, send budget or sensitive-action block.' };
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
  const consistent = !(declaredOs && hostOs && declaredOs !== hostOs);
  // QQ records, in one device row, the name this session claims, the client it
  // claims to be, and the OS whose TCP stack produced the connection. A live
  // session on 2026-12-04 came back as "设备存在外挂或其他软件影响QQ正常使用"
  // while those three disagreed (host name device name + Linux client + Windows
  // host). Doing that on purpose is not a supported configuration, so a
  // mismatch now blocks --live instead of only warning.
  report.identity = identityReport({ appInfo: config.acidify.appInfo, deviceName: config.acidify.deviceName });
  report.platform_consistency = { declared: declaredOs || null, worker_host: process.platform,
    consistent, allow_foreign_platform: config.acidify.allowForeignPlatform === true,
    blocking: !consistent && config.acidify.allowForeignPlatform !== true };
  if (!consistent) {
    (report.warnings ??= []).push(`AppInfo declares ${config.acidify.appInfo.Os}, but this host is ${process.platform}: QQ sees the TCP stack of the OS running the worker. `
      + `Only a network path routed by a ${declaredOs} kernel changes that; a VM on user-mode networking, such as the signer VM, keeps the host fingerprint.`);
    // A live session on 2026-12-04 was answered with "设备存在外挂或其他软件影响QQ正常使用"
    // and taken offline while the declared client, the device name and the host
    // disagreed. That combination is not a tunable: refuse to start from it.
    if (config.acidify.allowForeignPlatform !== true)
      (report.blockers ??= []).push({ code: 'PLATFORM_MISMATCH',
        message: `Run the protocol worker on the platform AppInfo declares (${config.acidify.appInfo.Os}): bare metal, a VM with a routed NIC, or WSL2. `
          + 'Set acidify.allowForeignPlatform: true only to accept that the account may be treated as a non-official device.' });
  }
  // What the host can and cannot reveal. The pinned core emits the same bytes on
  // every host and opens one plain TCP connection, so the host shows only through
  // that connection — and a user-mode-networked VM opens it again on the host.
  report.transport_platform = { declared: declaredOs || null, worker_host: process.platform,
    tcp_fingerprint_source: 'os_running_the_worker', protocol_bytes_vary_by_host: false };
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
    'cancelled_scope_before_construction', 'offline_bot_construction', 'adapter_methods', 'verification_policy', 'qr_alert_policy',
    'identity_consistency');
  if (config.acidify.signer.unsignedProfile) report.checks.push('unsigned_profile_binding');
  if (config.acidify.signer.signScope === 'OFFICIAL_ENGINE_LIST') report.checks.push('official_engine_list_scope');
  report.protocol_version = app.currentVersion;
  report.note = 'Configuration and API checks do not prove signer availability, signature validity, or QQ compatibility.';
  return report;
}
