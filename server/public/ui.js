// Shared page helpers: full screen and the long-press guard.

const fsBtn = document.querySelector('#fs');
const isFs = () => Boolean(document.fullscreenElement || document.webkitFullscreenElement);

function paintFs() {
  if (!fsBtn) return;
  const on = isFs() || document.body.classList.contains('fs-fallback');
  fsBtn.textContent = on ? '⤢' : '⛶';
  fsBtn.setAttribute('aria-label', on ? 'Exit full screen' : 'Full screen');
  fsBtn.title = on ? 'Exit full screen' : 'Full screen';
}

async function toggleFullScreen() {
  if (document.body.classList.contains('fs-fallback')) {
    document.body.classList.remove('fs-fallback');
    paintFs();
    return;
  }
  const root = document.documentElement;
  const request = root.requestFullscreen || root.webkitRequestFullscreen;
  try {
    if (isFs()) {
      await (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    } else {
      if (!request) throw new Error('no full screen');
      await request.call(root);
    }
  } catch {
    // Some WebViews refuse the browser API. Hide the page chrome instead.
    document.body.classList.toggle('fs-fallback');
  }
  paintFs();
}

if (fsBtn) {
  fsBtn.addEventListener('click', toggleFullScreen);
  document.addEventListener('fullscreenchange', paintFs);
  document.addEventListener('webkitfullscreenchange', paintFs);
  paintFs();
}

// Back links that use browser history hide themselves when there is no history.
for (const el of document.querySelectorAll('[data-back="history"]')) {
  if (history.length <= 1) {
    el.style.display = 'none';
    continue;
  }
  el.addEventListener('click', (event) => {
    event.preventDefault();
    history.back();
  });
}

// Long press on a button or a game board must not open the copy/paste menu.
document.addEventListener('contextmenu', (event) => {
  if (!event.target.closest('input, textarea, .msgs, .chat, .code')) event.preventDefault();
});

// Stop the text-selection handles on game controls.
document.addEventListener('selectstart', (event) => {
  if (event.target.closest('button, a, canvas, .pad, .game, .iconbtn')) event.preventDefault();
});
