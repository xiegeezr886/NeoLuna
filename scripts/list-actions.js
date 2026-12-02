import { operations } from '../src/operations.js';
import { version } from '../src/version.js';

const standard = new Set(['get_group_info', 'get_group_member_info', 'get_stranger_info', 'set_group_name', 'set_group_card',
  'set_group_admin', 'set_group_ban', 'set_group_whole_ban', 'set_group_kick', 'set_group_special_title', 'set_group_leave',
  'send_like', 'set_friend_add_request', 'set_group_add_request', 'get_image']);
console.log(JSON.stringify({ version, network_started: false, live_verified: false,
  note: 'Additional operations; basic send, list, status, version and local get_msg actions are documented in README.',
  actions: Object.values(operations).map(op => ({ action: op.name, standard_v11_name: standard.has(op.name), mutates: op.mutates,
    core_methods: op.methods, params: Object.entries(op.spec).map(([name, f]) => ({ name,
      required: typeof f === 'function' || (!f.optional && !Object.hasOwn(f, 'value')),
      ...(typeof f === 'object' && Object.hasOwn(f, 'value') ? { default: f.value } : {}) })) })) }, null, 2));
