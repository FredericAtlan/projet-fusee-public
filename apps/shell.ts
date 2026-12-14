import { tr } from '@projetfusee/specs';
import { mountHeaderMusicPlayer } from './shared/music_player.js';

// Lecteur audio persistant unique dans le shell : zéro coupure sonore entre toutes les pages !
// Sur téléphone, la navigation passe par la barre d'onglets du bas : pas de menu hamburger dans la coque.
mountHeaderMusicPlayer({ mobileNav: false });

const frame = document.getElementById('app-frame') as HTMLIFrameElement;
const nav = document.getElementById('shell-nav') as HTMLElement;
const statusBadge = document.getElementById('shell-status-badge') as HTMLElement;
const tabbar = document.getElementById('shell-tabbar') as HTMLElement;
const topbar = document.querySelector('header.topbar') as HTMLElement;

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
  // Barre d'onglets : tracabilité et physiques n'ont pas d'onglet propre, elles relèvent de « Plus ».
  const tabKey = key === 'tracabilite' || key === 'physiques' ? 'plus' : key;
  tabbar.querySelectorAll<HTMLElement>('[data-tab]').forEach((el) => {
    const on = el.dataset.tab === tabKey;
    el.classList.toggle('active', on);
    if (on) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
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

tabbar.querySelectorAll<HTMLAnchorElement>('a[data-tab]').forEach((a) => {
  a.addEventListener('click', (ev) => {
    ev.preventDefault();
    navigateFrame(a.getAttribute('href') ?? DEFAULT_ROUTE, true);
  });
});

// ---------------------------------------------------------------------------
// Panneau Réglages : feuille latérale (droite). Reçoit le lecteur audio et le sélecteur de langue
// existants par re-parenting DOM (les écouteurs restent attachés, aucun lecteur n'est dupliqué).
// ---------------------------------------------------------------------------
const HINT_KEY = 'fusee-settings-hint-seen';
const phoneMq = window.matchMedia('(max-width: 860px)');

function buildSettings() {
  const music = topbar.querySelector<HTMLElement>('.header-music');
  const lang = topbar.querySelector<HTMLElement>('.lang-switch');

  const veil = document.createElement('div');
  veil.className = 'settings-veil';
  veil.hidden = true;

  const panel = document.createElement('aside');
  panel.id = 'settings-panel';
  panel.className = 'settings-panel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-label', tr('Réglages', 'Settings'));
  panel.setAttribute('inert', '');
  panel.innerHTML = `
    <div class="sp-head">
      <h2>${tr('Réglages', 'Settings')}</h2>
      <button type="button" class="sp-close" aria-label="${tr('Fermer les réglages', 'Close settings')}">
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
      </button>
    </div>
    <div class="sp-body">
      <section class="sp-sec sp-phone-only"><h3>${tr('Son', 'Sound')}</h3><div class="sp-slot" data-slot="sound"></div></section>
      <section class="sp-sec sp-phone-only"><h3>${tr('Langue', 'Language')}</h3><div class="sp-slot" data-slot="lang"></div></section>
      <section class="sp-sec"><h3>${tr('Autres pages', 'Other pages')}</h3>
        <a class="sp-link" href="./tracabilite/index.html" data-nav-link="tracabilite">${tr('Traçabilité (Graphe)', 'Traceability (Graph)')}<span aria-hidden="true">›</span></a>
        <a class="sp-link" href="./physiques/index.html" data-nav-link="physiques">${tr('Catalogue physiques', 'Physics catalogue')}<span aria-hidden="true">›</span></a>
        <a class="sp-link" href="./mobile/index.html?m=1">${tr('Version mobile réduite', 'Reduced mobile version')}<span aria-hidden="true">›</span></a>
      </section>
    </div>`;

  const handle = document.createElement('button');
  handle.type = 'button';
  handle.className = 'side-handle right shell-handle';
  handle.setAttribute('aria-label', tr('Ouvrir les réglages', 'Open settings'));
  handle.setAttribute('aria-controls', 'settings-panel');
  handle.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  let seen = false;
  try { seen = sessionStorage.getItem(HINT_KEY) === '1'; } catch { /* ignore */ }
  if (!seen) handle.classList.add('hint');

  document.body.append(veil, panel, handle);

  const soundSlot = panel.querySelector<HTMLElement>('[data-slot="sound"]')!;
  const langSlot = panel.querySelector<HTMLElement>('[data-slot="lang"]')!;
  const moreTab = document.getElementById('tab-more') as HTMLElement;

  function placeControls(): void {
    if (phoneMq.matches) {
      if (music) soundSlot.appendChild(music);
      if (lang) langSlot.appendChild(lang);
    } else {
      if (lang) topbar.appendChild(lang);
      if (music) topbar.appendChild(music);
    }
  }
  placeControls();
  phoneMq.addEventListener('change', placeControls);

  let isOpen = false;
  let opener: HTMLElement | null = null;
  function markSeen(): void {
    handle.classList.remove('hint');
    try { sessionStorage.setItem(HINT_KEY, '1'); } catch { /* ignore */ }
  }
  function open(from?: HTMLElement): void {
    if (isOpen) return;
    isOpen = true;
    opener = from ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    markSeen();
    veil.hidden = false;
    panel.removeAttribute('inert');
    void panel.offsetWidth; // reflow : la transition part de l'état fermé
    document.body.classList.add('settings-open');
    panel.querySelector<HTMLElement>('.sp-close')?.focus({ preventScroll: true });
    moreTab.setAttribute('aria-expanded', 'true');
    moreTab.classList.add('open');
  }
  function close(): void {
    if (!isOpen) return;
    isOpen = false;
    document.body.classList.remove('settings-open');
    panel.setAttribute('inert', '');
    moreTab.setAttribute('aria-expanded', 'false');
    moreTab.classList.remove('open');
    window.setTimeout(() => { if (!isOpen) veil.hidden = true; }, 300);
    (opener && document.contains(opener) ? opener : handle).focus({ preventScroll: true });
    opener = null;
  }

  moreTab.addEventListener('click', () => (isOpen ? close() : open(moreTab)));
  panel.querySelector('.sp-close')!.addEventListener('click', close);
  veil.addEventListener('click', close);
  window.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && isOpen) close(); });
  panel.querySelectorAll<HTMLAnchorElement>('a[data-nav-link]').forEach((a) => {
    a.addEventListener('click', (ev) => {
      ev.preventDefault();
      navigateFrame(a.getAttribute('href') ?? DEFAULT_ROUTE, true);
      close();
    });
  });

  // Poignée : tap = ouvrir ; glissement vers la gauche = ouvrir.
  let startX = 0;
  let startY = 0;
  let dragging = false;
  let moved = false;
  handle.addEventListener('pointerdown', (ev) => {
    dragging = true; moved = false; startX = ev.clientX; startY = ev.clientY;
    handle.setPointerCapture(ev.pointerId);
  });
  handle.addEventListener('pointermove', (ev) => {
    if (!dragging) return;
    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    if (Math.abs(dx) > 8 || Math.abs(dy) > 8) moved = true;
    if (dx < -28 && Math.abs(dx) > Math.abs(dy)) { dragging = false; open(handle); }
  });
  handle.addEventListener('pointerup', () => { if (dragging && !moved) open(handle); dragging = false; });
  handle.addEventListener('pointercancel', () => { dragging = false; });
  handle.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(handle); } });

  // Balayage vers la droite sur le panneau : fermeture (hors sélecteurs de piste et de volume).
  let px = 0;
  let py = 0;
  let tracking = false;
  panel.addEventListener('pointerdown', (ev) => {
    if ((ev.target as HTMLElement).closest('input, select')) { tracking = false; return; }
    tracking = true; px = ev.clientX; py = ev.clientY;
  });
  panel.addEventListener('pointermove', (ev) => {
    if (!tracking) return;
    const dx = ev.clientX - px;
    const dy = ev.clientY - py;
    if (dx > 70 && dx > Math.abs(dy) * 1.5) { tracking = false; close(); }
  });
  const stop = (): void => { tracking = false; };
  panel.addEventListener('pointerup', stop);
  panel.addEventListener('pointercancel', stop);

  return { open: () => open(), close };
}

const settings = buildSettings();

// Écoute des messages envoyés par les pages enfants (synchro route + badges)
window.addEventListener('message', (ev) => {
  if (ev.origin !== window.location.origin) return;
  const data = ev.data as
    | { type: 'pf-route'; pathname: string; search: string; title?: string }
    | { type: 'pf-badge'; text: string; variant?: 'ok' | 'err' | '' }
    | { type: 'pf-open-settings' }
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
  } else if (data.type === 'pf-open-settings') {
    settings.open();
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
