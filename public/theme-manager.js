// Custom JS runs in a dedicated worker created by an opaque-origin sandbox.
// Only this fixed bootstrap runs in the frame. Pack source travels as data.
function bootstrap() {
  window.onmessage = ({ data: { source, context }, ports: [port] }) => {
    const url = text => URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
    const worker = new Worker(url(`
      import { mount, unmount } from '${url(source)}';
      self.onmessage = async ({ data }) => {
        try {
          if (data === 'stop') await unmount();
          else await mount(Object.freeze({ ...data, setEffect: effect => postMessage({ effect }) }));
          postMessage(data === 'stop' ? 'stopped' : 'ready');
        } catch { postMessage('failed'); }
      };
    `), { type: 'module' });
    worker.onerror = event => { event.preventDefault(); port.postMessage('failed'); };
    worker.onmessage = event => port.postMessage(event.data);
    port.onmessage = () => worker.postMessage('stop');
    worker.postMessage(context);
  };
}

async function startExtension(url, context) {
  const response = await fetch(url);
  if (!response.ok) throw new Error('无法读取主题扩展。');
  const source = await response.text();
  const frame = document.createElement('iframe');
  frame.hidden = true;
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.srcdoc = `<meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:; connect-src 'none'">
    <script>(${bootstrap.toString()})()</script>`;
  const { port1, port2 } = new MessageChannel();
  const root = document.documentElement;
  function close() {
    port1.close();
    frame.remove();
    delete root.dataset.themeEffect;
  }
  function wait(expected, ms) {
    return new Promise((resolve, reject) => {
      const fail = () => reject(new Error('主题扩展启动失败，请检查脚本。'));
      const timer = setTimeout(fail, ms);
      port1.onmessage = ({ data }) => {
        if (typeof data?.effect === 'string' && /^[a-z0-9-]{1,40}$/.test(data.effect)) {
          root.dataset.themeEffect = data.effect;
        } else if (data === expected || data === 'failed') {
          clearTimeout(timer);
          if (data === expected) resolve();
          else fail();
        }
      };
    });
  }
  frame.onload = () => frame.contentWindow.postMessage({ source, context }, '*', [port2]);
  const ready = wait('ready', 3000);
  document.body.append(frame);
  try { await ready; }
  catch (error) { close(); throw error; }
  return async () => {
    const done = wait('stopped', 250);
    port1.postMessage('stop');
    try { await done; } catch { /* Removing the frame terminates a stalled worker. */ }
    close();
  };
}

export function activeTheme(catalog, hash) {
  const id = hash === '#native' ? 'default' : catalog.activeThemeId;
  return catalog.themes.find(t => t.id === id) ?? catalog.themes.find(t => t.id === 'default');
}

function loadSheet(href, sheets) {
  return new Promise((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.media = 'not all';
    link.href = href;
    link.onload = resolve;
    link.onerror = () => reject(new Error('主题样式加载失败。'));
    sheets.push(link);
    document.head.append(link);
  });
}

export function createThemePlayer() {
  const root = document.documentElement;
  const nativeScheme = root.style.colorScheme;
  let current = 'default';
  let dispose;
  root.dataset.cinemaTheme = current;

  async function reset() {
    try { await dispose?.(); }
    finally {
      dispose = undefined;
      current = 'default';
      root.dataset.cinemaTheme = current;
      root.style.colorScheme = nativeScheme;
    }
  }

  return {
    get id() { return current; },
    async apply(theme) {
      if (!theme || theme.id === 'default') return reset();
      if (current === theme.id) return;
      const { id, mode, layout, script, styles } = theme;
      const base = '/themes/custom/' + id + '/';
      const sheets = [];
      let unmount, restoreLayout;
      const cleanup = async () => {
        try { await unmount?.(); }
        finally { restoreLayout?.(); sheets.forEach(sheet => sheet.remove()); }
      };
      try {
        const [frame] = await Promise.all([
          layout === 'letterbox' ? import('./letterbox.js') : null,
          ...styles.map(file => loadSheet(base + file, sheets))
        ]);
        await reset();
        root.dataset.cinemaTheme = id;
        root.style.colorScheme = mode;
        for (const sheet of sheets) sheet.media = 'all';
        if (frame) restoreLayout = frame.fitLetterbox();
        if (script) {
          const ctx = { id, mode, reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches };
          unmount = await startExtension(base + script, ctx);
        }
        current = id;
        dispose = cleanup;
      } catch (error) {
        await cleanup();
        await reset();
        throw error;
      }
    }
  };
}

async function request(path = '', options) {
  const response = await fetch('/api/themes' + path, options);
  const catalog = await response.json();
  if (!response.ok) throw new Error(catalog.error || '无法读取影院主题。');
  return catalog;
}

const post = body => ({
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
});
function size(bytes) {
  const kb = Math.max(1, Math.round(bytes / 1024));
  return kb >= 1024 ? (bytes / 1048576).toFixed(1) + ' MB' : kb + ' KB';
}

function cardTitle(product) {
  const parts = product.name.split(' · ');
  return parts.find(part => /\p{Script=Han}/u.test(part)) ?? parts[0];
}

function control(text, className, handler) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = text;
  button.className = className;
  button.onclick = handler;
  return button;
}

export function installThemes() {
  const player = createThemePlayer();
  const entry = control('皮肤', 'theme-entry', () => open(false));
  entry.id = 'themeButton';
  entry.prepend(document.createElement('span'));
  entry.setAttribute('aria-haspopup', 'dialog');
  entry.setAttribute('aria-controls', 'themeDialog');
  document.querySelector('#viewingSettingsClose').before(entry);
  const dialog = document.createElement('dialog');
  dialog.id = 'themeDialog';
  dialog.setAttribute('aria-labelledby', 'themeTitle');
  dialog.innerHTML = `
    <header>
      <div><small lang="en">OPEN WATCH CINEMA</small><h2 id="themeTitle"></h2></div>
      <button type="button" id="themeRefresh" title="刷新官方皮肤" aria-label="刷新官方皮肤">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7" aria-hidden="true"><path d="M20 9A8.5 8.5 0 1 0 20 15M20 3v6h-6"/></svg>
      </button>
      <button type="button" id="themeClose" aria-label="关闭皮肤面板">×</button>
    </header>
    <p id="themeIntro"></p>
    <div id="themeCards" role="group" aria-label="官方皮肤"></div>
    <div id="themeNotice" role="status"></div>
    <div id="themeWelcome">
      <span id="themeTotal" aria-live="polite"></span>
      <button type="button" id="themeSkip">先用基础外观</button>
      <button type="button" id="themeInstall" disabled>安装所选皮肤</button>
    </div>
    <section id="themeLocal">
      <div id="themeList"></div>
      <div class="theme-import">
        <button type="button" id="themeUpload">＋ 导入本地皮肤</button>
        <input type="file" accept=".zip,.json,.css,.js,.png,.jpg,.jpeg,.webp,.svg,.avif,.woff,.woff2,.ttf,.otf" multiple hidden>
        <span>ZIP 或多选文件 · 最多 8 MiB</span>
      </div>
      <details><summary>如何做一套皮肤</summary>
        <p>把 theme.json 和 theme.css 放在同一层，连同可选素材一起压成 ZIP。导入后立即启用。</p>
        <a href="/theme-guide.md" target="_blank" rel="noopener">查看完整示例与脚本说明 ↗</a>
      </details>
    </section>`;
  document.body.append(dialog);
  const by = id => dialog.querySelector('#' + id);
  const cards = by('themeCards'), list = by('themeList'), info = by('themeNotice');
  const upload = by('themeUpload'), input = dialog.querySelector('input[type=file]');
  const submit = by('themeInstall'), refresh = by('themeRefresh');
  const chosen = new Set();
  const welcomeKey = 'owc-skin-welcome-v1';
  let library, products = [], first = false, busy = false, refreshing = false;
  let pending = Promise.resolve();

  function total() {
    const ordered = [...chosen].map(id => products.find(card => card.id === id));
    const amount = ordered.reduce((sum, item) => sum + item.bytes, 0);
    const usingSkin = player.id !== 'default';
    by('themeSkip').textContent = usingSkin ? '完成' : '先用基础外观';
    by('themeSkip').disabled = busy;
    by('themeTotal').textContent = amount
      ? `已选 ${ordered.length} 套 · ${size(amount)}${usingSkin ? '' : ' · 先用' + cardTitle(ordered[0])}`
      : usingSkin ? '已装好所选皮肤' : '未选择皮肤';
    submit.disabled = busy || !amount;
  }

  function actions(theme) {
    const selected = player.id === theme.id;
    const use = control(selected ? '使用中' : '使用', 'skin-use', () => mutate('/select', post({ id: theme.id })));
    use.dataset.themeId = theme.id;
    use.setAttribute('aria-pressed', String(selected));
    use.setAttribute('aria-label', use.textContent + ' · ' + theme.name);
    use.disabled = selected && location.hash !== '#native';
    if (theme.builtin) return [use];
    const remove = control('移除', 'theme-remove', () => {
      if (confirm('移除「' + theme.name + '」的本地文件？' + (selected ? '将切回基础外观。' : ''))) {
        mutate('/' + theme.id, { method: 'DELETE' });
      }
    });
    remove.setAttribute('aria-label', '移除' + theme.name);
    return [use, remove];
  }

  function render() {
    if (!library) return;
    const installed = new Map(library.themes.map(t => [t.id, t]));
    const active = installed.get(player.id);
    if (active) entry.firstElementChild.style.background = `linear-gradient(120deg,${active.preview[0]},${active.preview.at(-1)})`;
    if (!dialog.open) return;
    for (const id of chosen) {
      if (installed.has(id) || !products.some(p => p.id === id)) chosen.delete(id);
    }
    cards.replaceChildren();
    for (const product of products) {
      const local = installed.get(product.id);
      const pick = first && !local;
      const card = document.createElement(pick ? 'label' : 'article');
      card.className = 'skin-card';
      card.dataset.skin = product.id;
      card.innerHTML = `<img alt=""><div><strong></strong><small></small></div><span class="skin-actions"></span>`;
      card.querySelector('img').src = product.poster;
      card.querySelector('strong').textContent = cardTitle(product);
      card.querySelector('small').textContent = product.subtitle;
      const foot = card.querySelector('.skin-actions');
      if (pick) {
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.value = product.id;
        box.checked = chosen.has(product.id);
        box.onchange = () => {
          if (box.checked) chosen.add(product.id);
          else chosen.delete(product.id);
          total();
        };
        foot.append(size(product.bytes), box);
      } else if (local) {
        foot.append(...actions(local));
      } else {
        const download = control('下载', 'skin-download', () => downloadSkins([product.id]));
        download.setAttribute('aria-label', '下载' + product.name);
        foot.append(download, size(product.bytes));
      }
      installed.delete(product.id);
      cards.append(card);
    }
    list.replaceChildren();
    for (const theme of installed.values()) {
      const row = document.createElement('div');
      row.className = 'theme-row';
      row.innerHTML = '<span class="theme-swatch"></span><strong></strong>';
      row.querySelector('strong').textContent = theme.name;
      row.title = theme.author + ' · ' + theme.version;
      for (const color of theme.preview) {
        const stripe = document.createElement('i');
        stripe.style.backgroundColor = color;
        row.firstChild.append(stripe);
      }
      row.append(...actions(theme));
      list.append(row);
    }
    total();
  }

  async function catalog() {
    if (refreshing) return;
    refreshing = refresh.disabled = true;
    try {
      if (!products.length) {
        products = (await request('/catalog')).skins;
        render();
      }
      const next = await request('/catalog/refresh');
      if (!busy && JSON.stringify(next.skins) !== JSON.stringify(products)) {
        products = next.skins;
        render();
      }
      if (!busy && !info.textContent && next.offline) info.textContent = '正在显示本地目录。已安装的皮肤可以离线使用。';
    } catch {
      if (!busy) info.textContent = '目录暂时无法刷新，稍后可以再试。';
    } finally { refreshing = refresh.disabled = false; }
  }

  function open(welcome) {
    first = welcome;
    chosen.clear();
    by('themeTitle').textContent = first ? '挑选你的影院皮肤' : '影院皮肤';
    by('themeIntro').textContent = first
      ? '可以多选，只下载勾选的皮肤。以后随时能在影院设置里补装。'
      : '下载后可离线使用。移除本地文件后，官方皮肤仍保留在这里。';
    by('themeWelcome').hidden = !first;
    by('themeLocal').hidden = first;
    info.textContent = location.hash === '#native' ? '已临时切到基础外观，选用皮肤可退出应急模式。' : '';
    dialog.showModal();
    render();
    void catalog();
  }

  async function apply(result) {
    library = result;
    try { await player.apply(activeTheme(library, location.hash)); }
    catch (error) { info.textContent = error.message + ' 已临时恢复基础外观。'; }
    render();
  }
  function exitRecovery() {
    if (location.hash === '#native') history.replaceState(history.state, '', location.pathname + location.search);
  }
  function enqueue(task) {
    pending = pending.then(task).catch(error => { info.textContent = error.message; });
    return pending;
  }
  function sync() { return enqueue(async () => apply(await request())); }

  function run(task) {
    if (busy) return;
    busy = cards.inert = list.inert = upload.disabled = true;
    info.textContent = '';
    total();
    enqueue(async () => {
      try { await task(); }
      finally {
        busy = cards.inert = list.inert = upload.disabled = false;
        total();
      }
    });
  }
  function mutate(path, options) {
    run(async () => {
      const result = await request(path, options);
      if (path === '/select' || path === '/upload') exitRecovery();
      await apply(result);
    });
  }
  function downloadSkins(ids) {
    // First-run activates the first successful choice. A later download never
    // changes the current skin. Keep successes if another download fails.
    const initial = first;
    const order = ids.map(id => products.find(p => p.id === id));
    run(async () => {
      let activated = player.id !== 'default';
      const errors = [];
      for (const product of order) {
        const activate = initial && !activated;
        info.textContent = '正在下载「' + product.name + '」…';
        try {
          const result = await request('/install', post({ id: product.id, sha256: product.sha256, activate }));
          await apply(result);
          if (activate) activated = true;
        } catch (error) { errors.push(product.name + ' · ' + error.message); }
      }
      if (errors.length) info.textContent = errors.join('　');
      else if (initial && first) dialog.close();
      else info.textContent = '已安装，点「使用」即可换肤。';
    });
  }

  by('themeClose').onclick = by('themeSkip').onclick = () => dialog.close();
  refresh.onclick = () => { info.textContent = ''; void catalog(); };
  submit.onclick = () => downloadSkins([...chosen]);
  upload.onclick = () => input.click();
  input.onchange = () => {
    if (!input.files.length) return;
    const data = new FormData();
    for (const file of input.files) data.append('files', file);
    input.value = '';
    mutate('/upload', { method: 'POST', body: data });
  };
  window.addEventListener('hashchange', sync);
  window.addEventListener('cinema-themes', sync);
  const ready = sync();
  return {
    async welcome(done) {
      await ready;
      if (!library?.firstRun || location.hash === '#native' || localStorage.getItem(welcomeKey) ||
          document.querySelector('dialog[open]')) return done();
      dialog.addEventListener('close', () => {
        localStorage.setItem(welcomeKey, 'seen');
        done();
      }, { once: true });
      open(true);
    }
  };
}
