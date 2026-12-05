import { realpath, open, mkdir, writeFile } from 'node:fs/promises';
import { resolve, relative, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { ApiError, BROWSER_UA } from './util.js';

const invalid = () => new ApiError(1400, 'Media must be a valid supported file inside the configured upload directory, or bounded base64 data', 'INVALID_MEDIA');
export class MediaFiles {
  constructor(root, core, maxBytes = 16 * 1024 * 1024) { this.root = root; this.core = core; this.maxBytes = maxBytes; }
  async read(source) {
    try {
      if (typeof source !== 'string') throw invalid();
      if (source.startsWith('base64://')) {
        const encoded = source.slice(9);
        if (!encoded.length || encoded.length > Math.ceil(this.maxBytes / 3) * 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) throw invalid();
        const bytes = Buffer.from(encoded, 'base64');
        if (!bytes.length || bytes.length > this.maxBytes || bytes.toString('base64') !== encoded) throw invalid();
        return new Int8Array(bytes);
      }
      if (!source || /^[a-z][a-z0-9+.-]*:\/\//i.test(source) || isAbsolute(source)) throw invalid();
      const root = await realpath(this.root), path = await realpath(resolve(root, source)), rel = relative(root, path);
      if (!rel || rel === '..' || rel.startsWith('..\\') || rel.startsWith('../') || isAbsolute(rel)) throw invalid();
      const handle = await open(path, 'r');
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size < 1 || stat.size > this.maxBytes) throw invalid();
        const data = Buffer.alloc(stat.size + 1);
        let size = 0;
        while (size < data.length) { const r = await handle.read(data, size, data.length - size, size); if (!r.bytesRead) break; size += r.bytesRead; }
        if (size !== stat.size) throw invalid();
        return new Int8Array(data.subarray(0, size));
      } finally { await handle.close(); }
    } catch { throw invalid(); }
  }
  async image(source) {
    const bytes = await this.read(source), b = Buffer.from(bytes);
    let format, width, height;
    if (b.length >= 24 && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && b.toString('ascii', 12, 16) === 'IHDR') {
      format = 'PNG'; width = b.readUInt32BE(16); height = b.readUInt32BE(20);
    } else if (b.length >= 10 && /^GIF8[79]a/.test(b.toString('ascii', 0, 6))) {
      format = 'GIF'; width = b.readUInt16LE(6); height = b.readUInt16LE(8);
    } else if (b.length >= 4 && b[0] === 255 && b[1] === 216) {
      for (let i = 2; i + 4 <= b.length;) {
        if (b[i++] !== 255) break;
        while (b[i] === 255) i++;
        const marker = b[i++]; if (marker === 217 || marker === 218) break;
        if (marker === 1 || (marker >= 208 && marker <= 215)) continue;
        if (i + 2 > b.length) break;
        const length = b.readUInt16BE(i); if (length < 2 || i + length > b.length) break;
        if ([192, 193, 194].includes(marker) && length >= 7) {
          format = 'JPEG'; height = b.readUInt16BE(i + 3); width = b.readUInt16BE(i + 5); break;
        }
        i += length;
      }
    }
    if (!format || !width || !height || width > 32768 || height > 32768) throw invalid();
    return { bytes, format: this.core.ImageFormat[format], width, height };
  }
  async downloadImage(value, fetcher = fetch) {
    let reader; const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 10000);
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') ||
          !['qq.com', 'qq.com.cn', 'qpic.cn', 'gtimg.cn'].some(host => url.hostname === host || url.hostname.endsWith(`.${host}`))) throw invalid();
      const response = await fetcher(url, { redirect: 'error', signal: controller.signal,
        headers: { 'User-Agent': BROWSER_UA, Accept: 'image/avif,image/webp,image/*,*/*;q=0.8', 'Accept-Language': 'zh-CN,zh;q=0.9' } });
      if (!response.ok || !response.body) throw invalid();
      reader = response.body.getReader(); const chunks = []; let size = 0;
      while (true) {
        const r = await reader.read(); if (r.done) break;
        size += r.value.length; if (size > this.maxBytes) throw invalid(); chunks.push(Buffer.from(r.value));
      }
      const bytes = Buffer.concat(chunks), image = await this.image(`base64://${bytes.toString('base64')}`);
      const filename = `${createHash('sha256').update(bytes).digest('hex')}.${image.format.name.toLowerCase()}`;
      const root = resolve(this.root, '..', 'downloads'); await mkdir(root, { recursive: true, mode: 0o700 });
      const file = resolve(root, filename);
      try { await writeFile(file, bytes, { flag: 'wx', mode: 0o600 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      return { file, filename, size: bytes.length, url: url.toString(), width: image.width, height: image.height };
    } catch { throw new ApiError(1500, 'Image download or validation failed', 'MEDIA_DOWNLOAD_FAILED'); }
    finally { clearTimeout(timer); await reader?.cancel().catch(() => {}); }
  }
}
