// Match only the pinned PacketContext's fixed templates. Never forward the raw
// log, exception, server text or packet body to diagnostics.
export function transportDiagnostic(tag, message) {
  if (typeof tag !== 'string' || !/(?:^|\.)PacketContext$/.test(tag) || typeof message !== 'string') return null;
  let match = /^心跳包返回错误码 (-?\d{1,10})，Bot 已离线$/.exec(message);
  if (match) {
    const code = Number(match[1]);
    return Math.abs(code) <= 2147483647 ? { code: 'CORE_HEARTBEAT_REJECTED', server_code: code } : null;
  }
  match = /^连接失败或已断开，将在 (\d{1,5})ms 后重新连接$/.exec(message);
  if (match && Number(match[1]) <= 30000) return { code: 'CORE_TRANSPORT_RETRY', delay_ms: Number(match[1]) };
  if (message === '心跳包发送失败') return { code: 'CORE_HEARTBEAT_FAILED' };
  if (/^数据包 [A-Za-z0-9_.-]{1,256} 发送或响应失败，准备重新连接$/.test(message)) return { code: 'CORE_REQUEST_RECONNECT' };
  return null;
}
