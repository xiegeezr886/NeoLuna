// Loaded only through test fork options, never through production configuration.
// Replaces the Bot factory in a dedicated subprocess so lifecycle tests cannot log in.
import { appendFileSync, writeFileSync } from 'node:fs';
import * as core from '@acidify/core';

core.Bot.create = (_app, session, signer, _scope, minLogLevel, logger) => {
  const handlers = {};
  const mode = process.env.NEOLUNA_TEST_WORKER_MODE;
  // Records the text of anything the worker sends, so tests can assert on the
  // reply without a live account.
  const sendLog = process.env.NEOLUNA_TEST_SEND_LOG;
  const recordSend = text => { if (sendLog) writeFileSync(sendLog, String(text)); };
  let groupName = 'before', approvals = 0, sendActive = false;
  const bot = {
    isLoggedIn: false,
    get uin() { return session.uin; },
    onSessionStoreUpdated(fn) { handlers.session = fn; },
    onQRCodeGenerated(fn) { handlers.qr = fn; },
    onQRCodeStateQuery(fn) { handlers.qrState = fn; },
    onBotOffline(fn) { handlers.offline = fn; },
    onMessageReceive(fn) { handlers.message = fn; },
    onFriendRequest(fn) { handlers.friendRequest = fn; },
    onGroupJoinRequest(fn) { handlers.groupRequest = fn; },
    onGroupMute(fn) { handlers.mute = fn; },
    async setGroupName(_group, name) { groupName = name; },
    async getGroup(group) { return { uin: group, name: groupName, memberCount: 2, capacity: 200 }; },
    // Deterministic hook for the built-in command test: the parent only calls
    // loginInfo() once it has seen the worker go online, so the injected message
    // is guaranteed to arrive on the live path instead of racing the login.
    async fetchUserInfoByUin(uin) {
      if (mode === 'status-command' && this.isLoggedIn) {
        const command = Object.create(core.BotIncomingSegment.Text.prototype);
        Object.defineProperty(command, 'text', { value: '#nl' });
        handlers.message({ message: { scene: { name: 'FRIEND' }, peerUin: 10002n, senderUin: 10002n,
          sequence: 5n, timestamp: 100n, clientSequence: 6n, random: 7, messageUid: 8n,
          segments: { asJsReadonlyArrayView: () => [command] } } });
      }
      return { nickname: 'stub', uin };
    },
    async setFriendRequest() { approvals++; },
    async getFriendRequests() { return [{ initiatorUin: 10002n, initiatorUid: 'u-test', targetUserUin: 10001n, time: 10n, state: { name: 'PENDING' }, comment: 'hello', isFiltered: false }]; },
    async setGroupRequest() { approvals++; },
    async setGroupInvitation() { approvals++; },
    async setGroupMemberMute(group, user, duration) { handlers.mute({ groupUin: group, userUin: user, operatorUin: 10001n, duration }); },
    async getFriends() {
      if (mode === 'transport-diagnostics') {
        if (minLogLevel !== core.LogLevel.WARN) throw new Error('Transport warnings are not observable');
        logger.handleLog(core.LogLevel.WARN, 'PacketContext', '心跳包发送失败', new Error('private-session-material'));
        logger.handleLog(core.LogLevel.WARN, 'PacketContext', '连接失败或已断开，将在 1000ms 后重新连接');
        logger.handleLog(core.LogLevel.ERROR, 'PacketContext', '心跳包返回错误码 -100，Bot 已离线');
        handlers.offline({ reason: '设备确认' });
      }
      if (mode === 'offline-query') handlers.offline({ reason: 'private account reason' });
      if (mode === 'offline-no-text') handlers.offline({ reason: '' });
      return mode === 'features' ? [{ uin: 10002n, nickname: 'fixture', remark: String(approvals) }] : [];
    },
    async sendFriendMessage(_peer, build) {
      build({ text: t => recordSend(t), mention() {}, face() {} });
      if (mode === 'renewal-during-send') {
        sendActive = true;
        await new Promise(resolve => setTimeout(resolve, 3000));
        sendActive = false;
      }
      if (mode === 'unknown-send') throw new Error('private-send-error');
      if (mode === 'offline-send') handlers.offline({ reason: 'private account reason' });
      return { sequence: 1n, sendTime: mode === 'bad-send-result' ? 9007199254740993n : 100n };
    },
    async renewSession() {
      if (sendActive) throw new Error('Renewal overlapped an active send');
      if (mode.startsWith('renewal-verify')) {
        const error = Object.create(core.SessionRenewalException.prototype);
        Object.defineProperties(error, { code: { value: 140022011 }, unusualSig: { value: new Int8Array([1]) } });
        throw error;
      }
      if (mode === 'renewal-slow') await new Promise(resolve => setTimeout(resolve, 300));
      session.credentialsUpdatedAtEpochSeconds = BigInt(Math.floor(Date.now() / 1000));
      handlers.session({ sessionStore: session });
    },
    async offline() {
      this.isLoggedIn = false;
      // Records that the worker closed the session instead of dropping the socket.
      if (process.env.NEOLUNA_TEST_OFFLINE_MARKER) writeFileSync(process.env.NEOLUNA_TEST_OFFLINE_MARKER, 'graceful');
    },
    async login(queryInterval) {
      // Records the poll interval of every login call, so a test can assert what
      // the worker asked the core for without a live account.
      if (process.env.NEOLUNA_TEST_LOGIN_LOG) appendFileSync(process.env.NEOLUNA_TEST_LOGIN_LOG, `${queryInterval}\n`);
      handlers.qr({ png: new Int8Array([1, 2, 3]) });
      // The challenge login runs after the session already exists. This mode
      // simulates a phone that never confirms, so the local deadline decides.
      if (mode === 'renewal-verify-cancel' && this.isLoggedIn) { handlers.qrState({ state: { name: 'CANCELLED' } }); return; }
      if (mode === 'renewal-verify-stuck' && this.isLoggedIn) return new Promise(() => {});
      if (mode === 'signer-fail') { await signer.sign('test.command', 1, new Int8Array()); return; }
      if (mode === 'timeout') return new Promise(() => {});
      if (mode === 'expired-race') throw new Error('二维码已过期');
      if (mode === 'cancel-race') throw new Error('用户取消了登录');
      if (mode === 'private-failure') throw new Error('private-session-material');
      if (mode === 'cancel') {
        handlers.qrState({ state: { name: 'CANCELLED' } }); return;
      }
      session.uin = 10001n;
      if (mode.startsWith('renewal-')) {
        session.encryptedA1 = new Int8Array([1]);
        // The initial login starts with a stale ticket so maintenance fires at
        // once; the challenge login returns fresh tickets, like the real core —
        // except in the "always" mode, which keeps demanding another challenge.
        const age = this.isLoggedIn && mode !== 'renewal-verify-always' ? 0 : (mode === 'renewal-during-send' ? 7198 : 7201);
        session.credentialsUpdatedAtEpochSeconds = BigInt(Math.floor(Date.now() / 1000) - age);
      }
      handlers.session({ sessionStore: session });
      const segment = Object.create(core.BotIncomingSegment.Text.prototype);
      Object.defineProperty(segment, 'text', { value: 'arrived before login resolved' });
      handlers.message({ message: { scene: { name: 'FRIEND' }, peerUin: 10002n, senderUin: 10002n,
        sequence: 1n, timestamp: 100n, clientSequence: 2n, random: 3, messageUid: 18446744073709551615n,
        segments: { asJsReadonlyArrayView: () => [segment] } } });
      if (mode === 'offline-login') handlers.offline({ reason: 'private account reason' });
      if (mode === 'features') {
        handlers.friendRequest({ initiatorUin: 10002n, initiatorUid: 'u-test', comment: 'hello' });
        handlers.groupRequest({ groupUin: 20001n, notificationSeq: 9007199254740993n, initiatorUin: 10002n, initiatorUid: 'u-test', comment: 'join', isFiltered: false });
      }
      this.isLoggedIn = true;
    }
  };
  return bot;
};
