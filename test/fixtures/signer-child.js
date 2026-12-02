import * as core from '@acidify/core';
import { createSignProvider } from '../../src/backends/signer.js';

const provider = createSignProvider(core, { url: process.argv[2], format: 'legacy', protocolVersion: 'test-version', timeoutMs: 150,
  unsignedCommands: [] }, () => ({ uin: '10001', guid: '00' }));
// Emulate the core's dangerous catch-and-continue path; neither branch may reach a packet send.
try { await provider.sign('MessageSvc.PbSendMsg', 1, new Int8Array([1, 2, -1])); }
catch { /* A thrown signer error would otherwise be swallowed by the core. */ }
process.stdout.write('PACKET_SEND_REACHED');
