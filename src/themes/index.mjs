import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { check, MAX_BYTES, MAX_FILES, readUpload, safePath } from './archive.mjs';
import { createSkinStore } from './store.mjs';
import { types, validatePack, validId } from './pack.mjs';

async function exists(path) {
  try { return await lstat(path); }
  catch (err) { if (err.code !== 'ENOENT') throw err; }
}

async function directories(root) {
  const stat = await exists(root);
  if (!stat) return [];
  check(stat.isDirectory(), '主题根目录无效。');
  return (await readdir(root, { withFileTypes: true }))
    .filter(d => d.isDirectory() && validId(d.name)).map(d => d.name).sort();
}

// Never descend through links, including a replaced pack root. Only load the
// requested asset and text needed to validate a directly imported package.
async function readPack(root, id, builtin, asset) {
  check(validId(id) && (await exists(root))?.isDirectory(), '主题不存在。', 404);
  const files = new Map();
  let total = 0;
  async function visit(dir) {
    const folder = join(root, id, dir);
    check((await exists(folder))?.isDirectory(), '主题目录无效。', 404);
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = dir ? dir + '/' + entry.name : entry.name;
      if (entry.name === '.DS_Store' && entry.isFile()) continue;
      check(safePath(path) && !entry.isSymbolicLink(), '主题路径无效。');
      if (entry.isDirectory()) {
        await visit(path);
        continue;
      }
      const file = join(folder, entry.name);
      const stat = await lstat(file);
      total += stat.size;
      check(entry.isFile() && stat.isFile() && stat.nlink === 1 && files.size < MAX_FILES && total <= MAX_BYTES,
        '主题文件无效。');
      const needBytes = path === asset || path === 'theme.json' || /\.(js|css)$/.test(path);
      files.set(path, needBytes ? await readFile(file) : null);
    }
  }
  await visit('');
  const theme = validatePack(files, builtin);
  check(theme.id === id, '主题目录与 id 不一致。');
  return { theme, content: files.get(asset) };
}

export function createThemeRoutes({ publicRoot, dataRoot, sendJson, readJsonBody, localLibraryRequest, changed, directory }) {
  const store = createSkinStore({ directory });
  const builtins = join(publicRoot, 'themes');
  const custom = join(dataRoot, 'themes');
  const state = join(custom, 'state.json');

  async function list() {
    const themes = [];
    const ids = await directories(builtins);
    for (const [root, names] of [[builtins, ids], [custom, await directories(custom)]]) {
      for (const id of names) {
        if (root === custom && ids.includes(id)) continue;
        try { themes.push((await readPack(root, id, root === builtins)).theme); }
        catch { /* A broken package must not prevent recovery with the original player. */ }
      }
    }
    let saved;
    if ((await exists(state))?.isFile()) {
      try { saved = JSON.parse(await readFile(state, 'utf8')).activeThemeId; }
      catch { /* Unreadable preference falls back to the native appearance. */ }
    }
    return {
      themes, activeThemeId: themes.some(t => t.id === saved) ? saved : 'default',
      firstRun: !saved && themes.every(t => t.builtin)
    };
  }

  async function save(activeThemeId, stage) {
    const path = join(stage, 'state.json');
    await writeFile(path, JSON.stringify({ activeThemeId }) + '\n', { flag: 'wx' });
    await rename(path, state);
  }

  async function update(action, id, files, activate) {
    const current = await list();
    const theme = current.themes.find(t => t.id === id);
    if (files) {
      check(!theme && !await exists(join(builtins, id)) && !await exists(join(custom, id)), '主题 id 已存在，请换一个 id。', 409);
    } else {
      check(theme, '找不到这个主题。', 404);
      check(action !== 'delete' || !theme.builtin, '内置主题无法删除。', 403);
    }
    await mkdir(custom, { recursive: true });
    const stage = await mkdtemp(join(custom, '.install-'));
    const pack = join(stage, 'pack');
    const target = join(custom, id);
    try {
      if (action === 'delete') {
        if (current.activeThemeId === id) await save('default', stage);
        await rename(target, pack);
      } else {
        if (files) {
          for (const [name, bytes] of files) {
            const dest = join(pack, name);
            await mkdir(dirname(dest), { recursive: true });
            await writeFile(dest, bytes, { flag: 'wx' });
          }
          await rename(pack, target);
        }
        try { if (activate) await save(id, stage); }
        catch (error) {
          if (files) await rename(target, pack);
          throw error;
        }
      }
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
    changed();
    return list();
  }

  async function serve(pathname, response) {
    const match = /^\/themes\/(custom\/)?([^/]+)\/(.+)$/.exec(pathname);
    check(match, '找不到主题文件。', 404);
    const [, prefix, id, encoded] = match;
    const path = decodeURIComponent(encoded);
    const type = types.get(extname(path));
    check(type && safePath(path) && validId(id), '找不到主题文件。', 404);
    const { content } = await readPack(prefix ? custom : builtins, id, !prefix, path);
    check(content, '找不到主题文件。', 404);
    response.writeHead(200, {
      'Content-Type': type, 'Content-Length': content.length, 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox"
    });
    response.end(content);
  }

  // Serialise changes so concurrent upload, select and removal see the same state.
  let pending = Promise.resolve();
  return async function handleThemeRoutes({ request, response, pathname }) {
    // Check the original target before URL normalization can remove dot segments.
    const routes = /^\/(?:api\/)?themes(?:\/|$)/;
    const raw = request.url.split('?', 1)[0];
    if (!routes.test(pathname) && !routes.test(raw)) return false;
    try {
      check(!/(?:\.\.|\\|%2e|%5c|%2f)/i.test(raw), '主题路径无效。');
      check(localLibraryRequest(request), '请从本机影院管理主题。', 403);
      const method = request.method;
      if (method === 'GET' && pathname.startsWith('/themes/')) {
        await serve(pathname, response);
      } else if (method === 'GET' && pathname === '/api/themes') {
        sendJson(response, 200, await list());
      } else if (method === 'GET' && (pathname === '/api/themes/catalog' || pathname === '/api/themes/catalog/refresh')) {
        // A local mirror can serve a different ZIP for the same card. Use its digest from the first click.
        if (directory || pathname.endsWith('/refresh')) {
          try { sendJson(response, 200, { skins: await store.refresh() }); }
          catch { sendJson(response, 200, { skins: store.cards, offline: true }); }
        } else {
          sendJson(response, 200, { skins: store.cards });
        }
      } else {
        let action, id, files, activate = true;
        if (method === 'POST' && pathname === '/api/themes/upload') {
          action = 'upload';
          files = await readUpload(request);
          id = validatePack(files).id;
        } else if (method === 'POST' && pathname === '/api/themes/install') {
          action = 'install';
          const choice = await readJsonBody(request);
          id = choice?.id;
          activate = choice?.activate === true;
          check(validId(id), '无效的皮肤标识。');
          check(!(await list()).themes.some(t => t.id === id), '皮肤已安装。', 409);
          try { files = await store.download(id, choice.sha256); }
          catch (error) {
            if (error.status) throw error;
            check(false, '皮肤下载失败，请检查连接后重试。', 502);
          }
        } else if (method === 'POST' && pathname === '/api/themes/select') {
          action = 'select';
          id = (await readJsonBody(request))?.id;
        } else if (method === 'DELETE' && /^\/api\/themes\/[^/]+$/.test(pathname)) {
          action = 'delete';
          id = pathname.split('/').pop();
        } else {
          check(false, '找不到主题操作。', 404);
        }
        check(validId(id), '无效的主题 id。');
        const result = pending.then(() => update(action, id, files, activate));
        pending = result.catch(() => {});
        sendJson(response, files ? 201 : 200, await result);
      }
    } catch (err) {
      sendJson(response, err.status || 400, { error: err.status ? err.message : '主题读取失败，请检查文件、清单与压缩格式。' });
    }
    return true;
  };
}
