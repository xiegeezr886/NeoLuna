import { hostname } from 'node:os';

// @acidify/core builds every fresh session as `new SessionStore(..., "Lagrange-" +
// toHexString(randomBytes(3)))`. That string travels in the login packet and ends
// up in the account's own device list, where it names a third-party
// implementation to anyone reading it. A real Linux client sends the host name,
// so that is what we send too.
export const implementationMarker = /^Lagrange-/i;

const hostOs = platform => ({ win32: 'windows', linux: 'linux', darwin: 'macos' })[platform];

// The declared AppInfo platform and the OS actually running the worker are two
// separate claims, and QQ keeps the device name as its own field in the same
// device record. Handing a Windows host name to a session that says "QQ 桌面版
// -Linux" puts the contradiction inside a single record — something a real Linux
// client never produces. When the two disagree the default therefore stops
// borrowing the host name and asks for an explicit one instead.
export function deviceNamePolicy(value, { declared, host } = {}) {
  if (value === undefined || value === null) return defaultDeviceName(undefined, { declared, host });
  if (typeof value !== 'string') throw new Error('acidify.deviceName must be a string');
  const name = value.trim();
  if (name.length < 3 || name.length > 32) throw new Error('acidify.deviceName must be 3-32 characters');
  if (!/^[\w.-]+$/.test(name)) throw new Error('acidify.deviceName may only contain letters, digits, dot, dash and underscore');
  if (implementationMarker.test(name)) throw new Error('acidify.deviceName must not advertise the implementation family');
  return name;
}

export function defaultDeviceName(host, { declared, host: platform } = {}) {
  const declaredOs = String(declared ?? '').toLowerCase().replace(/[^a-z]/g, '');
  const runningOs = hostOs(platform ?? process.platform);
  if (declaredOs && runningOs && declaredOs !== runningOs) return 'Linux-PC';
  const raw = typeof host === 'string' ? host : hostname();
  const clean = raw.split('.')[0].replace(/[^\w.-]/g, '').slice(0, 32);
  return clean.length >= 3 ? clean : 'Linux-PC';
}

// Returns whether the session was changed, so the caller knows to persist it.
export function applyDeviceName(session, name) {
  if (!session || typeof session !== 'object' || !name) return false;
  if (session.deviceName === name) return false;
  session.deviceName = name;
  return true;
}

// One record of "what the server will see this session claim to be". Kept next
// to the device name because the server's own device list decides on the
// combination, not on any single field.
export function identityReport({ session, appInfo, deviceName, hostPlatform = process.platform } = {}) {
  const declared = String(appInfo?.Os ?? '').toLowerCase().replace(/[^a-z]/g, '');
  const running = hostOs(hostPlatform);
  const guid = session?.guid;
  return { device_name: deviceName ?? session?.deviceName ?? null,
    guid_prefix: guid ? Buffer.from(guid).toString('hex').slice(0, 8) : null,
    appinfo_platform: appInfo?.Os ?? null, appinfo_version: appInfo?.CurrentVersion ?? null,
    declared_client_os: declared || null, worker_host: hostPlatform,
    platform_consistent: !(declared && running && declared !== running),
    note: 'QQ records the device name, the client it claims to be, and the OS that produced the connection. Consistency between them is not something a local switch can fake.' };
}
