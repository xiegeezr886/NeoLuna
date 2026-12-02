import { once } from 'node:events';
import { basename, join } from 'node:path';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { endpoint } from './config.js';
import { isObject } from './util.js';
import { operations } from './operations.js';

export function observerUrl(value) {
  const url = new URL(endpoint(value, ['ws:']));
  if (url.hostname !== '127.0.0.1' || !url.port || url.port === '0')
    throw new Error('Live observer requires ws://127.0.0.1:<port>/<path>');
  return url;
}

// Built-in checks stay read-only. Plan steps may change things, but only toward targets
// the operator designated at process start, with a per-step confirmation for impactful ones.
const sends = new Set(['send_msg', 'send_private_msg', 'send_group_msg']);
const references = new Set(['delete_msg', 'set_essence_msg', 'delete_essence_msg', 'set_msg_emoji_like']);
const impactful = new Set(['set_group_leave', 'set_group_kick', 'delete_friend', 'set_group_admin', 'set_group_whole_ban', 'set_group_ban',
  'delete_group_file', 'delete_group_folder', '_del_group_notice', 'delete_qzone_msg']);
const readOnly = new Set(['get_status', 'get_version_info', 'get_login_info', 'get_friend_list', 'get_group_list', 'get_group_member_list',
  'get_msg', 'neoluna_get_actions', 'neoluna_get_capabilities', ...Object.keys(operations).filter(action => !operations[action].mutates)]);
const name = /^[a-z_]{1,64}$/, path = /^[a-z_][a-z_.]{0,63}$/, decimal = /^[1-9]\d*$/;
const lists = { get_group_list: ['groups', 'group_id'], get_friend_list: ['friends', 'user_id'] };
const changes = action => sends.has(action) || references.has(action) || operations[action]?.mutates === true;
const scene = (action, params) => action === 'send_private_msg' ? 'private' : action === 'send_group_msg' ? 'group' :
  params.message_type ?? (params.group_id !== undefined ? 'group' : 'private');

export function liveTargets(options = {}) {
  const list = (value, label) => value === undefined ? [] : Array.isArray(value) && value.length <= 20 && value.every(x => decimal.test(String(x))) ?
    value.map(String) : (() => { throw new Error(`Live targets: ${label} must list up to 20 decimal IDs`); })();
  return { private: list(options.private, 'private'), group: list(options.group, 'group'), user: list(options.user, 'user'), qzone: options.qzone === true };
}

export function livePlan(input) {
  if (!isObject(input) || !Array.isArray(input.steps) || !input.steps.length || input.steps.length > 200)
    throw new Error('Live plan requires 1 to 200 steps');
  if (input.comment !== undefined && (typeof input.comment !== 'string' || input.comment.length > 120))
    throw new Error('Live plan comment must be a string of at most 120 characters');
  return { comment: input.comment, steps: input.steps.map(step => {
    if (!isObject(step) || typeof step.action !== 'string' || !name.test(step.action) || (step.params !== undefined && !isObject(step.params)))
      throw new Error('Live plan step requires an action name and object params');
    if (step.foreach !== undefined && !['groups', 'friends'].includes(step.foreach)) throw new Error('Live plan foreach must be groups or friends');
    if (step.limit !== undefined && !(Number.isInteger(step.limit) && step.limit >= 1 && step.limit <= 50)) throw new Error('Live plan limit must be 1 to 50');
    if (step.keep !== undefined && (!Array.isArray(step.keep) || step.keep.length > 12 || step.keep.some(k => typeof k !== 'string' || !path.test(k))))
      throw new Error('Live plan keep must list field names');
    if (step.confirm !== undefined && typeof step.confirm !== 'string') throw new Error('Live plan confirm must be the action name');
    return { action: step.action, params: step.params ?? {}, foreach: step.foreach, limit: step.limit ?? 10, keep: step.keep, confirm: step.confirm };
  }) };
}

function refusal(step, params, targets, account, conversations) {
  const { action } = step, op = operations[action];
  if (!readOnly.has(action) && !changes(action)) return 'UNKNOWN_ACTION';
  if (!changes(action)) return null;
  if (impactful.has(action) && step.confirm !== action) return 'CONFIRMATION_REQUIRED';
  const designated = (list, value) => value !== undefined && list.includes(String(value));
  if (sends.has(action)) {
    const where = scene(action, params);
    return designated(where === 'group' ? targets.group : targets.private, params[where === 'group' ? 'group_id' : 'user_id']) ? null : 'TARGET_NOT_DESIGNATED';
  }
  const own = conversations.get(params.message_id === undefined ? undefined : String(params.message_id));
  if (references.has(action)) return own && designated(own.scene === 'group' ? targets.group : targets.private, own.peer) ? null : 'TARGET_NOT_DESIGNATED';
  if (op.category === 'qzone') return targets.qzone && (params.target_uin === undefined || String(params.target_uin) === account) ? null : 'TARGET_NOT_DESIGNATED';
  if ('group_id' in op.spec) return designated(targets.group, params.group_id) && (!('user_id' in op.spec) || designated(targets.user, params.user_id)) ? null : 'TARGET_NOT_DESIGNATED';
  return designated(action === 'upload_private_file' ? targets.private : targets.user, params.user_id) ? null : 'TARGET_NOT_DESIGNATED';
}

// Results are summarised as counts, key names and types. A step lists the few fields it needs back,
// optionally by dotted path for values nested inside list items.
const scalar = value => value === null || ['number', 'string', 'boolean'].includes(typeof value);
const at = (item, path) => path.split('.').reduce((v, k) => isObject(v) && Object.hasOwn(v, k) ? v[k] : undefined, item);
export function shape(value, keep, depth = 0) {
  const kept = item => isObject(item) ? Object.fromEntries(keep.flatMap(key => { const v = at(item, key); return scalar(v) ? [[key, v]] : []; })) : shape(item);
  if (Array.isArray(value)) return { count: value.length, ...(value.length && depth < 3 ? keep
    ? { items: value.slice(0, 20).map(x => isObject(x) ? kept(x) : shape(x)) }
    : { item: shape(value[0], undefined, depth + 1) } : {}) };
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([key, v]) => [key,
    keep?.includes(key) && scalar(v) ? v : Array.isArray(v) || isObject(v) ? shape(v, keep, depth + 1) : v === null ? 'null' : typeof v]));
  return value === null ? 'null' : typeof value;
}

// Only three read-only actions are sent before the account is verified. Event text, names and request flags are not logged.
export async function startLiveObserver({ url, account, token, report = () => {}, timeoutMs = 10000, targets = liveTargets(),
  plan, inbox, stepTimeoutMs = 40000, stepDelayMs = 300, pollMs = 1000, settleMs = 1500, heartbeatTimeoutMs = 50000 }) {
  const address = observerUrl(url), expected = Buffer.from(`Bearer ${token}`);
  let active, stopped = false, startupClaimed = false, stopReason = 'STOPPED';
  const jobs = new Set();
  const track = job => { jobs.add(job); job.then(() => jobs.delete(job), () => jobs.delete(job)); };
  if (inbox) mkdirSync(inbox, { recursive: true });
  const server = new WebSocketServer({ host: '127.0.0.1', port: Number(address.port),
    maxPayload: 4 * 1024 * 1024, perMessageDeflate: false,
    verifyClient: ({ req }) => {
      const supplied = Buffer.from(req.headers.authorization ?? '');
      return !stopped && !active && req.url === address.pathname + address.search &&
        req.headers['x-self-id'] === String(account) && req.headers['x-client-role'] === 'Universal' &&
        supplied.length === expected.length && timingSafeEqual(supplied, expected);
    }
  });
  server.on('connection', ws => {
    if (stopped || active) { ws.terminate(); return; }
    active = ws;
    const pending = new Map(), context = { groups: [], friends: [] }, conversations = new Map();
    let seq = 0, loginRequested = false, failed = false, versionChecked = false, verified = false, running = false, poll;
    let closed = false, interruption, watchdog, lastStatusAt, windowStart, lastOnlineAt, received = 0, accepted = 0;
    const emit = value => report({ ...value, observed_at: new Date().toISOString() });
    const available = () => {
      if (!verified || stopped || failed || closed || ws.readyState !== ws.OPEN) return false;
      if (performance.now() - lastStatusAt >= heartbeatTimeoutMs) { fail('STATUS_GAP'); return false; }
      return true;
    };
    const sample = () => ({
      observed_online_ms: Math.max(0, Math.floor(lastOnlineAt - windowStart)),
      received_events: received, send_actions_accepted: accepted
    });
    const fail = code => {
      if (failed || stopped) return;
      interruption = code; failed = true; emit({ type: 'failure', code }); ws.terminate();
    };
    const call = (action, params = {}, step = false) => new Promise((resolve, reject) => {
      const echo = `live-${step ? 'step' : 'check'}-${++seq}`;
      const abort = code => { clearTimeout(timer); pending.delete(echo); reject(new Error(code)); };
      const timer = setTimeout(() => step ? abort('STEP_TIMEOUT') : fail('OBSERVATION_TIMEOUT'), step ? stepTimeoutMs : timeoutMs);
      pending.set(echo, step ? { timer, resolve, reject } : { action, timer });
      ws.send(JSON.stringify({ action, params, echo }), error => {
        if (error) { if (step) abort('OBSERVATION_WRITE_FAILED'); else fail('OBSERVATION_WRITE_FAILED'); }
      });
    });
    const remember = (id, where, peer) => {
      conversations.set(String(id), { scene: where, peer: String(peer) });
      if (conversations.size > 500) conversations.delete(conversations.keys().next().value);
    };
    const runStep = async (step, index) => {
      const started = Date.now(), finish = extra => emit({ type: 'step', index, action: step.action, ...extra, ms: Date.now() - started });
      const key = step.foreach === 'groups' ? 'group_id' : 'user_id';
      const runs = step.foreach ? context[step.foreach].slice(0, step.limit).map(value => [{ ...step.params, [key]: value }, `${step.foreach.slice(0, -1)}:${value}`])
        : [[step.params]];
      let failures = 0;
      if (!runs.length) { failures++; finish({ ok: false, code: 'FOREACH_LIST_EMPTY' }); }
      for (const [params, target] of runs) {
        if (!available()) break;
        const refused = refusal(step, params, targets, String(account), conversations);
        if (refused) { failures++; finish({ target, ok: false, code: refused }); continue; }
        let packet;
        try { packet = await call(step.action, params, true); }
        catch (error) { failures++; finish({ target, ok: false, code: error.message, ...(changes(step.action) ? { outcome: 'unknown' } : {}) });
          if (changes(step.action)) { if (!closed) fail('MUTATION_OUTCOME_UNKNOWN'); break; }
          continue; }
        if (packet.status !== 'ok' || packet.retcode !== 0) {
          failures++; finish({ target, ok: false, retcode: packet.retcode, code: packet.wording, message: packet.message });
          if (changes(step.action) && packet.wording === 'OUTCOME_UNKNOWN') { fail('MUTATION_OUTCOME_UNKNOWN'); break; }
          continue;
        }
        const { data } = packet, list = lists[step.action];
        if (list && Array.isArray(data)) context[list[0]] = data.map(x => String(x?.[list[1]])).filter(x => decimal.test(x));
        if (sends.has(step.action) && Number.isSafeInteger(data?.message_id)) {
          accepted++;
          const where = scene(step.action, params);
          remember(data.message_id, where, params[where === 'group' ? 'group_id' : 'user_id']);
        }
        finish({ target, ok: true, data: shape(data, step.keep) });
        if (stepDelayMs) await delay(stepDelayMs);
      }
      return failures;
    };
    const runPlan = async (given, source) => {
      if (running) return;
      running = true;
      const summary = { type: 'plan_finished', source, comment: given.comment, steps: 0, failed: 0 };
      try {
        for (const [index, step] of given.steps.entries()) {
          if (!available()) break;
          summary.steps++;
          summary.failed += await runStep(step, index);
        }
      } catch { summary.failed++; emit({ type: 'plan_error', source, index: summary.steps - 1 }); }
      finally { running = false; }
      const interrupted = !available();
      emit({ ...summary, interrupted });
      return !interrupted;
    };
    const file = (path, folder, name = basename(path)) => {
      mkdirSync(join(inbox, folder), { recursive: true });
      let dest = join(inbox, folder, name);
      if (existsSync(dest)) dest = join(inbox, folder, randomUUID() + '-' + name);
      renameSync(path, dest);
      return dest;
    };
    const pump = () => {
      if (!available() || running) return;
      let names;
      try { names = readdirSync(inbox).filter(entry => entry.endsWith('.json')).sort(); } catch { return; }
      for (const entry of names) {
        const path = join(inbox, entry);
        let given, text;
        try {
          // A plan still being written is left for a later poll.
          if (Date.now() - statSync(path).mtimeMs < settleMs) continue;
          text = readFileSync(path, 'utf8');
        } catch { continue; }
        try { given = livePlan(JSON.parse(text)); }
        catch { try { file(path, 'invalid'); } catch { return fail('INBOX_ARCHIVE_FAILED'); }
          emit({ type: 'plan_rejected', source: entry }); continue; }
        // Claim on disk before the first action. After a crash, running/ needs human review.
        let claimed;
        try { claimed = file(path, 'running'); } catch { return fail('INBOX_CLAIM_FAILED'); }
        track(runPlan(given, entry).then(complete => file(claimed, complete ? 'done' : 'interrupted', entry))
          .catch(() => fail('INBOX_ARCHIVE_FAILED')));
        return;
      }
    };
    if (inbox) poll = setInterval(pump, pollMs);
    const status = data => {
      if (!data || typeof data.online !== 'boolean' || typeof data.good !== 'boolean' ||
        data.neoluna?.backend !== 'acidify' || data.neoluna?.simulated !== false)
        return fail('UNEXPECTED_BACKEND_STATUS');
      const tick = performance.now();
      if (lastStatusAt !== undefined && tick - lastStatusAt >= heartbeatTimeoutMs) return fail('STATUS_GAP');
      lastStatusAt = tick;
      clearTimeout(watchdog);
      watchdog = setTimeout(() => fail('STATUS_GAP'), heartbeatTimeoutMs);
      if (verified && data.online && !data.neoluna.terminal_failure) lastOnlineAt = tick;
      emit({ type: 'status', online: data.online, good: data.good,
        protocol_connection_observed: data.neoluna.protocol_connection_observed === true,
        ...(verified ? sample() : {}) });
      if (data.neoluna.terminal_failure) return fail('PROTOCOL_SESSION_TERMINATED');
      if (!data.online && loginRequested) return fail('ACCOUNT_WENT_OFFLINE');
      if (data.online && !loginRequested && versionChecked) { loginRequested = true; call('get_login_info'); }
    };
    ws.on('error', () => fail('OBSERVATION_SOCKET_ERROR'));
    ws.on('close', () => {
      closed = true; clearInterval(poll); clearTimeout(watchdog);
      for (const request of pending.values()) { clearTimeout(request.timer); request.reject?.(new Error('OBSERVER_CLOSED')); }
      pending.clear(); if (active === ws) active = undefined;
      if (verified) emit({ type: 'observation_ended', reason: interruption ?? (stopped ? stopReason : 'TRANSPORT_DISCONNECTED'), ...sample() });
      if (!stopped) emit({ type: 'disconnected' });
    });
    ws.on('message', (raw, binary) => {
      if (failed || stopped) return;
      let packet;
      try { if (binary) throw new Error(); packet = JSON.parse(raw.toString()); }
      catch { return fail('INVALID_ONEBOT_PACKET'); }
      if (!packet || typeof packet !== 'object' || Array.isArray(packet)) return fail('INVALID_ONEBOT_PACKET');
      if (Object.hasOwn(packet, 'echo')) {
        const request = pending.get(packet.echo);
        if (!request) return fail('UNEXPECTED_ONEBOT_RESPONSE');
        clearTimeout(request.timer); pending.delete(packet.echo);
        if (request.resolve) { request.resolve(packet); return; }
        if (packet.status !== 'ok' || packet.retcode !== 0) return fail('READ_ONLY_QUERY_FAILED');
        if (request.action === 'get_version_info') {
          if (packet.data?.app_name !== 'NeoLuna' || packet.data?.protocol_version !== 'v11') return fail('UNEXPECTED_ONEBOT_IMPLEMENTATION');
          versionChecked = true; call('get_status');
        } else if (request.action === 'get_status') status(packet.data);
        else if (request.action === 'get_login_info') {
          if (String(packet.data?.user_id) !== String(account)) return fail('ACCOUNT_MISMATCH');
          if (performance.now() - lastStatusAt >= heartbeatTimeoutMs) return fail('STATUS_GAP');
          windowStart = lastOnlineAt = performance.now();
          emit({ type: 'account_verified', account: String(account), message_delivery_tested: false });
          verified = true;
          if (plan && !startupClaimed) { startupClaimed = true; track(runPlan(plan, 'startup')); }
        }
        return;
      }
      if (String(packet.self_id) !== String(account)) return fail('ACCOUNT_MISMATCH');
      if (packet.post_type === 'meta_event' && packet.meta_event_type === 'heartbeat') status(packet.status);
      else if (packet.post_type === 'message') {
        if (['private', 'group'].includes(packet.message_type) && Number.isSafeInteger(packet.message_id)) {
          if (verified) received++;
          remember(packet.message_id, packet.message_type, packet.message_type === 'group' ? packet.group_id : packet.user_id);
        }
        emit({ type: 'message_received', scene: ['private', 'group'].includes(packet.message_type) ? packet.message_type : 'unknown',
          message_id: Number.isSafeInteger(packet.message_id) ? packet.message_id : null,
          segment_count: Array.isArray(packet.message) ? packet.message.length : null });
      } else if (['request', 'notice'].includes(packet.post_type)) emit({ type: packet.post_type });
    });
    emit({ type: 'connected' }); call('get_version_info');
  });
  await once(server, 'listening');
  server.on('error', () => { if (!stopped) report({ type: 'failure', code: 'OBSERVER_SERVER_ERROR' }); });
  let closing;
  return { close(reason = 'STOPPED') {
    return closing ??= (async () => {
      stopped = true; stopReason = reason;
      for (const ws of server.clients) ws.terminate();
      await new Promise(resolve => server.close(resolve));
      await Promise.allSettled([...jobs]);
    })();
  } };
}
