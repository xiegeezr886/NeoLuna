// Minimal OneBot v11 endpoint for live checks. It is a *server*: NeoLuna connects
// to it as a client (reverse WebSocket), sends one action, and the reply is
// printed. This exists so a live check does not need a full application such as
// AstrBot in the loop.
//
//   node scripts/probe-onebot.mjs --port 6199 --path /ws --action get_status
//   node scripts/probe-onebot.mjs --action send_private_msg --params '{"user_id":10001,"message":[{"type":"text","data":{"text":"hi"}}]}'
//   node scripts/probe-onebot.mjs --action none --waitMs 3600000   # hold the socket, log events
//
// Local only: it binds 127.0.0.1 and refuses to run otherwise. Any event the
// gateway sends during the window is printed with its post_type.
import { parseArgs } from 'node:util';
import { WebSocketServer } from 'ws';

const { values } = parseArgs({ options: {
  port: { type: 'string', default: '6199' },
  path: { type: 'string', default: '/ws' },
  action: { type: 'string', default: 'get_status' },
  params: { type: 'string', default: '{}' },
  waitMs: { type: 'string', default: '15000' }
} });

let params;
try { params = JSON.parse(values.params); } catch { console.error('params must be JSON'); process.exit(2); }
const waitMs = Number(values.waitMs);
if (!Number.isSafeInteger(waitMs) || waitMs < 1000 || waitMs > 21600000) { console.error('waitMs out of range'); process.exit(2); }

const server = new WebSocketServer({ host: '127.0.0.1', port: Number(values.port), path: values.path });
const sockets = new Map();
let answered = false;

server.on('connection', (ws, request) => {
  const id = sockets.size + 1;
  sockets.set(id, ws);
  console.log(JSON.stringify({ connected: id, self_id: request.headers['x-self-id'] ?? null,
    role: request.headers['x-client-role'] ?? null, authorized: /^Bearer .+/.test(request.headers.authorization ?? '') }));
  // One action per connection: the gateway keeps the socket alive, so answering
  // twice would confuse the echo bookkeeping in the log the operator reads.
  if (answered || values.action === 'none') return;
  answered = true;
  ws.send(JSON.stringify({ action: values.action, params, echo: `probe-${Date.now()}` }));
  ws.on('message', raw => {
    let packet;
    try { packet = JSON.parse(raw.toString()); } catch { console.log(JSON.stringify({ unparsed: String(raw).slice(0, 200) })); return; }
    if (packet.echo) { console.log(JSON.stringify({ response: packet }, null, 2)); }
    else console.log(JSON.stringify({ event: packet }));
  });
});

setTimeout(() => {
  console.log(JSON.stringify({ done: true, answered, connections: sockets.size }));
  for (const ws of server.clients) ws.terminate();
  server.close(() => process.exit(values.action === 'none' ? 0 : answered ? 0 : 3));
}, waitMs);

process.on('SIGINT', () => { for (const ws of server.clients) ws.terminate(); server.close(() => process.exit(0)); });
