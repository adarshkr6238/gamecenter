// Shared page helpers: full screen, install, offline shell and the long-press guard.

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

// ---------------------------------------------------------------- install
// The same site installs as an app on Android, iPhone/iPad, Windows, macOS and
// Linux. Chromium browsers fire beforeinstallprompt. iOS Safari has no prompt,
// so it gets a short how-to.

const standalone = () =>
  matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches || navigator.standalone === true;
const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isChromium = /Chrome\/|Chromium\/|Edg\//.test(navigator.userAgent) && !/OPR\//.test(navigator.userAgent);

const installBtn = document.createElement('button');
installBtn.type = 'button';
installBtn.id = 'install';
installBtn.className = 'iconbtn wide';
installBtn.textContent = 'Install';
installBtn.hidden = true;
const rightBar = document.querySelector('.topbar .tb-right');
if (rightBar) rightBar.insertBefore(installBtn, rightBar.firstChild);

let installPrompt = null;

function showInstallTip() {
  if (document.querySelector('.installtip')) return;
  const tip = document.createElement('div');
  tip.className = 'installtip';
  // Show both steps: they fit every browser, and a phone needs no guessing.
  const steps =
    '<b>iPhone/iPad:</b> tap Share, then Add to Home Screen. <b>Other browsers:</b> open the menu, then Install app.';
  tip.innerHTML = `<span>${steps}</span><button type="button" class="ghost">OK</button>`;
  tip.querySelector('button').onclick = () => tip.remove();
  document.body.appendChild(tip);
}

addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  installPrompt = event;
  if (!standalone()) installBtn.hidden = false;
});

addEventListener('appinstalled', () => {
  installPrompt = null;
  installBtn.hidden = true;
});

// iOS Safari and desktop Chromium have no reliable prompt event, so show the
// button and explain the steps. Browsers that cannot install stay clean.
if ((isIos || isChromium) && !standalone()) installBtn.hidden = false;

installBtn.addEventListener('click', async () => {
  if (installPrompt) {
    installPrompt.prompt();
    await installPrompt.userChoice.catch(() => null);
    installPrompt = null;
    installBtn.hidden = true;
    return;
  }
  showInstallTip();
});

// ---------------------------------------------------------------- offline shell

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
  });
}
