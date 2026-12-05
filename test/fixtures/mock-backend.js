import { EventEmitter } from 'node:events';
import { ApiError, now } from '../../src/util.js';

export class MockBackend extends EventEmitter {
  constructor(account, store) {
    super(); this.account = account; this.store = store; this.kind = 'mock'; this.state = 'stopped';
    this.capabilities = { segments: ['text', 'at', 'face', 'reply'], recall: true, simulated: true };
  }
  async start() { this.state = 'simulated'; }
  async stop() { this.state = 'stopped'; }
  status() { return { online: false, good: this.state === 'simulated', neoluna: { backend: 'mock', simulated: true, state: this.state } }; }
  assertReady() { if (this.state !== 'simulated') throw new ApiError(1503, 'Simulator is stopped', 'OFFLINE'); }
  async loginInfo() { return { user_id: Number(this.account), nickname: 'NeoLuna 离线模拟账号' }; }
  async friends() { return [{ user_id: 10002, nickname: '模拟好友', remark: '' }]; }
  async groups() { return [{ group_id: 20001, group_name: '模拟群', member_count: 2, max_member_count: 200 }]; }
  async members(group) {
    return [{ group_id: Number(group), user_id: 10002, nickname: '模拟成员', card: '', sex: 'unknown', age: 0,
      area: '', join_time: 0, last_sent_time: 0, level: '0', role: 'member', unfriendly: false,
      title: '', title_expire_time: 0, card_changeable: false }];
  }
  async send(scene, peer, message) {
    this.assertReady();
    return { scene, peer, sender: this.account, sequence: this.store.nextCounter('mock_sequence').toString(),
      time: now(), message, nickname: 'NeoLuna 离线模拟账号', meta: { simulated: true, messageUid: '18446744073709551615' } };
  }
  async recall(ref) { this.assertReady(); if (ref.recalled) throw new ApiError(1400, 'Message already recalled', 'ALREADY_RECALLED'); }
  inject(text = '这是一条离线模拟消息') {
    this.assertReady();
    this.emit('message', { scene: 'private', peer: '10002', sender: '10002',
      sequence: this.store.nextCounter('mock_sequence').toString(), time: now(),
      message: [{ type: 'text', data: { text } }], nickname: '模拟好友', meta: { simulated: true } });
  }
}
