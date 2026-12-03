import net from 'node:net';
import { once } from 'node:events';
const command = process.argv[2] ?? 'status';
if (!['status', 'stop'].includes(command)) throw new Error('Expected status or stop');
const socket = net.connect({ host: '127.0.0.1', port: 22990 });
const timeout = setTimeout(() => socket.destroy(new Error('QMP timed out')), 5000);
let buffer = '', seq = 0;
const pending = new Map();
let ready;
const greeting = new Promise(resolve => { ready = resolve; });
socket.on('data', b => {
  buffer += b;
  let end;
  while ((end = buffer.indexOf('\n')) >= 0) {
    const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
    if (message.QMP) ready();
    if (pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); }
  }
});
const error = once(socket, 'error').then(([e]) => { throw e; });
const call = execute => new Promise(resolve => {
  const id = ++seq; pending.set(id, resolve); socket.write(JSON.stringify({ execute, id }) + '\r\n');
});
try {
  await Promise.race([greeting, error]);
  await Promise.race([call('qmp_capabilities'), error]);
  const name = await Promise.race([call('query-name'), error]);
  if (name.return?.name !== 'neoluna-signer') throw new Error('Unexpected virtual machine');
  console.log(JSON.stringify(await Promise.race([call(command === 'stop' ? 'system_powerdown' : 'query-status'), error])));
} finally { clearTimeout(timeout); socket.destroy(); }
