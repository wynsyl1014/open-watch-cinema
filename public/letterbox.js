export function fitLetterbox() {
  const video = document.querySelector('#videoPlayer');
  const frame = document.querySelector('#screenFrame');
  const bar = document.querySelector('#playbackControls');

  // Fit the carved ledges to the unused letterbox, including after a switch
  // to or from browser controls. The cinema owns the video and the timeline.
  function fit() {
    const { width, height } = frame.getBoundingClientRect();
    const free = video.videoWidth ? height - width * video.videoHeight / video.videoWidth : 0;
    const compact = !bar.hidden && (free < 162 || innerWidth <= 900);
    const spare = bar.hidden ? 0 : Math.max(0, Math.floor((free - (compact ? 66 : 0)) / 2));
    frame.classList.toggle('letterbox-compact', compact);
    frame.style.setProperty('--ledge', Math.min(112, spare) + 'px');
    frame.classList.toggle('letterbox-vault', spare >= 58);
    frame.classList.toggle('letterbox-toolbar', spare < 58 && !bar.hidden);
  }
  const size = new ResizeObserver(fit);
  size.observe(frame);
  const mode = new MutationObserver(fit);
  mode.observe(bar, { attributes: true, attributeFilter: ['hidden'] });
  video.addEventListener('resize', fit);
  fit();

  const tools = document.querySelector('#letterboxTools');
  tools.hidden = false;

  return () => {
    size.disconnect();
    mode.disconnect();
    video.removeEventListener('resize', fit);
    frame.classList.remove('letterbox-compact', 'letterbox-vault', 'letterbox-toolbar');
    frame.style.removeProperty('--ledge');
    tools.hidden = true;
  };
}
