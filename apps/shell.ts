import { mountHeaderMusicPlayer } from './shared/music_player.js';

// Lecteur audio persistant unique dans le shell : zéro coupure sonore entre toutes les pages !
mountHeaderMusicPlayer();

const frame = document.getElementById('app-frame') as HTMLIFrameElement;
const nav = document.getElementById('shell-nav') as HTMLElement;
const statusBadge = document.getElementById('shell-status-badge') as HTMLElement;

const DEFAULT_ROUTE = '/bibliotheque.html';

/** Répertoire racine du shell (ex. "/" ou "/projet-fusee/") pour fonctionner aussi sous GitHub Pages. */
const SHELL_BASE_DIR = (() => {
  const p = window.location.pathname;
  if (p.endsWith('/index.html')) return p.slice(0, -'index.html'.length);
  return p.endsWith('/') ? p : `${p}/`;
})();

function toFrameUrl(normRoute: string): string {
  const rel = normRoute.startsWith('/') ? normRoute.slice(1) : normRoute;
  return new URL(rel, `${window.location.origin}${SHELL_BASE_DIR}`).href;
}

function normalizeRoute(raw: string): string {
  let clean = raw.trim();
  if (clean.startsWith('#')) clean = clean.slice(1);
  if (SHELL_BASE_DIR !== '/' && clean.startsWith(SHELL_BASE_DIR)) {
    clean = '/' + clean.slice(SHELL_BASE_DIR.length);
  }
  if (!clean || clean === '/' || clean === '/index.html' || clean === './index.html') {
    return DEFAULT_ROUTE;
  }
  if (clean.startsWith('./')) clean = '/' + clean.slice(2);
  if (!clean.startsWith('/')) clean = '/' + clean;
  if (clean === '/' || clean.startsWith('/index.html')) {
    const qIdx = clean.indexOf('?');
    return DEFAULT_ROUTE + (qIdx >= 0 ? clean.slice(qIdx) : '');
  }
  return clean;
}

function activeNavKeyFor(route: string): string {
  if (route.startsWith('/etude/')) return 'etude';
  if (route.startsWith('/tracabilite/')) return 'tracabilite';
  if (route.startsWith('/physiques/')) return 'physiques';
  if (route.startsWith('/verification/')) return 'verification';
  if (route.startsWith('/reglage/')) return 'reglage';
  if (route.startsWith('/bibliotheque.html')) return 'bibliotheque';
  return '';
}

function updateActiveTab(route: string): void {
  const key = activeNavKeyFor(route);
  nav.querySelectorAll<HTMLAnchorElement>('a[data-nav]').forEach((a) => {
    a.classList.toggle('active', a.dataset.nav === key);
  });
}

let currentRoute = DEFAULT_ROUTE;

function navigateFrame(route: string, updateHash = true): void {
  const norm = normalizeRoute(route);
  currentRoute = norm;
  updateActiveTab(norm);
  if (updateHash) {
    const targetHash = `#${norm}`;
    if (window.location.hash !== targetHash) {
      window.location.hash = targetHash;
    }
  }
  frame.src = toFrameUrl(norm);
}

// Clics sur les onglets du header : change uniquement l'iframe, jamais le shell audio
nav.querySelectorAll<HTMLAnchorElement>('a[data-nav]').forEach((a) => {
  a.addEventListener('click', (ev) => {
    ev.preventDefault();
    const href = a.getAttribute('href') ?? DEFAULT_ROUTE;
    navigateFrame(href, true);
  });
});

// Écoute des messages envoyés par les pages enfants (synchro route + badges)
window.addEventListener('message', (ev) => {
  if (ev.origin !== window.location.origin) return;
  const data = ev.data as
    | { type: 'pf-route'; pathname: string; search: string; title?: string }
    | { type: 'pf-badge'; text: string; variant?: 'ok' | 'err' | '' }
    | undefined;
  if (!data || typeof data !== 'object') return;

  if (data.type === 'pf-route') {
    const route = normalizeRoute(`${data.pathname}${data.search || ''}`);
    currentRoute = route;
    updateActiveTab(route);
    if (data.title) document.title = data.title;
    const targetHash = `#${route}`;
    if (window.location.hash !== targetHash) {
      window.history.replaceState(null, '', targetHash);
    }
  } else if (data.type === 'pf-badge' && data.text) {
    statusBadge.textContent = data.text;
    statusBadge.className = `badge ${data.variant ?? 'ok'}`;
  }
});

// Garde-fou : si une navigation interne pointe vers / ou /index.html, redirige l'iframe vers /bibliotheque.html
frame.addEventListener('load', () => {
  try {
    const loc = frame.contentWindow?.location;
    if (!loc) return;
    if (loc.pathname === SHELL_BASE_DIR || loc.pathname === `${SHELL_BASE_DIR}index.html` || loc.pathname === '/' || loc.pathname === '/index.html') {
      frame.src = toFrameUrl(DEFAULT_ROUTE + loc.search);
    }
  } catch {
    // ignore cross-origin
  }
});

// Boutons Précédent / Suivant du navigateur via hash
window.addEventListener('hashchange', () => {
  const fromHash = normalizeRoute(window.location.hash || DEFAULT_ROUTE);
  if (fromHash !== currentRoute) {
    navigateFrame(fromHash, false);
  }
});

// Démarrage : honore un éventuel hash initial (#/etude/index.html?study=...)
if (window.location.hash && window.location.hash.length > 1) {
  navigateFrame(window.location.hash, false);
} else {
  updateActiveTab(DEFAULT_ROUTE);
}
