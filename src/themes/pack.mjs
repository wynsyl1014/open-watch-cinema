import { extname, posix } from 'node:path';
import { check, safePath } from './archive.mjs';

export const types = new Map(Object.entries({
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.avif': 'image/avif',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf'
}));

export const validId = id => typeof id === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(id)
  && safePath(id) && id !== 'custom';
const utf8 = new TextDecoder('utf-8', { fatal: true });

export function manifest(bytes, builtin) {
  check(bytes?.length && bytes.length <= 16384, '请提供不超过 16 KiB 的 theme.json。');
  const meta = JSON.parse(utf8.decode(bytes));
  check(validId(meta?.id), '主题 id 应以小写字母开头，只用小写字母、数字和短横线。');
  const { id, name, subtitle, author, version, mode, preview, styles, script } = meta;
  check([name, subtitle, author, version].every(s => typeof s === 'string' && s.trim() && s.length <= 100),
    '请填写主题名称、副标题、作者与版本。');
  check(['dark', 'light'].includes(mode), 'mode 应为 dark 或 light。');
  check(Array.isArray(preview) && preview.length >= 1 && preview.length <= 8
    && preview.every(c => typeof c === 'string' && /^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(c)), '请提供 1 至 8 个十六进制预览色。');
  check(Array.isArray(styles) && styles.length <= 12 && new Set(styles).size === styles.length
    && styles.every(s => safePath(s) && extname(s) === '.css')
    && (styles.length || (builtin && id === 'default')), 'styles 应列出包内的 CSS 文件。');
  check(script === undefined || (safePath(script) && extname(script) === '.js'), 'script 应指向包内的 JS 文件。');
  const layout = meta.layout === 'letterbox' ? 'letterbox' : undefined;
  return { id, name, subtitle, author, version, mode, preview, styles, script, layout, builtin };
}

// Restrict third-party sheets to flat, explicitly scoped rules. Keep CSS names
// local as well: a global @import or a second unscoped selector defeats a prefix.
function validateStyle(css, id, file, files) {
  const scope = 'html[data-cinema-theme="' + id + '"]';
  const syntax = '请使用带 ' + scope + ' 前缀的独立规则、包内素材和受支持的 CSS 语法。';
  check(!/[\\\0\f]/.test(css), syntax);
  const stack = ['sheet'];
  let chunk = '', clean = '', depth = 0, rules = 0;
  const tokens = /\/\*[\s\S]*?\*\/|"[^"\r\n]*"|'[^'\r\n]*'|[{}()@,;'"|]|[^{}()@,;'"|/]+|\//g;
  for (const [token] of css.matchAll(tokens)) {
    if (token.startsWith('/*')) continue;
    clean += token;
    const group = stack.at(-1);
    check(token !== '"' && token !== "'" && token !== '|', syntax);
    if (token === '(') depth++;
    if (token === ')') check(--depth >= 0, syntax);
    if (token === '{') {
      check(!depth && group !== 'body' && stack.length < 12, syntax);
      const header = chunk.trim();
      if (group === 'frames') {
        check(/^(?:from|to|\d+(?:\.\d+)?%)(?:\s*,\s*(?:from|to|\d+(?:\.\d+)?%))*$/.test(header), syntax);
        stack.push('body');
      } else if (/^@(media|supports|container)\b[^@;]*$/.test(header)) {
        stack.push('sheet');
      } else if (header === '@font-face') {
        stack.push('body');
      } else if (header.startsWith('@keyframes ' + id + '-') && /^@keyframes [\w-]+$/.test(header)) {
        stack.push('frames');
      } else {
        check(!header.includes('@') && header.split('\0').every(s => s.trim().startsWith(scope)), syntax);
        stack.push('body');
        rules++;
      }
      chunk = '';
    } else if (token === '}') {
      check(!depth && stack.length > 1 && (group === 'body' || !chunk.trim()), syntax);
      stack.pop();
      chunk = '';
    } else {
      check((token !== ';' || group === 'body') && (token !== '@' || group === 'sheet'), syntax);
      chunk += token === ',' && !depth && group === 'sheet' ? '\0' : token;
    }
  }
  check(stack.length === 1 && !chunk.trim() && rules, syntax);
  const rest = clean.replace(/url\(([^()]*)\)/gi, (_, value) => {
    const path = value.trim().replace(/^(["'])(.*)\1$/, '$2').replace(/^\.\//, '');
    const asset = posix.join(posix.dirname(file), path);
    check(safePath(path) && files.has(asset) && /^(image|font)\//.test(types.get(extname(asset))), '请检查包内素材路径。');
    return '';
  });
  check(!/(?:url|src|image-set|image|cross-fade|paint|element)\s*\(/i.test(rest), '只支持指向包内素材的 url()。');
}

export function validatePack(files, builtin = false) {
  const theme = manifest(files.get('theme.json'), builtin);
  const { id, styles, script } = theme;
  for (const path of [...styles, ...(script ? [script] : [])]) {
    check(files.has(path), '清单中列出的文件不存在。');
  }
  for (const [path, bytes] of files) {
    if (path === 'theme.json') continue;
    const ext = extname(path);
    check(safePath(path) && types.has(ext), '主题包含不支持的文件类型或路径。');
    if (ext === '.css') {
      check(styles.includes(path) && bytes.length <= 512 * 1024, '请在 styles 中列出所有样式，单个样式不能超过 512 KiB。');
      if (!builtin) validateStyle(utf8.decode(bytes), id, path, files);
    } else if (ext === '.js') {
      check(script === path && bytes.length <= 128 * 1024, '仅允许清单中的单个脚本，最多 128 KiB。');
      const source = utf8.decode(bytes);
      const hooks = new Set(Array.from(source.matchAll(/export\s+(?:async\s+)?function\s+(mount|unmount)\s*\(/g), m => m[1]));
      check(hooks.size === 2, '脚本需导出 mount(ctx) 和 unmount() 函数。');
    }
  }
  return theme;
}
