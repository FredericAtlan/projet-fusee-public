/**
 * Lecteur audio global persistant dans le header de toute l'application.
 * Album : Stellardrone — Echoes. Licence publiée par l'artiste : CC BY 4.0
 * (https://stellardrone.bandcamp.com/album/echoes, 9 pistes). Fichiers lus depuis la copie d'Internet Archive
 * (stasis009, affichée CC BY-NC-ND 3.0), qui ajoute une 10ᵉ piste « Mars » absente de Bandcamp.
 * Détail : apps/public/audio/ATTRIBUTION.md.
 * Piste par défaut : 03_Galaxies.mp3 (cache local non versionné si présent, repli streaming Archive.org).
 */

import { applyStaticI18n, mountLangSwitch, mountMobileNav } from './i18n_dom.js';
import { tr } from '@projetfusee/specs';

export interface EchoesTrack {
  readonly file: string;
  readonly label: string;
  readonly duration: string;
  readonly hasLocalCache?: boolean;
}

export const ECHOES_TRACKS: readonly EchoesTrack[] = [
  { file: '01_Endeavour.mp3', label: '01. Endeavour', duration: '5:35' },
  { file: '02_Satellite.mp3', label: '02. Satellite', duration: '3:21' },
  { file: '03_Galaxies.mp3', label: '03. Galaxies', duration: '5:30', hasLocalCache: true },
  { file: '04_Aurora.mp3', label: '04. Aurora', duration: '7:38' },
  { file: '05_Nightscape.mp3', label: '05. Nightscape', duration: '8:39' },
  { file: '06_Gravitation.mp3', label: '06. Gravitation', duration: '7:54' },
  { file: '07_Penumbra.mp3', label: '07. Penumbra', duration: '6:57' },
  { file: '08_Stardome.mp3', label: '08. Stardome', duration: '5:22' },
  { file: '09_Tranquility.mp3', label: '09. Tranquility', duration: '6:05' },
  { file: '10_Mars_bonus.mp3', label: '10. Mars (bonus)', duration: '2:40' },
];

const DEFAULT_TRACK_FILE = '03_Galaxies.mp3';
const ARCHIVE_BASE = 'https://archive.org/download/stasis009/';
const STORAGE_KEY = 'projetfusee.echoes.player.v2';
/** Page de l'artiste qui publie l'album sous CC BY 4.0 (vérifiée le 19/12/2026). */
const ARTIST_ALBUM_URL = 'https://stellardrone.bandcamp.com/album/echoes';

function volumeTitle(pct: number): string {
  return tr(`Volume (${pct}\u00a0%)`, `Volume (${pct}%)`);
}

interface PersistedPlayerState {
  enabled: boolean;
  trackFile: string;
  currentTime: number;
  volumePct: number;
}

function loadState(): PersistedPlayerState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<PersistedPlayerState>;
      const validTrack = ECHOES_TRACKS.some((t) => t.file === p.trackFile)
        ? p.trackFile!
        : DEFAULT_TRACK_FILE;
      return {
        enabled: Boolean(p.enabled),
        trackFile: validTrack,
        currentTime: typeof p.currentTime === 'number' && Number.isFinite(p.currentTime) ? Math.max(0, p.currentTime) : 0,
        volumePct: typeof p.volumePct === 'number' && Number.isFinite(p.volumePct) ? Math.max(0, Math.min(100, p.volumePct)) : 40,
      };
    }
  } catch {
    // ignore storage errors
  }
  // Première visite : musique coupée par défaut (ordinateur comme téléphone) ; le choix de l'utilisateur est ensuite mémorisé.
  return {
    enabled: false,
    trackFile: DEFAULT_TRACK_FILE,
    currentTime: 0,
    volumePct: 40,
  };
}

function saveState(st: PersistedPlayerState): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(st));
  } catch {
    // ignore storage errors
  }
}

function primaryUrlFor(track: EchoesTrack): string {
  if (!track.hasLocalCache) return `${ARCHIVE_BASE}${track.file}`;
  const base = import.meta.env.BASE_URL || './';
  return new URL(`audio/echoes/${track.file}`, new URL(base, window.location.href)).href;
}

function fallbackUrlFor(track: EchoesTrack): string {
  return `${ARCHIVE_BASE}${track.file}`;
}

let mounted = false;

/**
 * Mode enfant (page chargée dans le shell persistant `apps/index.html`) :
 * - masque le header dupliqué (`body.in-shell`) pour laisser le shell unique gérer la nav + la musique sans coupure ;
 * - notifie le shell de la route active ;
 * - relaie le 1er geste utilisateur (clic/clavier dans l'iframe) vers le shell pour débloquer l'autoplay si besoin.
 */
function initChildInShell(): void {
  document.body.classList.add('in-shell');
  document.documentElement.style.setProperty('--topbar-h', '0px');

  // Réécrit les liens pointant vers la racine `index.html` vers `bibliotheque.html` relatif pour éviter un shell imbriqué
  const rewriteRootLinks = () => {
    document.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((a) => {
      const href = a.getAttribute('href') ?? '';
      if (href === '../index.html') {
        a.setAttribute('href', '../bibliotheque.html');
      } else if (href === './index.html' || href === '/index.html' || href === '/') {
        a.setAttribute('href', './bibliotheque.html');
      }
    });
  };
  rewriteRootLinks();
  window.addEventListener('DOMContentLoaded', rewriteRootLinks);

  // Notifie le shell de la route courante (mise à jour de l'onglet actif + URL hash)
  try {
    window.parent.postMessage(
      {
        type: 'pf-route',
        pathname: window.location.pathname,
        search: window.location.search,
        title: document.title,
      },
      window.location.origin,
    );
  } catch {
    // ignore
  }

  // Relaie le 1er geste utilisateur dans l'iframe pour débloquer l'autoplay audio du shell parent
  const relayGesture = () => {
    try {
      window.parent.postMessage({ type: 'pf-gesture' }, window.location.origin);
    } catch {
      // ignore
    }
  };
  window.addEventListener('pointerdown', relayGesture, { capture: true, once: true });
  window.addEventListener('keydown', relayGesture, { capture: true, once: true });
}

/**
 * Injecte le lecteur Stellardrone Echoes (bouton ON/OFF + sélecteur 10 pistes + volume + crédit)
 * directement dans `<header class="topbar">` de la page courante.
 * Si la page tourne dans le shell persistant (`window.self !== window.top`), délègue au shell
 * pour que le son reste 100 % continu sans aucune coupure entre pages.
 */
export function mountHeaderMusicPlayer(opts: { mobileNav?: boolean } = {}): void {
  if (mounted) return;
  mounted = true;
  applyStaticI18n();

  if (window.self !== window.top) {
    initChildInShell();
    return;
  }

  const header = document.querySelector('header.topbar');
  if (!header) return;
  mountLangSwitch(header as HTMLElement);
  if (opts.mobileNav !== false) mountMobileNav(header as HTMLElement);

  const st = loadState();
  const audio = new Audio();
  audio.preload = 'none';
  audio.volume = st.volumePct / 100;

  let usingFallback = false;
  let fadeTimer: number | null = null;
  let isPlaying = false;
  let waitingGesture = false;

  const wrap = document.createElement('div');
  wrap.className = 'header-music';
  const creditText = tr(
    'Musique : Stellardrone — album Echoes, CC BY\u00a04.0 (page Bandcamp de l’artiste). Fichiers : copie Internet Archive stasis009 ; la piste bonus « Mars » n’y est connue que sous CC BY-NC-ND\u00a03.0.',
    'Music: Stellardrone — Echoes album, CC BY 4.0 (artist’s Bandcamp page). Files: Internet Archive copy stasis009; the bonus track “Mars” is only known there under CC BY-NC-ND 3.0.',
  );
  wrap.title = creditText;
  wrap.innerHTML = `
    <button type="button" class="hm-btn ${st.enabled ? 'on' : ''}" id="hm-toggle" aria-label="${tr('Musique', 'Music')}" aria-pressed="${st.enabled}">${st.enabled ? '♫ ON' : '♫ OFF'}</button>
    <select class="hm-select" id="hm-track" aria-label="${tr('Piste Stellardrone — Echoes', 'Stellardrone track — Echoes')}">
      ${ECHOES_TRACKS.map(
        (t) =>
          `<option value="${t.file}" ${t.file === st.trackFile ? 'selected' : ''}>${t.label} (${t.duration})</option>`,
      ).join('')}
    </select>
    <input type="range" class="hm-vol" id="hm-vol" min="0" max="100" step="5" value="${st.volumePct}" aria-label="${tr('Volume musique', 'Music volume')}" title="${volumeTitle(st.volumePct)}" />
    <a class="hm-credit" href="${ARTIST_ALBUM_URL}" target="_blank" rel="noopener noreferrer" title="${creditText}" aria-label="${tr('Crédit et licence de la musique (CC BY 4.0, page Bandcamp de Stellardrone)', 'Music credit and licence (CC BY 4.0, Stellardrone’s Bandcamp page)')}">CC</a>
  `;

  // Insérer juste avant les onglets de navigation (ou à droite de la topbar)
  header.appendChild(wrap);

  const btnToggle = wrap.querySelector<HTMLButtonElement>('#hm-toggle')!;
  const selTrack = wrap.querySelector<HTMLSelectElement>('#hm-track')!;
  const inVol = wrap.querySelector<HTMLInputElement>('#hm-vol')!;

  function clearFade(): void {
    if (fadeTimer !== null) {
      window.clearInterval(fadeTimer);
      fadeTimer = null;
    }
  }

  function updateButton(): void {
    const active = isPlaying || (st.enabled && waitingGesture);
    btnToggle.textContent = active ? '♫ ON' : '♫ OFF';
    btnToggle.classList.toggle('on', active);
    btnToggle.setAttribute('aria-pressed', String(active));
  }

  function disarmGestureResume(): void {
    if (!waitingGesture) return;
    waitingGesture = false;
    window.removeEventListener('pointerdown', onFirstGesture, true);
    window.removeEventListener('keydown', onFirstGesture, true);
  }

  function onFirstGesture(ev: Event): void {
    // Si l'utilisateur clique directement sur le bouton OFF, on laisse le bouton couper
    if (ev.target instanceof Node && btnToggle.contains(ev.target)) {
      disarmGestureResume();
      return;
    }
    disarmGestureResume();
    if (st.enabled && !isPlaying) {
      void startPlayback(true);
    }
  }

  function armGestureResume(): void {
    if (waitingGesture) return;
    waitingGesture = true;
    window.addEventListener('pointerdown', onFirstGesture, { capture: true, once: true });
    window.addEventListener('keydown', onFirstGesture, { capture: true, once: true });
  }

  function getTrack(file: string): EchoesTrack {
    return ECHOES_TRACKS.find((t) => t.file === file) ?? ECHOES_TRACKS[2]!;
  }

  function setTrackSource(track: EchoesTrack, startAtSec = 0): void {
    usingFallback = false;
    audio.src = primaryUrlFor(track);
    audio.load();
    if (startAtSec > 0.5) {
      const seekOnce = () => {
        if (Number.isFinite(audio.duration) && startAtSec < audio.duration - 1) {
          audio.currentTime = startAtSec;
        }
        audio.removeEventListener('loadedmetadata', seekOnce);
      };
      audio.addEventListener('loadedmetadata', seekOnce);
    }
  }

  async function startPlayback(fadeIn = true): Promise<void> {
    clearFade();
    st.enabled = true;
    saveState(st);
    const targetVol = st.volumePct / 100;
    try {
      if (!audio.src) {
        setTrackSource(getTrack(st.trackFile), st.currentTime);
      }
      audio.volume = fadeIn ? 0 : targetVol;
      await audio.play();
      // Garde-fou : si l'utilisateur a cliqué OFF pendant le chargement, on reste OFF
      if (!st.enabled) {
        audio.pause();
        isPlaying = false;
        updateButton();
        return;
      }
      disarmGestureResume();
      isPlaying = true;
      updateButton();
      saveState(st);

      if (fadeIn) {
        let step = 0;
        fadeTimer = window.setInterval(() => {
          step += 1;
          audio.volume = Math.min(targetVol, (targetVol * step) / 10);
          if (step >= 10) clearFade();
        }, 45);
      }
    } catch {
      // Autoplay bloqué par le navigateur avant premier geste : démarre dès le 1er clic/mouvement souris
      isPlaying = false;
      if (st.enabled) armGestureResume();
      updateButton();
    }
  }

  function stopPlayback(): void {
    clearFade();
    disarmGestureResume();
    isPlaying = false;
    st.enabled = false;
    st.currentTime = audio.currentTime || st.currentTime;
    updateButton();
    saveState(st);

    const startVol = audio.volume;
    let step = 0;
    fadeTimer = window.setInterval(() => {
      step += 1;
      audio.volume = Math.max(0, startVol * (1 - step / 6));
      if (step >= 6) {
        clearFade();
        audio.pause();
      }
    }, 40);
  }

  // Repli automatique vers Internet Archive si le cache local est absent
  audio.addEventListener('error', () => {
    const track = getTrack(st.trackFile);
    if (!usingFallback && track.hasLocalCache) {
      usingFallback = true;
      audio.src = fallbackUrlFor(track);
      if (st.enabled) {
        void audio.play().catch(() => {
          isPlaying = false;
          updateButton();
        });
      }
    }
  });

  // Enchaînement automatique sur la piste suivante de l'album Echoes
  audio.addEventListener('ended', () => {
    const idx = ECHOES_TRACKS.findIndex((t) => t.file === st.trackFile);
    const nextTrack = ECHOES_TRACKS[(idx + 1) % ECHOES_TRACKS.length]!;
    st.trackFile = nextTrack.file;
    st.currentTime = 0;
    selTrack.value = nextTrack.file;
    setTrackSource(nextTrack, 0);
    saveState(st);
    if (st.enabled) void startPlayback(false);
  });

  // Sauvegarde de la position pour continuité fluide entre pages
  window.setInterval(() => {
    if (isPlaying && !audio.paused) {
      st.currentTime = audio.currentTime;
      saveState(st);
    }
  }, 1000);

  window.addEventListener('pagehide', () => {
    if (isPlaying && !audio.paused) {
      st.currentTime = audio.currentTime;
      saveState(st);
    }
  });

  btnToggle.addEventListener('click', () => {
    if (isPlaying || (st.enabled && waitingGesture)) stopPlayback();
    else void startPlayback(true);
  });

  selTrack.addEventListener('change', () => {
    const nextTrack = getTrack(selTrack.value);
    st.trackFile = nextTrack.file;
    st.currentTime = 0;
    saveState(st);
    // Si la musique est OFF, on mémorise simplement la piste choisie sans la rallumer
    if (st.enabled) {
      setTrackSource(nextTrack, 0);
      void startPlayback(false);
    } else {
      audio.removeAttribute('src');
    }
  });

  // Synchronisation entre onglets ouverts et retour arrière (bfcache) : si OFF ailleurs -> OFF ici aussi
  function syncFromStorage(): void {
    const latest = loadState();
    st.trackFile = latest.trackFile;
    st.volumePct = latest.volumePct;
    selTrack.value = latest.trackFile;
    inVol.value = String(latest.volumePct);
    inVol.title = volumeTitle(latest.volumePct);
    if (!latest.enabled) {
      clearFade();
      disarmGestureResume();
      st.enabled = false;
      isPlaying = false;
      audio.pause();
      updateButton();
    } else if (isPlaying) {
      audio.volume = latest.volumePct / 100;
    }
  }

  window.addEventListener('storage', (ev) => {
    if (ev.key === STORAGE_KEY) syncFromStorage();
  });

  // Relaie les gestes venant des pages enfants dans l'iframe pour démarrer l'audio si autoplay bloqué
  window.addEventListener('message', (ev) => {
    if (ev.origin !== window.location.origin) return;
    const data = ev.data as { type?: string } | undefined;
    if (data?.type === 'pf-gesture' && st.enabled && !isPlaying) {
      disarmGestureResume();
      void startPlayback(true);
    }
  });

  window.addEventListener('pageshow', (ev) => {
    if (ev.persisted) {
      syncFromStorage();
      const latest = loadState();
      if (latest.enabled && !isPlaying) {
        st.enabled = true;
        st.currentTime = latest.currentTime;
        setTrackSource(getTrack(st.trackFile), st.currentTime);
        void startPlayback(false);
      }
    }
  });

  inVol.addEventListener('input', () => {
    const pct = Number(inVol.value);
    st.volumePct = pct;
    inVol.title = volumeTitle(pct);
    saveState(st);
    if (isPlaying) {
      clearFade();
      audio.volume = pct / 100;
    }
  });

  // Reprise transparente si la musique était active sur la page précédente
  if (st.enabled) {
    setTrackSource(getTrack(st.trackFile), st.currentTime);
    void startPlayback(false);
  }
}
