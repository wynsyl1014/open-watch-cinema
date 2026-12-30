// One video owns playback across all themes, including the browser's controls.
const video = document.querySelector('#videoPlayer');
const bar = document.querySelector('#playbackControls');
const native = document.querySelector('#nativePlaybackControls');
const preference = 'owc-native-playback-controls';
const [seek, volume] = bar.querySelectorAll('input');
const [now, end] = bar.querySelectorAll('time');
const speed = bar.querySelector('select');
const play = bar.querySelector('[data-playback-action="play"]');
const sound = bar.querySelector('[data-playback-action="sound"]');
const shapes = {
  play: 'M6 4Q6 2 8 3L21 11Q22 12 21 13L8 21Q6 22 6 20Z',
  pause: 'M6 4h3v16H6zM15 4h3v16h-3z',
  back: 'M8 2 3 6l5 4M3 6h10a8 8 0 1 1-7 12',
  next: 'M16 2l5 4-5 4m5-4H11a8 8 0 1 0 7 12',
  muted: 'M3 9h4l6-5v16l-6-5H3Z M17 10l5 5m0-5-5 5',
  sound: 'M3 9h4l6-5v16l-6-5H3Z M16 8q4 4 0 8m3-11q7 7 0 14',
  frame: 'M2 8Q2 6 4 6H7L9 3H15L17 6H20Q22 6 22 8V18Q22 20 20 20H4Q2 20 2 18Z M16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  attach: 'M4 13 14 3a5 5 0 0 1 7 7L10 21a4 4 0 0 1-6-6L15 4m2 4L8 17'
};

function setIcon(button, icon, label) {
  if (button.dataset.icon === icon) return;
  button.dataset.icon = icon;
  button.title = label;
  button.setAttribute('aria-label', label);
  button.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24" width="21" height="21" stroke="currentColor"
    stroke-width="1.7" fill="none" stroke-linejoin="round" stroke-linecap="round"><path d="${shapes[icon]}"/></svg>`;
}

function clock(seconds) {
  const parts = [Math.floor(seconds / 60) % 60, Math.floor(seconds) % 60];
  if (seconds >= 3600) parts.unshift(Math.floor(seconds / 3600));
  return parts.map(n => String(n).padStart(2, '0')).join(':');
}

function updateProgress() {
  if (bar.hidden) return;
  const t = video.currentTime;
  seek.value = t;
  seek.style.setProperty('--level', 100 * t / video.duration + '%');
  const time = clock(t);
  if (now.textContent !== time) now.textContent = time;
  seek.setAttribute('aria-valuetext', time + ' / ' + end.textContent);
}

function updateSound() {
  const silent = video.muted || video.volume === 0;
  volume.value = silent ? 0 : video.volume;
  volume.style.setProperty('--level', volume.value * 100 + '%');
  setIcon(sound, silent ? 'muted' : 'sound', silent ? '打开声音' : '静音');
}

function updatePlay() {
  bar.classList.toggle('paused', video.paused);
  setIcon(play, video.paused ? 'play' : 'pause', video.paused ? '播放' : '暂停');
}

function updateSpeed() {
  const rate = String(video.playbackRate);
  // A browser or media-key extension can choose a rate outside our presets.
  speed.querySelector('[data-extra]')?.remove();
  speed.value = rate;
  if (!speed.value) {
    const option = new Option(rate + '×', rate, false, true);
    option.dataset.extra = '';
    speed.add(option);
  }
}

function updateMode() {
  const d = video.duration;
  const custom = !native.checked && !video.error && Number.isFinite(d) && d > 0;
  bar.hidden = !custom;
  video.controls = !custom;
  if (!custom) return;
  seek.max = d;
  end.textContent = clock(d);
  updateProgress();
  updatePlay();
  updateSound();
  updateSpeed();
}

for (const button of document.querySelectorAll('button[data-playback-action]')) {
  setIcon(button, button.dataset.playbackAction, button.getAttribute('aria-label'));
}
native.checked = localStorage.getItem(preference) === 'true';
native.addEventListener('change', () => {
  updateMode();
  localStorage.setItem(preference, String(native.checked));
});
for (const event of ['loadedmetadata', 'durationchange', 'emptied', 'error']) video.addEventListener(event, updateMode);
for (const event of ['timeupdate', 'seeking', 'seeked']) video.addEventListener(event, updateProgress);
for (const event of ['play', 'pause', 'ended']) video.addEventListener(event, updatePlay);
video.addEventListener('volumechange', updateSound);
video.addEventListener('ratechange', updateSpeed);
updateMode();

function jump(time) {
  video.currentTime = Math.max(0, Math.min(video.duration, time));
}
function toggle() {
  if (video.paused) video.play().catch(updatePlay);
  else video.pause();
}

video.addEventListener('click', () => {
  if (!bar.hidden) toggle();
});
seek.addEventListener('input', () => jump(seek.valueAsNumber));
volume.addEventListener('input', () => {
  video.muted = false;
  video.volume = volume.valueAsNumber;
});
speed.addEventListener('change', () => { video.playbackRate = Number(speed.value); });
bar.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  switch (button.dataset.playbackAction) {
    case 'play': toggle(); break;
    case 'back': jump(video.currentTime - 5); break;
    case 'next': jump(video.currentTime + 5); break;
    case 'frame': captureFrame(); break;
    case 'sound':
      if (video.volume === 0) {
        video.volume = 0.65;
        video.muted = false;
      } else video.muted = !video.muted;
      break;
  }
});

document.addEventListener('keydown', event => {
  if (bar.hidden || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey ||
      event.shiftKey || event.isComposing || !['Space', 'ArrowLeft', 'ArrowRight'].includes(event.code)) return;
  if (event.target.closest('input, textarea, select, [contenteditable], button, a, summary, [role="button"]') ||
      document.querySelector('dialog[open], :popover-open')) return;
  event.preventDefault();
  if (event.code === 'Space') {
    if (!event.repeat) toggle();
  } else jump(video.currentTime + (event.code === 'ArrowRight' ? 5 : -5));
});

// The quick-message footer stays mounted while skins and message lists change.
const tools = document.querySelector('#letterboxTools');
const menu = document.querySelector('#quickMessagePopover');
const fileInput = tools.querySelector('input');
tools.querySelector('[data-playback-action="frame"]').onclick = () => {
  menu.hidePopover();
  captureFrame();
};
tools.querySelector('[data-playback-action="attach"]').onclick = () => {
  menu.hidePopover();
  fileInput.click();
};
fileInput.onchange = () => {
  const file = fileInput.files[0];
  if (file) showLocalImage(file, file.name);
  fileInput.value = '';
};

const preview = document.createElement('dialog');
preview.id = 'playbackPreview';
preview.className = 'ai-subtitle-dialog';
preview.setAttribute('aria-label', '本地预览');
preview.innerHTML = `<img alt="本地图片预览"><p></p><div><a download>保存图片</a>
  <button type="button">定位到此帧</button><button type="button">关闭</button></div>`;
document.querySelector('#cinemaWorkspace').append(preview);
const image = preview.querySelector('img');
const save = preview.querySelector('a');
const [locate, close] = preview.querySelectorAll('button');
let targetTime;
close.onclick = () => preview.close();
locate.onclick = () => {
  jump(targetTime);
  preview.close();
};
preview.onclose = () => {
  if (save.href) URL.revokeObjectURL(save.href);
  save.removeAttribute('href');
  image.removeAttribute('src');
};
image.onerror = () => {
  image.hidden = save.hidden = true;
  preview.querySelector('p').textContent = '无法预览这张图片。';
};
video.addEventListener('emptied', () => preview.close());

function showLocalImage(blob, title, time = null) {
  targetTime = time;
  locate.hidden = time === null || !blob;
  image.hidden = save.hidden = !blob;
  if (blob) {
    image.src = save.href = URL.createObjectURL(blob);
    save.download = title;
  }
  preview.querySelector('p').textContent = title + '　·　仅本机可见';
  preview.showModal();
}

function captureFrame() {
  const t = video.currentTime;
  const source = video.currentSrc;
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const failed = () => showLocalImage(null, '当前视频暂时无法截帧');
  if (video.readyState < 2) return failed();
  try {
    canvas.getContext('2d').drawImage(video, 0, 0);
    canvas.toBlob(blob => {
      if (source !== video.currentSrc || preview.open) return;
      if (blob) showLocalImage(blob, 'OWC-' + clock(t).replaceAll(':', '-') + '.png', t);
      else failed();
    });
  } catch { failed(); }
}
