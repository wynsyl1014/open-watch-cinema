import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { check, MAX_UPLOAD, readThemeZip } from './archive.mjs';
import { validId, validatePack } from './pack.mjs';
import bundled from './catalog.json' with { type: 'json' };

const release = 'https://github.com/wynsyl1014/open-watch-cinema/releases/download/cinema-themes/';
const catalogLimit = 512 * 1024;

export function validateCatalog(data) {
  check(data?.schema === 1 && Array.isArray(data.skins) && data.skins.length > 0, '皮肤目录格式不正确。');
  const ids = new Set(['default']);
  return data.skins.map(({ id, name, subtitle, version, bytes, sha256, poster }) => {
    check(validId(id) && !ids.has(id), '皮肤目录中有无效或重复的标识。');
    ids.add(id);
    check([name, subtitle, version].every(s => typeof s === 'string' && s.trim() && s.length <= 100)
      && Number.isInteger(bytes) && bytes > 0 && bytes <= MAX_UPLOAD
      && typeof sha256 === 'string' && /^[a-f0-9]{64}$/.test(sha256)
      && typeof poster === 'string' && poster.length <= 48000 && /^data:image\/(webp|jpeg);base64,[\w+/]+=*$/.test(poster),
    '皮肤目录缺少有效的缩略图、大小或校验信息。');
    return { id, name, subtitle, version, bytes, sha256, poster };
  });
}

// Only the project release and an optional local pack directory can supply assets.
// Requests and catalogs select an id, never a file path or URL.
export function createSkinStore({ directory, request = fetch } = {}) {
  let cards = validateCatalog(bundled);
  async function asset(file, limit) {
    if (directory) {
      const path = join(directory, file);
      check((await stat(path)).size <= limit, '皮肤文件过大。', 413);
      return readFile(path);
    }
    const response = await request(release + file, {
      signal: AbortSignal.timeout(file === 'catalog.json' ? 6000 : 30000),
      credentials: 'omit'
    });
    check(response.ok, '暂时连接不上皮肤商店，请稍后重试。', 502);
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body) {
      length += chunk.length;
      check(length <= limit, '皮肤文件过大。', 413);
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  return {
    get cards() { return cards; },
    async refresh() {
      const raw = await asset('catalog.json', catalogLimit);
      const next = validateCatalog(JSON.parse(raw.toString('utf8')));
      // Keep published cards in place, even during a partial catalog rollout.
      const byId = new Map(cards.map(card => [card.id, card]));
      for (const card of next) byId.set(card.id, card);
      cards = [...byId.values()];
      return cards;
    },
    async download(id, digest) {
      const card = cards.find(item => item.id === id);
      check(card, '皮肤不在官方目录中。', 404);
      check(card.sha256 === digest, '目录已更新，请刷新后重新选择。', 409);
      const data = await asset(id + '.zip', card.bytes);
      check(data.length === card.bytes && createHash('sha256').update(data).digest('hex') === card.sha256,
        '下载的皮肤包与目录不一致，请刷新后重试。', 422);
      const files = readThemeZip(data);
      const theme = validatePack(files);
      check(theme.id === id && theme.version === card.version && !theme.script,
        '皮肤包与清单不符，或包含商店不支持的脚本。', 422);
      return files;
    }
  };
}
