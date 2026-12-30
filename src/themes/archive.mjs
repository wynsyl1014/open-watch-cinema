import { crc32, inflateRawSync } from 'node:zlib';

export const MAX_UPLOAD = 8 * 1024 * 1024;
export const MAX_BYTES = 16 * 1024 * 1024;
export const MAX_FILES = 128;
const utf8 = new TextDecoder('utf-8', { fatal: true });

export function check(condition, message = '主题压缩包损坏或格式不受支持。', status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status });
}

// One portable name on both macOS and Windows, with no drive, ADS or device aliases.
export function safePath(name) {
  return typeof name === 'string' && name.length <= 200 && !name.includes('..')
    && name.split('/').every(part => /^[\p{L}\p{N}_-][\p{L}\p{N}\p{M}._ -]*$/u.test(part)
      && !/[. ]$/.test(part) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part));
}

// Read a bounded single-disk ZIP in memory. Never extract using archive paths.
// The central directory gives sizes even for streaming writers (data descriptors).
function unzip(bytes) {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  check(end >= 0 && end + 22 <= bytes.length && end + 22 + bytes.readUInt16LE(end + 20) === bytes.length);
  const count = bytes.readUInt16LE(end + 10);
  check(count && count <= MAX_FILES && bytes.readUInt32LE(end + 4) === 0 && bytes.readUInt16LE(end + 8) === count);
  const start = bytes.readUInt32LE(end + 16);
  check(start + bytes.readUInt32LE(end + 12) === end);
  let pos = start, total = 0;
  const files = [];
  for (let i = 0; i < count; i++) {
    check(pos + 46 <= end && bytes.readUInt32LE(pos) === 0x02014b50);
    const flags = bytes.readUInt16LE(pos + 8), method = bytes.readUInt16LE(pos + 10);
    const checksum = bytes.readUInt32LE(pos + 16);
    const packed = bytes.readUInt32LE(pos + 20), size = bytes.readUInt32LE(pos + 24);
    const length = bytes.readUInt16LE(pos + 28);
    const type = bytes.readUInt16LE(pos + 40) & 0xf000;
    const local = bytes.readUInt32LE(pos + 42);
    const raw = bytes.subarray(pos + 46, pos + 46 + length);
    pos += 46 + length + bytes.readUInt16LE(pos + 30) + bytes.readUInt16LE(pos + 32);
    check(pos <= end && !(flags & ~0x80e) && (method === 0 || method === 8));
    check(local + 30 <= start && bytes.readUInt32LE(local) === 0x04034b50);
    check(bytes.readUInt16LE(local + 6) === flags && bytes.readUInt16LE(local + 8) === method
      && bytes.readUInt16LE(local + 26) === length && raw.equals(bytes.subarray(local + 30, local + 30 + length)));
    const offset = local + 30 + length + bytes.readUInt16LE(local + 28);
    check(offset + packed <= start);
    const name = utf8.decode(raw);
    const dir = name.endsWith('/');
    check(!type || type === (dir ? 0x4000 : 0x8000), '主题包不能包含符号链接或特殊文件。');
    total += size;
    check(total <= MAX_BYTES, '主题包解压后不能超过 16 MiB。', 413);
    // Finder includes AppleDouble companions. Discard only metadata, never extract it.
    const path = dir ? name.slice(0, -1) : name;
    check(safePath(path.replace(/(^|\/)\.DS_Store$/, '$1DS_Store').replace(/(^|\/)\._(?=[^/]+$)/, '$1_')), '主题文件路径无效。');
    if (dir || name.startsWith('__MACOSX/') || /(^|\/)\.DS_Store$/.test(name)) continue;
    const data = bytes.subarray(offset, offset + packed);
    const content = method === 0 ? data : inflateRawSync(data, { maxOutputLength: size || 1 });
    check(content.length === size && crc32(content) === checksum);
    files.push([name, content]);
  }
  check(pos === end);
  return files;
}

export async function readUpload(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    check(length <= MAX_UPLOAD, '上传不能超过 8 MiB。', 413);
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  const type = request.headers['content-type'] || '';
  let entries;
  if (/^multipart\/form-data\s*;/i.test(type)) {
    const form = await new Response(bytes, { headers: { 'content-type': type } }).formData();
    const parts = [...form.values()];
    check(parts.length && parts.length <= MAX_FILES && parts.every(f => f instanceof File), '请选择主题文件。');
    if (parts.length === 1 && /\.zip$/i.test(parts[0].name)) {
      entries = unzip(Buffer.from(await parts[0].arrayBuffer()));
    } else {
      entries = await Promise.all(parts.map(async file => [file.name, Buffer.from(await file.arrayBuffer())]));
    }
  } else {
    check(/^(application\/(zip|x-zip-compressed|octet-stream))($|;)/i.test(type), '请上传 ZIP 或同时选择主题文件。');
    entries = unzip(bytes);
  }
  return collect(entries);
}

export function readThemeZip(bytes) {
  check(bytes.length <= MAX_UPLOAD, '主题包不能超过 8 MiB。', 413);
  return collect(unzip(bytes));
}

function collect(entries) {
  const names = new Set();
  const folder = entries[0]?.[0].split('/')[0] + '/';
  const wrapped = entries.every(([name]) => name.startsWith(folder));
  const files = new Map();
  for (const [path, data] of entries) {
    check(safePath(path), '主题文件路径无效。');
    const name = wrapped ? path.slice(folder.length) : path;
    const key = name.normalize().toLowerCase();
    check(!names.has(key), '主题包中有重复文件。');
    names.add(key);
    files.set(name, data);
  }
  return files;
}
