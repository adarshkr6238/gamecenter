// Shared page helpers: the three-dot menu, full screen, install, offline shell
// and the long-press guard.
// Every page keeps one control at the top right: the three-dot button. Back,
// chat, full screen and install sit inside it.

// ---------------------------------------------------------------- menu

const menuPanel = document.createElement('nav');
menuPanel.id = 'gcmenu';
menuPanel.className = 'menu';
menuPanel.hidden = true;
document.body.appendChild(menuPanel);

const menuBtn = document.createElement('button');
menuBtn.type = 'button';
menuBtn.id = 'menuBtn';
menuBtn.className = 'iconbtn';
menuBtn.textContent = '⋮';
menuBtn.setAttribute('aria-label', 'Menu');
menuBtn.setAttribute('aria-haspopup', 'true');
menuBtn.setAttribute('aria-expanded', 'false');

const topbar = document.querySelector('.topbar');
if (topbar) (topbar.querySelector('.tb-right') || topbar).appendChild(menuBtn);

const closeMenu = () => {
  menuPanel.hidden = true;
  menuBtn.setAttribute('aria-expanded', 'false');
};
const openMenu = () => {
  menuPanel.hidden = false;
  menuBtn.setAttribute('aria-expanded', 'true');
};

menuBtn.onclick = (event) => {
  event.stopPropagation();
  if (menuPanel.hidden) openMenu();
  else closeMenu();
};

document.addEventListener('click', (event) => {
  if (menuPanel.hidden) return;
  if (menuPanel.contains(event.target) || event.target === menuBtn) return;
  closeMenu();
});

addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeMenu();
});

function addMenuItem(node) {
  node.classList.add('menu-item');
  menuPanel.appendChild(node);
  return node;
}

window.gcMenu = {
  add: addMenuItem,
  action(label, onSelect, id) {
    const item = document.createElement('button');
    item.type = 'button';
    if (id) item.id = id;
    item.textContent = label;
    item.onclick = () => {
      closeMenu();
      onSelect();
    };
    return addMenuItem(item);
  },
  close: closeMenu,
};

// The back link leaves the top bar and becomes a menu item with a word on it.
for (const link of document.querySelectorAll('.topbar .tb-left .iconbtn')) {
  link.textContent = '‹ Back';
  addMenuItem(link);
}

// ---------------------------------------------------------------- full screen

const fsBtn = document.querySelector('#fs');
const isFs = () => Boolean(document.fullscreenElement || document.webkitFullscreenElement);

// A phone that allows only one screen shape gets landscape for the games.
async function lockLandscape(on) {
  try {
    if (on) {
      if (screen.orientation?.lock) await screen.orientation.lock('landscape');
    } else if (screen.orientation?.unlock) {
      screen.orientation.unlock();
    }
  } catch {
    // A browser that refuses keeps its own shape.
  }
}

function paintFs() {
  if (!fsBtn) return;
  const on = isFs() || document.body.classList.contains('fs-fallback');
  fsBtn.textContent = on ? 'Exit full screen' : 'Full screen';
}

async function toggleFullScreen() {
  if (document.body.classList.contains('fs-fallback')) {
    document.body.classList.remove('fs-fallback');
    lockLandscape(false);
    paintFs();
    return;
  }
  const root = document.documentElement;
  const request = root.requestFullscreen || root.webkitRequestFullscreen;
  try {
    if (isFs()) {
      await (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      lockLandscape(false);
    } else {
      if (!request) throw new Error('no full screen');
      await request.call(root);
      lockLandscape(true);
    }
  } catch {
    // Some WebViews refuse the browser API. Hide the page chrome instead.
    document.body.classList.toggle('fs-fallback');
  }
  paintFs();
}

if (fsBtn) {
  fsBtn.textContent = 'Full screen';
  addMenuItem(fsBtn);
  fsBtn.onclick = () => {
    closeMenu();
    toggleFullScreen();
  };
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
installBtn.textContent = 'Install';
installBtn.hidden = true;
addMenuItem(installBtn);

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
  closeMenu();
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
