// MODE LECTURE SEULE MOBILE (?ro=1&study=…&mode=ascent&lang=…) : la page d'étude est affichée dans une iframe de l'app mobile.
// Même scène 3D, même noyau, mêmes paramètres par défaut que sur ordinateur ; seuls les réglages sont masqués (ro.css).
// Contrat identique à celui du cockpit 3D (messages 'pf-cockpit' / commandes 'pf-cockpit-cmd').
import { tr } from '@projetfusee/specs';
import { applyStaticI18n } from '../../shared/i18n_dom.js';

const roParams = new URLSearchParams(window.location.search);
export const RO = roParams.get('ro') === '1';
export const RO_STUDY = roParams.get('study') ?? 'study-generique-maxq-d1';
const RO_MODE_PARAM = roParams.get('mode') ?? 'ascent';
/** Seule la montée existe en 3D live pour le micro-lanceur générique (pas de retour : supportsReturn = false). */
export const RO_MODE = 'ascent';
export const RO_SUPPORTED_VEHICLE = 'veh-generique-n2';
export const RO_MODE_SUPPORTED = RO_MODE_PARAM === RO_MODE;
const RO_DEFAULT_SPEED = 2;
const RO_IDLE_MS = 4000;

if (RO) {
  document.body.classList.add('ro');
  applyStaticI18n();
}

type RoState = 'ready' | 'ended' | 'unsupported' | 'idle' | 'active';

export function roPost(state: RoState, extra: Record<string, unknown> = {}): void {
  if (!RO || window.parent === window) return;
  try {
    window.parent.postMessage({ type: 'pf-cockpit', state, mode: RO_MODE_PARAM, study: RO_STUDY, ...extra }, window.location.origin);
  } catch {
    /* parent inaccessible : ignoré */
  }
}

function makeOverlay(cls: string, host: HTMLElement): HTMLElement {
  const d = document.createElement('div');
  d.className = cls;
  d.setAttribute('role', 'status');
  d.hidden = true;
  host.appendChild(d);
  return d;
}

/** Étude / mode non disponibles en 3D : message honnête, aucune simulation. */
export function roShowUnsupported(vehicleId: string | null, reason: string): void {
  document.body.classList.add('ro-unsupported');
  const note = makeOverlay('ro-note', document.body);
  note.textContent =
    reason === 'mode'
      ? tr(
          'Seule la montée (mode « ascent ») existe en 3D pour le micro-lanceur générique : pas de simulation de retour. Passez en mode ordinateur.',
          'Only the ascent (“ascent” mode) exists in 3D for the generic micro-launcher: there is no return simulation. Switch to desktop mode.',
        )
      : tr(
          'Cette étude n’a pas de simulation 3D live dans cette vue. Passez en mode ordinateur.',
          'This study has no live 3D simulation in this view. Switch to desktop mode.',
        );
  note.hidden = false;
  roPost('unsupported', { vehicleId, reason });
}

/** À appeler une fois la simulation montée : démarrage auto, messages, commandes, mode cinéma. */
export function roAttach(): void {
  const play = document.getElementById('sh-play') as HTMLButtonElement;
  const replay = document.getElementById('sh-replay') as HTMLButtonElement;
  const verdict = document.getElementById('sh-verdict') as HTMLElement;
  const stage = document.querySelector<HTMLElement>('.stage-wrap') ?? document.body;
  const chip = makeOverlay('ro-end', stage);
  const isPlaying = (): boolean => (play.textContent ?? '').includes('⏸');
  let ended = false;
  let idle = false;
  let timer = 0;

  document.querySelector<HTMLButtonElement>(`#sh-speeds button[data-spd="${RO_DEFAULT_SPEED}"]`)?.click();

  const setIdle = (v: boolean): void => {
    if (v === idle) return;
    idle = v;
    document.body.classList.toggle('ro-idle', v);
    roPost(v ? 'idle' : 'active');
  };
  const armIdle = (): void => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (isPlaying() && !ended) setIdle(true);
      else armIdle();
    }, RO_IDLE_MS);
  };
  for (const evt of ['pointerdown', 'pointermove', 'touchstart', 'wheel', 'keydown'] as const) {
    window.addEventListener(evt, () => { setIdle(false); armIdle(); }, { passive: true, capture: true });
  }

  // Fin de montée : le verdict passe à « MECO (… km) » (texte posé par step_sim.ts à la fin du vol).
  const checkEnded = (): void => {
    const txt = (verdict.textContent ?? '').trim();
    if (txt.startsWith('MECO')) {
      if (ended) return;
      ended = true;
      setIdle(false);
      chip.textContent = `${tr('FIN', 'END')} · ${txt}`;
      chip.hidden = false;
      roPost('ended', { outcome: txt });
    } else if (ended) {
      ended = false;
      chip.hidden = true;
    }
  };
  new MutationObserver(checkEnded).observe(verdict, { childList: true, characterData: true, subtree: true });
  new MutationObserver(() => { if (isPlaying()) { ended = false; chip.hidden = true; } }).observe(play, { childList: true, characterData: true, subtree: true });

  window.addEventListener('message', (ev: MessageEvent) => {
    if (ev.origin !== window.location.origin) return;
    const d = ev.data as { type?: string; cmd?: string } | null;
    if (!d || d.type !== 'pf-cockpit-cmd') return;
    if (d.cmd === 'play' && !isPlaying()) play.click();
    else if (d.cmd === 'pause' && isPlaying()) play.click();
    else if (d.cmd === 'restart') replay.click();
  });

  play.click(); // démarrage automatique
  armIdle();
  roPost('ready');
}
