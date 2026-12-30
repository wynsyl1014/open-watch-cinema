import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { crc32, deflateRawSync } from 'node:zlib';
import { createSkinStore } from '../../src/themes/store.mjs';
import { activeTheme } from '../../public/theme-manager.js';

const root = resolve(import.meta.dirname, '../..');
const meta = {
  id: 'moon', name: '月影院', subtitle: 'Luna', mode: 'light', author: 'Cinema',
  version: '1.0', preview: ['#111', '#eeeeee'], styles: ['theme.css']
};
const sheet = 'html[data-cinema-theme="moon"] body { background: #eee }';
const pack = (css = sheet, data = meta) => [['theme.json', JSON.stringify(data)], ['theme.css', css]];

// No platform zip binary required. Allow setting raw names and Unix file modes.
function zip(entries) {
  const files = [], directory = [];
  let offset = 0;
  for (const [path, text, mode = 0o100644] of entries) {
    const name = Buffer.from(path), data = Buffer.from(text), zipped = deflateRawSync(data);
    const local = Buffer.alloc(30), record = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(zipped.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(0x314, 4);
    local.copy(record, 6, 4);
    record.writeUInt16LE(mode, 40);
    record.writeUInt32LE(offset, 42);
    files.push(local, name, zipped);
    directory.push(record, name);
    offset += local.length + name.length + zipped.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, ...directory, end]);
}

async function cinema(t) {
  const data = await mkdtemp(join(tmpdir(), 'owc-theme-'));
  const server = spawn(process.execPath, ['server.mjs'], {
    cwd: root, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, PORT: '0', OPEN_BROWSER: '0', LOCAL_DATA_ROOT: data, OWC_THEME_STORE_DIR: join(data, 'store') }
  });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const exit = once(server, 'exit');
      server.kill();
      await exit;
    }
    await rm(data, { recursive: true, force: true });
  });
  for await (const line of createInterface({ input: server.stdout })) {
    if (line.startsWith('Open: ')) {
      const url = line.slice(6);
      const api = (path = '', options = {}) => fetch(url + '/api/themes' + path, options);
      return {
        data, api, url,
        list: () => api().then(r => r.json()),
        select: id => api('/select', { method: 'POST', body: JSON.stringify({ id }) }),
        upload: entries => api('/upload', { method: 'POST', headers: { 'content-type': 'application/zip' }, body: zip(entries) }),
        remove: id => api('/' + id, { method: 'DELETE' })
      };
    }
  }
  assert.fail('isolated cinema failed to start');
}

test('builtin discovery, selection, durable state, emergency native startup and protection', async t => {
  const { data, list, select, remove, url, api } = await cinema(t);
  const initial = await list();
  assert.equal(initial.activeThemeId, 'default');
  assert.deepEqual(initial.themes.map(p => [p.id, p.builtin]), [['default', true]]);
  assert.equal(initial.firstRun, true);
  assert.equal((await select('giedi-prime')).status, 404);
  assert.equal((await fetch(url + '/themes/giedi-prime/wall.jpg')).status, 404);
  assert.equal((await remove('default')).status, 403);
  await select('default');
  const state = join(data, 'themes/state.json');
  assert.deepEqual(JSON.parse(await readFile(state)), { activeThemeId: 'default' });
  assert.equal((await list()).firstRun, false);
  assert.equal((await api('/select', { method: 'POST', headers: { origin: 'https://example.org' } })).status, 403);
  await writeFile(state, '{"activeThemeId":"missing"}');
  assert.equal((await list()).activeThemeId, 'default');
});

test('ZIP and multipart imports activate, serve nested assets and delete only their own package', async t => {
  const { url, api, list, data, select, remove, upload } = await cinema(t);
  const files = [...pack(sheet.replace('#eee', 'url("art/moon.svg")'), { ...meta, script: 'moon.js' }),
    ['art/moon.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>'],
    ['moon.js', 'export function mount(ctx) { ctx.setEffect("night") } export function unmount() {}']];
  const form = new FormData();
  form.append('files', new Blob([zip(files.map(([path, text]) => ['Moon/' + path, text]))]), 'Moon.zip');
  const res = await api('/upload', { method: 'POST', body: form });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).activeThemeId, 'moon');
  assert.equal((await list()).themes.at(-1).builtin, false);
  const base = url + '/themes/custom/moon/';
  for (const [path, text] of files.slice(1)) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), text);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  }
  assert.equal((await fetch(base + 'theme.json')).status, 404);
  assert.equal((await upload(pack())).status, 409);
  await select('default');
  assert.equal((await (await remove('moon')).json()).activeThemeId, 'default');
  const pair = new FormData();
  for (const [name, text] of pack()) pair.append('files', new Blob([text]), name);
  assert.equal((await api('/upload', { method: 'POST', body: pair })).status, 201);
  assert.equal((await list()).activeThemeId, 'moon');
  assert.equal((await (await remove('moon')).json()).activeThemeId, 'default');
  assert.deepEqual(await readdir(join(data, 'themes')), ['state.json']);
  assert.equal((await fetch(base + 'theme.css')).status, 404);
});

test('unsafe packages cannot change the selection or leave files; disk links are not served', async t => {
  const { url, data, upload, list, select } = await cinema(t);
  await select('default');
  for (const entry of [
    ['../outside.png', 'x'], ['/root.png', 'x'], ['a\\..\\x.css', 'x'],
    ['unsafe.html', 'x'], ['bad.svg', 'x', 0o120777], ['theme.css', sheet], ['old.js', 'x']
  ]) assert.equal((await upload([...pack(), entry])).status, 400, entry[0]);
  for (const entries of [
    pack('body{color:red}'), pack(sheet.replace('body', 'body,html')),
    pack(sheet.replace('#eee', 'url(https://example.com/x)')),
    pack(sheet.replace('#eee', 'url("../out.png")')), pack('@import "x.css";' + sheet),
    pack(sheet, { ...meta, id: '../x' }), pack(sheet, { ...meta, mode: 'bad' }),
    pack(sheet, { ...meta, script: 'missing.js' }), pack(sheet, { ...meta, styles: ['../theme.css'] }),
    pack(sheet, { ...meta, preview: ['bad'] }), [['theme.json', '{']]
  ]) assert.equal((await upload(entries)).status, 400, entries[0][1]);
  assert.equal((await upload(pack(sheet.replace('moon','default'), { ...meta, id: 'default' }))).status, 409);
  assert.equal((await upload([...pack(), ['large.png', Buffer.alloc(16 * 1024 * 1024)]])).status, 413);
  assert.deepEqual(await readdir(join(data, 'themes')), ['state.json']);
  assert.equal((await list()).activeThemeId, 'default');
  assert.equal((await upload(pack())).status, 201);
  await symlink(join(data, 'themes/state.json'), join(data, 'themes/moon/door.css'));
  assert.equal((await fetch(url + '/themes/custom/moon/door.css')).ok, false);
  assert.equal((await list()).activeThemeId, 'default');
});

test('published recipe installs with the original shell and a single shared player', async t => {
  const { url, upload } = await cinema(t);
  const read = async path => (await fetch(url + path)).text();
  const guide = await read('/theme-guide.md');
  const snippets = Array.from(guide.matchAll(/```(json|css|js)\n([^]*?)\n```/g), match => match[2]);
  const [config, css, script] = snippets;
  assert.equal(snippets.length, 3);
  const recipe = JSON.parse(config);
  const response = await upload([...pack(css, { ...recipe, script: 'effect.js' }), ['effect.js', script]]);
  assert.equal(response.status, 201);
  assert.equal((await response.json()).activeThemeId, recipe.id);
  assert.equal(await read('/themes/custom/night-garden/theme.css'), css);
  const shell = await read('/');
  assert.equal(shell.match(/<video\b/g).length, 1);
  assert.equal(shell.match(/id="playbackControls"/g).length, 1);
  assert.match(shell, /id="nativePlaybackControls" type="checkbox"/);
  assert.match(shell, /id="letterboxTools" hidden/);
  assert.equal(shell.match(/data-playback-action="play"/g).length, 1);
  assert.equal(shell.match(/aria-label="影片进度"/g).length, 1);
  for (const file of ['playback-controls.js', 'playback-controls.css']) {
    assert.ok(shell.includes('"/' + file + '"'));
    assert.equal((await fetch(url + '/' + file)).status, 200);
  }
  assert.ok((await read('/app.js')).includes('./theme-manager.js'));
  for (const path of ['/theme-manager.js', '/letterbox.js', '/theme-switcher.css']) {
    assert.equal((await fetch(url + path)).status, 200);
  }
});

function releaseItem(id, entries = pack(sheet.replace('moon', id), { ...meta, id })) {
  const bytes = zip(entries);
  return {
    bytes, card: {
      id, name: id, subtitle: '新装', version: meta.version, bytes: bytes.length,
      poster: 'data:image/jpeg;base64,AA==', sha256: createHash('sha256').update(bytes).digest('hex')
    }
  };
}

test('browsing only requests the catalog, then fetches just the chosen pack from the release', async () => {
  const pink = releaseItem('bonbon-matinee');
  const script = releaseItem('moon', [...pack(sheet, { ...meta, script: 'extra.js' }), ['extra.js', 'export function mount(ctx){} export function unmount(){}']]);
  const log = [];
  let catalog = { schema: 1, skins: [pink.card, script.card] };
  const store = createSkinStore({ request: async url => {
    log.push(url);
    if (url.endsWith('catalog.json')) return Response.json(catalog);
    return new Response(url.endsWith('/moon.zip') ? script.bytes : pink.bytes);
  } });
  const base = 'https://github.com/wynsyl1014/open-watch-cinema/releases/download/cinema-themes/';
  const ids = ['moonlit-cinema', 'giedi-prime', 'bonbon-matinee', 'arden-manor', 'nocturne-academy'];
  assert.deepEqual(store.cards.map(c => c.id), ids);
  assert.deepEqual((await store.refresh()).map(c => c.id), [...ids, 'moon']);
  await assert.rejects(store.download('../evil', pink.card.sha256), { status: 404 });
  await assert.rejects(store.download(pink.card.id, 'obsolete'), { status: 409 });
  assert.deepEqual(log, [base + 'catalog.json']);
  assert.ok((await store.download(pink.card.id, pink.card.sha256)).has('theme.css'));
  assert.deepEqual(log, [base + 'catalog.json', base + 'bonbon-matinee.zip']);
  await assert.rejects(store.download(script.card.id, script.card.sha256), { status: 422 });
  const lastGood = store.cards;
  catalog = { schema: 1, skins: [pink.card, pink.card] };
  await assert.rejects(store.refresh(), { status: 400 });
  assert.equal(store.cards, lastGood);
});

test('install one, add later without switching, remove and reinstall, then switch offline', async t => {
  const { api, list, data, url, select, remove } = await cinema(t);
  const dir = join(data, 'store');
  const candy = releaseItem('bonbon-matinee'), moon = releaseItem('moonlit-cinema');
  const install = (item, activate = false) => api('/install', {
    method: 'POST', body: JSON.stringify({ id: item.card.id, sha256: item.card.sha256, activate })
  });
  const refresh = async () => (await api('/catalog/refresh')).json();
  assert.equal((await refresh()).offline, true);
  await mkdir(dir);
  await writeFile(join(dir, 'catalog.json'), JSON.stringify({ schema: 1, skins: [candy.card, moon.card] }));
  const local = await (await api('/catalog')).json();
  assert.deepEqual(local.skins.map(c => c.id), createSkinStore().cards.map(c => c.id));
  assert.equal(local.skins.find(item => item.id === candy.card.id).sha256, candy.card.sha256);
  await writeFile(join(dir, candy.card.id + '.zip'), candy.bytes);
  assert.equal((await install(candy, true)).status, 201);
  const first = await list();
  assert.equal(first.firstRun, false);
  assert.equal(first.activeThemeId, candy.card.id);
  assert.equal(activeTheme(first, '#native').id, 'default');
  assert.equal(activeTheme(first, '').id, candy.card.id);
  assert.deepEqual(await readdir(join(data, 'themes')), [candy.card.id, 'state.json']);
  assert.equal((await install(candy)).status, 409);
  assert.equal((await install(moon)).status, 502);
  const path = join(dir, moon.card.id + '.zip');
  await writeFile(path, Buffer.alloc(moon.bytes.length));
  assert.equal((await install(moon)).status, 422);
  assert.deepEqual(await list(), first);
  await writeFile(path, moon.bytes);
  assert.equal((await (await install(moon)).json()).activeThemeId, candy.card.id);
  assert.equal((await remove(moon.card.id)).status, 200);
  assert.ok((await (await api('/catalog')).json()).skins.some(c => c.id === moon.card.id));
  assert.equal((await install(moon)).status, 201);
  await rm(dir, { recursive: true });
  assert.equal((await refresh()).offline, true);
  assert.equal((await (await select(moon.card.id)).json()).activeThemeId, moon.card.id);
  assert.equal((await fetch(url + '/themes/custom/moonlit-cinema/theme.css')).status, 200);
  assert.equal((await (await remove(moon.card.id)).json()).activeThemeId, 'default');
  assert.equal((await list()).firstRun, false);
});
