// Build a portable, minimal QEMU directory from the MSYS2 package repository.
import fs from 'node:fs';
import path from 'node:path';
import { zstdDecompressSync, gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';

const root = path.resolve('data/signer-env'), downloads = path.join(root, 'downloads');
function* tarEntries(file) {
  const compressed = fs.readFileSync(file);
  const b = compressed[0] === 0x1f ? gunzipSync(compressed) : zstdDecompressSync(compressed, { maxOutputLength: 1500 * 1024 * 1024 });
  for (let i = 0; i + 512 <= b.length;) {
    const name = b.subarray(i, i + 100).toString().replace(/\0.*$/s, '');
    const size = parseInt(b.subarray(i + 124, i + 136).toString(), 8) || 0;
    if (!name) break;
    yield { name, kind: b[i + 156], link: b.subarray(i + 157, i + 257).toString().replace(/\0.*$/s, ''), body: b.subarray(i + 512, i + 512 + size) };
    i += 512 + Math.ceil(size / 512) * 512;
  }
}
const desc = body => Object.fromEntries(body.toString().trim().split('\n\n').map(s => {
  const [key, ...value] = s.split('\n'); return [key.replaceAll('%', ''), value];
}));
const packages = new Map();
for (const entry of tarEntries(path.join(downloads, 'ucrt64.db'))) {
  if (entry.name.endsWith('/desc')) { const p = desc(entry.body); packages.set(p.NAME[0], p); }
}
const [mode, ...names] = process.argv.slice(2);
if (mode === 'plan') {
  const wanted = new Set(names.map(x => `mingw-w64-ucrt-x86_64-${x}`));
  const result = [...wanted].map(name => {
    const p = packages.get(name); if (!p) throw new Error(`Unknown package ${name}`);
    return { name, file: p.FILENAME[0], sha256: p.SHA256SUM[0], size: Number(p.CSIZE[0]),
      url: `https://mirrors.tuna.tsinghua.edu.cn/msys2/mingw/ucrt64/${p.FILENAME[0]}` };
  });
  fs.writeFileSync(path.join(root, 'package-plan.json'), JSON.stringify(result, null, 2));
  const lockFile = path.join(root, 'package-lock.json');
  const locked = fs.existsSync(lockFile) ? JSON.parse(fs.readFileSync(lockFile)) : [];
  fs.writeFileSync(lockFile, JSON.stringify([...new Map([...locked, ...result].map(p => [p.name, p])).values()], null, 2));
  console.log(JSON.stringify(result.map(p => ({ name: p.name, size: p.size }))));
} else if (mode === 'extract') {
  const plan = JSON.parse(fs.readFileSync(path.join(root, 'package-plan.json')));
  for (const p of plan) {
    const source = path.join(downloads, p.file);
    if (createHash('sha256').update(fs.readFileSync(source)).digest('hex') !== p.sha256) throw new Error(`Hash mismatch: ${p.name}`);
    const links = [];
    for (const entry of tarEntries(source)) {
      if (!entry.name.startsWith('ucrt64/') || entry.name.includes('..') || entry.name.includes('\\')) continue;
      if (!(entry.name.endsWith('.dll') || /\/qemu-(?:system-x86_64|img)\.exe$/.test(entry.name) ||
        entry.name.startsWith('ucrt64/share/qemu/') || entry.name.startsWith('ucrt64/share/licenses/'))) continue;
      const target = path.join(root, 'tools', entry.name);
      if ([49, 50].includes(entry.kind)) {
        const from = entry.kind === 49 ? path.resolve(root, 'tools', entry.link) : path.resolve(path.dirname(target), entry.link);
        if (!from.startsWith(path.join(root, 'tools') + path.sep)) throw new Error('Archive link leaves tool directory');
        links.push({ from, target }); continue;
      }
      if (entry.kind !== 0 && entry.kind !== 48) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, entry.body);
    }
    for (const { from, target } of links) if (fs.existsSync(from)) { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.copyFileSync(from, target); }
    console.log(`Extracted ${p.name}`);
  }
} else if (mode === 'resolve-dlls') {
  const owners = new Map();
  for (const e of tarEntries(path.join(downloads, 'ucrt64.files'))) {
    if (!e.name.endsWith('/files')) continue;
    const pkg = e.name.split('/')[0];
    for (const line of e.body.toString().split('\n')) if (/^ucrt64\/bin\/[^/]+\.dll$/i.test(line)) owners.set(path.basename(line).toLowerCase(), pkg);
  }
  const dlls = JSON.parse(fs.readFileSync(path.join(root, 'missing-dlls.json')));
  const wanted = new Set();
  for (const dll of dlls) {
    const owner = owners.get(dll.toLowerCase());
    if (!owner) throw new Error(`No repository owner for ${dll}`);
    for (const [name, p] of packages) if (`${name}-${p.VERSION[0]}` === owner) wanted.add(name.replace('mingw-w64-ucrt-x86_64-', ''));
  }
  console.log([...wanted].join(' '));
} else throw new Error('Expected plan, extract or resolve-dlls');
