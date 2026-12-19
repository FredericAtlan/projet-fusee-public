/**
 * Vitrine mobile : shell léger à 4 onglets (Simulations, Actionneur, Physique, Ordinateur).
 * « Simulations » affiche LES VRAIES simulations du cockpit 3D (iframe en lecture seule, rendu identique à l'ordinateur,
 * sans réglage) ; pour régler, on passe en mode ordinateur. Aucune animation 2D ni trajectoire précalculée ici.
 */
import { getLang, tr } from '@projetfusee/specs';
import { initI18n, mountLangSwitch } from '../../shared/i18n_dom.js';
import { enhanceRail, type RailController } from '../../shared/swipe_ui.js';
import type { PadHeroController, PadHeroVehicleId } from '../../shared/pad_hero_3d.js';
import type { MountScene, SceneCtx, SceneHandle } from './scene_types.js';
import { isSheetOpen, onSheetChange, openSheet, toast } from './sheet.js';

/* ======================================================================================
 * TABLE DE CONFIGURATION UNIQUE : cas et usages réellement disponibles dans le cockpit.
 * Pour ajouter / retirer un usage ou un cas, modifier uniquement cette table.
 * `mode` = paramètre `mode=` de ../cockpit-3d/index.html?ro=1&study=<study>&mode=<mode>
 * ==================================================================================== */
type SimMode = 'ascent' | 'full_return' | 'hoverslam';
interface SimCase { study: string; hero: PadHeroVehicleId; name: () => string; fact: () => string; tagline: () => string; usages: SimMode[]; page?: string }
const SIM_MATRIX: SimCase[] = [
  {
    study: 'study-f9-mission-complete', hero: 'veh-falcon9-b5',
    name: () => 'Falcon 9 Block 5',
    fact: () => tr('≈ 70 m · 9 moteurs · premier étage réutilisable', '≈ 70 m · 9 engines · reusable first stage'),
    tagline: () => tr('Il monte, puis son premier étage revient se poser.', 'It climbs, then its first stage comes back to land.'),
    usages: ['ascent', 'full_return', 'hoverslam'],
  },
  {
    // Le cockpit 3D ne simule que le Falcon 9 : la montée 3D du micro-lanceur vit dans la page d'étude (même contrat `ro=1`).
    study: 'study-generique-maxq-d1', hero: 'veh-generique-n2', page: '../etude/index.html',
    name: () => tr('Micro-lanceur générique', 'Generic micro-launcher'),
    fact: () => tr('19 m · petite charge utile', '19 m · small payload'),
    tagline: () => tr('Léger et nerveux, il monte vite : sa montée jusqu\'à Max-Q et la fin de combustion.', 'Light and agile, it climbs fast: its climb through Max-Q to burnout.'),
    usages: ['ascent'],
  },
];
const USAGE_LABEL: Record<SimMode, () => { name: string; hint: string }> = {
  ascent: () => ({ name: tr('Montée', 'Ascent'), hint: tr('Du décollage jusqu\'à la fin de la montée.', 'From liftoff to the end of the climb.') }),
  full_return: () => ({ name: tr('Vol complet', 'Full flight'), hint: tr('La montée, puis le retour du premier étage jusqu\'au sol.', 'The climb, then the first stage returns to the ground.') }),
  hoverslam: () => ({ name: tr('Atterrissage', 'Landing'), hint: tr('Le freinage final « hoverslam » jusqu\'au contact.', 'The final "hoverslam" braking burn down to touchdown.') }),
};
const COCKPIT_URL = '../cockpit-3d/index.html';

/* ---------- préférence mobile / ordinateur (lue au démarrage, écrite par le bouton) ---------- */
const PREF_KEY = 'fusee-mobile-pref';
const FULL_URL = '../index.html?full=1';
const readPref = (): string | null => { try { return localStorage.getItem(PREF_KEY); } catch { return null; } };
const writePref = (v: 'mobile' | 'full'): void => { try { localStorage.setItem(PREF_KEY, v); } catch { /* ignore */ } };
{
  const u = new URL(location.href);
  if (u.searchParams.get('m') === '1') {
    writePref('mobile');
    u.searchParams.delete('m');
    history.replaceState(null, '', u.pathname + (u.search || '') + u.hash);
  } else if (readPref() === 'full') {
    location.replace(FULL_URL);
  }
}

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const reduceQuery = matchMedia('(prefers-reduced-motion: reduce)');
const reduced = (): boolean => reduceQuery.matches;
const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));

initI18n({ switcher: false });
mountLangSwitch($('lang-host'));

/* ---------- icônes ---------- */
const ICON = {
  pause: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor"/></svg>',
  play: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>',
  desk: '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8 20h8M12 16v4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  share: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 15V4M8 8l4-4 4 4M5 12v7h14v-7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  chev: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  tabSim: '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path d="M12 2.8c2.9 2.3 4.2 5.6 4.2 9.2l1.8 3.4-3 .5L14 18.6h-4l-1-3.1-3-.5L7.8 12c0-3.6 1.3-6.9 4.2-9.2z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><circle cx="12" cy="9.3" r="1.5" fill="currentColor"/><path d="M10.2 21h3.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  tabAct: '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><circle cx="12" cy="12" r="3.2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.5 5.5l2.1 2.1M16.4 16.4l2.1 2.1M18.5 5.5l-2.1 2.1M7.6 16.4l-2.1 2.1" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  tabPhy: '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><ellipse cx="12" cy="12" rx="9" ry="3.8" fill="none" stroke="currentColor" stroke-width="1.7" transform="rotate(-28 12 12)"/><ellipse cx="12" cy="12" rx="9" ry="3.8" fill="none" stroke="currentColor" stroke-width="1.7" transform="rotate(28 12 12)"/><circle cx="12" cy="12" r="1.8" fill="currentColor"/></svg>',
};

/* ---------- état et persistance ---------- */
type TabId = 'sim' | 'act' | 'phy' | 'desk';
const TABS: Array<{ id: TabId; label: () => string; icon: string }> = [
  { id: 'sim', label: () => tr('Simulations', 'Simulations'), icon: ICON.tabSim },
  { id: 'act', label: () => tr('Actionneur', 'Actuator'), icon: ICON.tabAct },
  { id: 'phy', label: () => tr('Physique', 'Physics'), icon: ICON.tabPhy },
  { id: 'desk', label: () => tr('Ordinateur', 'Desktop'), icon: ICON.desk },
];
const STATE_KEY = 'fusee-mobile-m2';
let tab: TabId = 'sim';
let caseIdx = 0;
const usageSel: SimMode[] = SIM_MATRIX.map((c) => c.usages[0]!);
let running = false; // la simulation (iframe) est affichée
try {
  const s = JSON.parse(sessionStorage.getItem(STATE_KEY) ?? 'null') as { tab?: string; c?: number; u?: string[] } | null;
  if (s) {
    if (TABS.some((t) => t.id === s.tab)) tab = s.tab as TabId;
    if (typeof s.c === 'number') caseIdx = clamp(Math.round(s.c), 0, SIM_MATRIX.length - 1);
    s.u?.forEach((u, i) => { if (SIM_MATRIX[i]?.usages.includes(u as SimMode)) usageSel[i] = u as SimMode; });
  }
} catch { /* ignore */ }
const persist = (): void => { try { sessionStorage.setItem(STATE_KEY, JSON.stringify({ tab, c: caseIdx, u: usageSel })); } catch { /* ignore */ } };

/* ---------- mode ordinateur (carte d'invitation, avertissement léger) ---------- */
function openDesktopWarning(): void {
  openSheet(`
    <h2>${tr('Passer en mode ordinateur ?', 'Switch to desktop mode?')}</h2>
    <p class="muted">${tr('Le mode ordinateur est plus dense et pensé pour un grand écran : la mise en page peut être petite sur téléphone. Vous pourrez revenir à la version mobile à tout moment.', 'Desktop mode is denser and designed for a large screen: the layout may look small on a phone. You can come back to the mobile version at any time.')}</p>
    <div class="btn-col">
      <a class="cta" id="go-full" href="${FULL_URL}">${tr('Continuer', 'Continue')}</a>
      <button class="ghost" type="button" data-close>${tr('Rester en mobile', 'Stay on mobile')}</button>
    </div>`, (root) => {
    root.querySelector('#go-full')!.addEventListener('click', () => writePref('full'));
  }, tr('Passer en mode ordinateur', 'Switch to desktop mode'));
}
const ctx: SceneCtx = { onDesktop: openDesktopWarning };

$('invite').innerHTML = `
  <div class="invite-ico" aria-hidden="true">${ICON.desk}</div>
  <h3>${tr('Allez plus loin sur ordinateur', 'Go further on desktop')}</h3>
  <p>${tr('Pour régler votre propre fusée et voir toute la physique, passez en mode ordinateur.', 'To tune your own rocket and see all the physics, switch to desktop mode.')}</p>
  <ol class="steps">
    <li><b>iOS Safari</b><span>${tr('bouton <em>aA</em> → <em>Demander le site pour ordinateur</em>', 'the <em>aA</em> button → <em>Request Desktop Website</em>')}</span></li>
    <li><b>Android Chrome</b><span>${tr('<em>⋮</em> → <em>Site pour ordinateur</em>', '<em>⋮</em> → <em>Desktop site</em>')}</span></li>
  </ol>
  <button class="cta" type="button" data-desktop>${tr('Passer en mode ordinateur', 'Switch to desktop mode')}</button>`;
$('invite').querySelectorAll<HTMLElement>('[data-desktop]').forEach((b) => b.addEventListener('click', openDesktopWarning));
$('btn-share').innerHTML = `${ICON.share}${tr('Partager le projet', 'Share the project')}`;
$('btn-share').addEventListener('click', () => void shareProject());

async function shareProject(): Promise<void> {
  const url = new URL('../index.html', location.href).href;
  const c = SIM_MATRIX[caseIdx]!;
  const data = { title: 'Projet Fusée', text: tr(`${c.name()} : simulation 3D du vol et du retour. Découvrez le projet.`, `${c.name()}: 3D simulation of flight and return. Discover the project.`), url };
  if (typeof navigator.share === 'function') {
    try { await navigator.share(data); return; } catch (e) { if ((e as { name?: string }).name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(url); toast(tr('Lien copié', 'Link copied')); } catch { toast(url); }
}

/* ---------- fond 3D de l'accueil (composant desktop inchangé, libéré en quittant l'écran) ---------- */
let hero: PadHeroController | null = null;
let heroToken = 0;
let heroTimer = 0;
let heroVehicle: PadHeroVehicleId | null = null;
async function mountHero(): Promise<void> {
  const want = SIM_MATRIX[caseIdx]!.hero;
  if (hero) { if (heroVehicle !== want) { try { hero.setVehicle(want); heroVehicle = want; } catch { /* ignore */ } } return; }
  const token = ++heroToken;
  const host = $('hero');
  try {
    const mod = await import('../../shared/pad_hero_3d.js');
    if (token !== heroToken) return;
    hero = mod.mountPadHero3D(host, want, { initialTimeHours: 17.5, initialAutoCycle: false });
    heroVehicle = want;
    hero.setLeftOverlayWidthPx(0);
    hero.setAutoRotate(!reduced());
    host.classList.add('live');
  } catch { host.classList.remove('live'); } // pas de WebGL : le dégradé reste
}
function disposeHero(): void {
  heroToken += 1;
  window.clearTimeout(heroTimer);
  try { hero?.dispose(); } catch { /* ignore */ }
  hero = null; heroVehicle = null;
  const host = $('hero'); host.classList.remove('live'); host.innerHTML = '';
}
const wantHero = (): boolean => tab === 'sim' && !running && !document.hidden;
function syncHero(): void {
  window.clearTimeout(heroTimer);
  if (wantHero()) heroTimer = window.setTimeout(() => { if (wantHero()) void mountHero(); }, 260);
  else disposeHero();
}

/* ---------- accueil : cartes de cas, usage, lancement ---------- */
const rail = $('case-rail');
let railCtl: RailController | null = null;
rail.innerHTML = SIM_MATRIX.map((c, i) => `
  <article class="rail-card case-card" data-i="${i}" aria-label="${esc(c.name())}">
    <p class="cc-fact">${esc(c.fact())}</p>
    <h3 class="cc-name">${esc(c.name())}</h3>
    <p class="cc-tag">${esc(c.tagline())}</p>
    <p class="cc-use">${c.usages.map((u) => `<span>${esc(USAGE_LABEL[u]().name)}</span>`).join('')}</p>
  </article>`).join('');
railCtl = enhanceRail(rail);

function renderUsage(): void {
  const c = SIM_MATRIX[caseIdx]!;
  const cur = usageSel[caseIdx]!;
  $('usage-seg').innerHTML = c.usages.map((u) => `<button type="button" role="radio" aria-checked="${u === cur}" tabindex="${u === cur ? 0 : -1}" data-u="${u}">${esc(USAGE_LABEL[u]().name)}</button>`).join('')
    + `<p class="seg-hint" aria-live="polite">${esc(USAGE_LABEL[cur]().hint)}</p>`;
  $('usage-seg').classList.toggle('single', c.usages.length < 2);
  $('usage-seg').querySelectorAll<HTMLElement>('[data-u]').forEach((b) => b.addEventListener('click', () => { usageSel[caseIdx] = b.dataset.u as SimMode; persist(); renderUsage(); }));
  $('btn-launch').innerHTML = `${ICON.play}<span>${tr('Lancer la simulation', 'Start the simulation')}</span>`;
}
$('usage-seg').addEventListener('keydown', (e) => {
  const k = (e as KeyboardEvent).key;
  if (k !== 'ArrowRight' && k !== 'ArrowLeft') return;
  e.preventDefault();
  const us = SIM_MATRIX[caseIdx]!.usages; const i = us.indexOf(usageSel[caseIdx]!);
  usageSel[caseIdx] = us[clamp(i + (k === 'ArrowRight' ? 1 : -1), 0, us.length - 1)]!; persist(); renderUsage();
  ($('usage-seg').querySelector('[aria-checked="true"]') as HTMLElement | null)?.focus();
});

let railRaf = 0;
function railActive(): number {
  const cards = [...rail.querySelectorAll<HTMLElement>(':scope > .rail-card')];
  const mid = rail.scrollLeft + rail.clientWidth / 2;
  let best = 0, bd = Infinity;
  cards.forEach((c, i) => { const d = Math.abs(c.offsetLeft + c.offsetWidth / 2 - mid); if (d < bd) { bd = d; best = i; } });
  return best;
}
function syncCase(): void {
  railRaf = 0;
  const i = railActive();
  rail.querySelectorAll<HTMLElement>('.rail-card').forEach((c, k) => c.classList.toggle('sel', k === i));
  if (i === caseIdx) return;
  caseIdx = i; persist(); renderUsage(); syncHero();
}
rail.addEventListener('scroll', () => { if (!railRaf) railRaf = requestAnimationFrame(syncCase); }, { passive: true });
rail.addEventListener('click', (e) => {
  const card = (e.target as HTMLElement).closest<HTMLElement>('.rail-card');
  if (!card) return;
  const i = Number(card.dataset.i);
  if (i !== caseIdx) railCtl?.scrollToIndex(i); else launch();
});

/* ---------- la simulation réelle : iframe du cockpit en lecture seule ---------- */
const frame = $<HTMLIFrameElement>('sim-frame');
let curRun: { study: string; mode: SimMode } | null = null;
let paused = false;
let ended = false;
let loadTimer = 0;

const lang = (): string => (getLang() === 'en' ? 'en' : 'fr');
function cockpitSrc(study: string, mode: SimMode): string {
  const base = SIM_MATRIX.find((c) => c.study === study)?.page ?? COCKPIT_URL;
  const q = new URLSearchParams({ ro: '1', study, mode, lang: lang() });
  return `${base}?${q.toString()}`;
}
function post(cmd: 'play' | 'pause' | 'restart'): void {
  try { frame.contentWindow?.postMessage({ type: 'pf-cockpit-cmd', cmd }, location.origin); } catch { /* ignore */ }
}
function setPausedUi(p: boolean): void {
  paused = p;
  const b = $('run-pause');
  b.innerHTML = p ? ICON.play : ICON.pause;
  b.setAttribute('aria-pressed', String(p));
  b.setAttribute('aria-label', p ? tr('Reprendre', 'Resume') : tr('Mettre en pause', 'Pause'));
}
function showLoading(on: boolean): void {
  window.clearTimeout(loadTimer);
  $('sim-loading').classList.toggle('on', on);
  if (on) { $('sim-loading-t').textContent = tr('Chargement de la simulation…', 'Loading the simulation…'); loadTimer = window.setTimeout(() => $('sim-loading').classList.remove('on'), 12000); }
}
function setRunning(on: boolean): void {
  running = on;
  if (!on) { frameIdle = false; window.clearTimeout(uiIdleTimer); document.body.classList.remove('sim-idle'); }
  $('sim-home').hidden = on; $('sim-run').hidden = !on;
  document.body.dataset.run = on ? '1' : '';
  syncHero();
}
function launch(): void {
  const c = SIM_MATRIX[caseIdx]!; const mode = usageSel[caseIdx]!;
  curRun = { study: c.study, mode };
  ended = false; $('end-card').hidden = true; setPausedUi(false);
  $('run-title').textContent = `${c.name()} · ${USAGE_LABEL[mode]().name}`;
  setRunning(true); showLoading(true);
  frame.title = `${c.name()} · ${USAGE_LABEL[mode]().name}`;
  frame.src = cockpitSrc(c.study, mode);
  $('run-back').focus({ preventScroll: true });
}
/** Libère l'iframe (batterie, GPU) : src vide. */
function releaseFrame(): void {
  window.clearTimeout(loadTimer);
  frame.src = 'about:blank';
}
function stopRun(): void {
  releaseFrame(); curRun = null; ended = false;
  $('end-card').hidden = true; $('sim-loading').classList.remove('on');
  setRunning(false);
}
$('btn-launch').addEventListener('click', launch);
$('run-back').addEventListener('click', stopRun);
$('run-pause').addEventListener('click', () => { const p = !paused; setPausedUi(p); post(p ? 'pause' : 'play'); });
$('run-restart').addEventListener('click', replay);
function replay(): void {
  ended = false; $('end-card').hidden = true; setPausedUi(false); post('restart');
}
frame.addEventListener('load', () => { if (curRun) window.setTimeout(() => $('sim-loading').classList.remove('on'), 1800); });

function renderEndCard(): void {
  if (!curRun) return;
  const c = SIM_MATRIX[caseIdx]!;
  const others = c.usages.filter((u) => u !== curRun!.mode);
  const next = others[0];
  $('end-card').innerHTML = `
    <p class="end-t">${tr('Simulation terminée', 'Simulation finished')}</p>
    <div class="end-btns">
      <button class="cta sm" type="button" data-e="replay">${tr('Rejouer', 'Replay')}</button>
      ${next ? `<button class="ghost" type="button" data-e="other">${tr(`Essayer : ${esc(USAGE_LABEL[next]().name)}`, `Try: ${esc(USAGE_LABEL[next]().name)}`)}</button>` : ''}
    </div>
    <button class="linkish" type="button" data-e="desk">${tr('Passer en mode ordinateur pour régler', 'Switch to desktop mode to tune')}${ICON.chev}</button>`;
  const root = $('end-card');
  root.querySelector('[data-e="replay"]')!.addEventListener('click', replay);
  root.querySelector('[data-e="other"]')?.addEventListener('click', () => { if (next) { usageSel[caseIdx] = next; persist(); renderUsage(); launch(); } });
  root.querySelector('[data-e="desk"]')!.addEventListener('click', openDesktopWarning);
  root.hidden = false;
}

/* Mode cinéma : le cadre signale « idle » / « active ». La barre d'onglets est hors du cadre : un contact à sa place
 * (invisible) ne réveille pas le cadre ; on réveille donc l'interface ici, puis on la retire de nouveau après le même
 * délai si le cadre est toujours inactif. */
const UI_IDLE_MS = 4000;
let frameIdle = false;
let uiIdleTimer = 0;
function wakeUi(): boolean {
  if (!document.body.classList.contains('sim-idle')) return false;
  document.body.classList.remove('sim-idle');
  window.clearTimeout(uiIdleTimer);
  uiIdleTimer = window.setTimeout(() => { if (frameIdle && running && !paused && !ended) document.body.classList.add('sim-idle'); }, UI_IDLE_MS);
  return true;
}
document.addEventListener('pointerdown', () => {
  if (!running || !wakeUi()) return;
  // Le contact qui réveille l'interface ne doit pas aussi actionner le bouton redevenu visible (changement d'onglet involontaire).
  const swallow = (ev: Event): void => { ev.stopPropagation(); ev.preventDefault(); };
  document.addEventListener('click', swallow, { capture: true, once: true });
  window.setTimeout(() => document.removeEventListener('click', swallow, true), 700);
}, { capture: true, passive: true });

window.addEventListener('message', (e: MessageEvent) => {
  if (e.origin !== location.origin || e.source !== frame.contentWindow) return;
  const d = e.data as { type?: string; state?: string; mode?: string; study?: string } | null;
  if (!d || d.type !== 'pf-cockpit' || !curRun) return;
  if ((d.mode && d.mode !== curRun.mode) || (d.study && d.study !== curRun.study)) return;
  if (d.state === 'idle') { frameIdle = true; window.clearTimeout(uiIdleTimer); document.body.classList.add('sim-idle'); }
  else if (d.state === 'active') { frameIdle = false; window.clearTimeout(uiIdleTimer); document.body.classList.remove('sim-idle'); }
  else if (d.state === 'unsupported') showLoading(false);
  else if (d.state === 'ready') showLoading(false);
  else if (d.state === 'ended') { showLoading(false); ended = true; renderEndCard(); }
});

// Une feuille ouverte par-dessus la simulation la met en pause, puis la reprend à la fermeture.
let pausedBySheet = false;
onSheetChange((open) => {
  if (!running) return;
  if (open && !paused) { pausedBySheet = true; post('pause'); }
  else if (!open && pausedBySheet) { pausedBySheet = false; if (!paused) post('play'); }
});

/* ---------- onglets : actionneur et physique (scènes existantes) ---------- */
const techMods = import.meta.glob<Record<string, unknown>>('./scene_{actuator,physics}.ts');
const TECH: Record<'act' | 'phy', { file: string; fn: string; host: string; handle: SceneHandle | null; loading: boolean }> = {
  act: { file: './scene_actuator.ts', fn: 'mountActuatorScene', host: 'host-act', handle: null, loading: false },
  phy: { file: './scene_physics.ts', fn: 'mountPhysicsScene', host: 'host-phy', handle: null, loading: false },
};
async function ensureTech(id: 'act' | 'phy'): Promise<void> {
  const t = TECH[id];
  if (t.handle || t.loading) return;
  t.loading = true;
  try {
    const mod = await techMods[t.file]!();
    const fn = mod[t.fn];
    if (typeof fn !== 'function') return;
    t.handle = (fn as MountScene)($(t.host), ctx);
    t.handle.setActive(tab === id && !document.hidden);
  } catch { /* la vue reste vide : pas de crash du shell */ } finally { t.loading = false; }
}
const syncTech = (): void => {
  (['act', 'phy'] as const).forEach((id) => TECH[id].handle?.setActive(tab === id && !document.hidden));
};

/* ---------- barre d'onglets ---------- */
const tabbar = $('tabbar');
tabbar.innerHTML = TABS.map((t, i) => `<button type="button" role="tab" id="tab-${t.id}" aria-controls="view-${t.id}" aria-selected="false" tabindex="${i === 0 ? 0 : -1}" data-t="${t.id}">${t.icon}<span>${esc(t.label())}</span></button>`).join('');
tabbar.querySelectorAll<HTMLElement>('[data-t]').forEach((b) => b.addEventListener('click', () => selectTab(b.dataset.t as TabId)));
tabbar.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  e.preventDefault();
  const i = clamp(TABS.findIndex((t) => t.id === tab) + (e.key === 'ArrowRight' ? 1 : -1), 0, TABS.length - 1);
  selectTab(TABS[i]!.id); $('tab-' + TABS[i]!.id).focus();
});

let booted = false;
function selectTab(id: TabId): void {
  const prev = tab;
  if (booted && id === prev) return;
  booted = true;
  tab = id; persist();
  if (prev === 'sim' && id !== 'sim' && running) releaseFrame(); // on libère le cockpit en quittant l'onglet
  if (id === 'sim' && prev !== 'sim' && running && curRun) { // retour : la simulation repart du début
    ended = false; $('end-card').hidden = true; setPausedUi(false); showLoading(true);
    frame.src = cockpitSrc(curRun.study, curRun.mode);
  }
  for (const t of TABS) {
    const on = t.id === id;
    $('view-' + t.id).hidden = !on;
    const b = $('tab-' + t.id); b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1;
  }
  document.body.dataset.tab = id;
  if (id === 'act' || id === 'phy') void ensureTech(id);
  syncTech(); syncHero();
}

document.addEventListener('visibilitychange', () => { syncTech(); syncHero(); if (running && document.hidden && !paused) post('pause'); else if (running && !document.hidden && !paused && !isSheetOpen()) post('play'); });
window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && running && !isSheetOpen()) stopRun(); });
window.addEventListener('pagehide', () => { disposeHero(); releaseFrame(); for (const t of Object.values(TECH)) { try { t.handle?.destroy(); } catch { /* ignore */ } } });
void ended;

/* ---------- démarrage ---------- */
renderUsage();
selectTab(tab);
requestAnimationFrame(() => {
  railCtl?.scrollToIndex(caseIdx);
  rail.querySelectorAll<HTMLElement>('.rail-card').forEach((c, k) => c.classList.toggle('sel', k === caseIdx));
});
