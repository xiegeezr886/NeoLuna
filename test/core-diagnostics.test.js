import test from 'node:test';
import assert from 'node:assert/strict';
import { transportDiagnostic } from '../src/backends/core-diagnostics.js';

test('transport diagnostics retain only fixed categories and bounded numeric fields', () => {
  assert.deepEqual(transportDiagnostic('PacketContext', '心跳包返回错误码 -100，Bot 已离线'), { code: 'CORE_HEARTBEAT_REJECTED', server_code: -100 });
  assert.deepEqual(transportDiagnostic('org.ntqqrev.acidify.internal.context.PacketContext', '连接失败或已断开，将在 1000ms 后重新连接'), { code: 'CORE_TRANSPORT_RETRY', delay_ms: 1000 });
  assert.deepEqual(transportDiagnostic('PacketContext', '心跳包发送失败'), { code: 'CORE_HEARTBEAT_FAILED' });
  assert.deepEqual(transportDiagnostic('PacketContext', '数据包 MessageSvc.PbSendMsg 发送或响应失败，准备重新连接'), { code: 'CORE_REQUEST_RECONNECT' });
  for (const [tag, message] of [['OtherContext', '心跳包发送失败'], ['PacketContext', '心跳包返回错误码 2147483648，Bot 已离线'],
    ['PacketContext', 'private session text'], ['PacketContext', '心跳包发送失败 private-token'], ['PacketContext', '连接失败或已断开，将在 99999ms 后重新连接']])
    assert.equal(transportDiagnostic(tag, message), null);
});
