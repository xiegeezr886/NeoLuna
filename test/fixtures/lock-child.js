import { InstanceLock } from '../../src/instance-lock.js';

const lock = new InstanceLock(process.argv[2], process.argv[3] ?? 'gateway');
process.send({ locked: true });
process.on('message', message => {
  if (message === 'close') { lock.close(); process.exit(0); }
});
