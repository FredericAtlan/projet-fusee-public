import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { tr } from '@projetfusee/specs';
import {
  ALTITUDE_MILESTONES,
  computeNiceScaleBar,
  type EarthOrbitalView,
} from './earth_scale_scene.js';

export type SimViewMode = 'z' | 'x' | 'y' | '3d' | 'quad' | 'earth';
export type SimScaleMode = 'rocket' | 'trajectory';

export interface SimViewOptions {
  readonly container: HTMLElement;
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly initialMode?: SimViewMode;
  readonly initialScaleMode?: SimScaleMode;
  readonly initialOrtho?: boolean;
  readonly initialTrace?: boolean;
  readonly initialHud?: boolean;
  /** Optionnel : scène 3D planétaire dédiée (« Terre / Orbite ») ; le contrôleur la libère dans `dispose()`. */
  readonly earthView?: EarthOrbitalView;
  /** Optionnel : conteneur dédié au-dessus du viewport pour la barre de vues (évite tout recouvrement HUD). */
  readonly toolbarContainer?: HTMLElement;
  /** Optionnel : objets d'arrière-plan (skyDome, starField) rendus en perspective même sur les vues orthographiques X/Y/Z. */
  readonly backgroundObjects?: readonly THREE.Object3D[];
  /** Optionnel : objets de trace de trajectoire pilotés par le bouton Trace ON/OFF (touche T). */
  readonly trajectoryObjects?: readonly THREE.Object3D[];
  /** Optionnel : éléments DOM des KPI avioniques (HUD) pilotés par le bouton KPI ON/OFF (touche H). */
  readonly hudElements?: readonly HTMLElement[];
  /** Optionnel : conteneur mis en plein écran (barre de vues + viewport 3D + HUD). */
  readonly fullscreenTarget?: HTMLElement;
  /** Optionnel : callback appelé avant le rendu de chaque caméra (pour centrer skyDome/stars sur la caméra). */
  readonly onBeforeCameraRender?: (cam: THREE.Camera) => void;
  /** Optionnel : déclenché à chaque changement de mode de vue. */
  readonly onModeChange?: (mode: SimViewMode) => void;
  /** Optionnel : déclenché à chaque changement d'échelle de cadrage (1:1 / Traj). */
  readonly onScaleModeChange?: (scale: SimScaleMode) => void;
}

const VIEW_CSS_ID = 'sim-views-shared-css';

function ensureViewStyles(): void {
  if (document.getElementById(VIEW_CSS_ID)) return;
  const st = document.createElement('style');
  st.id = VIEW_CSS_ID;
  st.textContent = `
    .sv-bar {
      display: inline-flex; flex-wrap: wrap; align-items: center; gap: 3px; z-index: 9;
      background: rgba(8, 14, 28, 0.88); border: 1px solid rgba(56, 189, 248, 0.34);
      border-radius: 7px; padding: 3px 5px; backdrop-filter: blur(5px);
      pointer-events: auto; font-family: ui-monospace, 'SFMono-Regular', Menlo, monospace;
    }
    .sv-bar.floating {
      position: absolute; top: 44px; left: 50%; transform: translateX(-50%);
    }
    .sv-bar button {
      background: transparent; color: #94a3b8; border: 1px solid transparent;
      border-radius: 4px; padding: 3px 7px; font-size: 0.66rem; font-weight: 700;
      cursor: pointer; letter-spacing: 0.03em; white-space: nowrap;
    }
    .sv-bar button:hover { color: #e2e8f0; background: rgba(56, 189, 248, 0.12); }
    .sv-bar button.active {
      background: rgba(56, 189, 248, 0.22); color: #e0f2fe;
      border-color: rgba(56, 189, 248, 0.65);
    }
    .sv-bar .sv-sep { width: 1px; height: 14px; background: rgba(148, 163, 184, 0.28); margin: 0 2px; }
    .sv-quad-overlay {
      position: absolute; inset: 0; pointer-events: none; z-index: 4; display: none;
    }
    .sv-quad-overlay.active { display: block; }
    .sv-quad-vline {
      position: absolute; top: 0; bottom: 0; left: 50%; width: 1px;
      background: rgba(56, 189, 248, 0.42);
    }
    .sv-quad-hline {
      position: absolute; left: 0; right: 0; top: 50%; height: 1px;
      background: rgba(56, 189, 248, 0.42);
    }
    .sv-qlabel {
      position: absolute; font-family: ui-monospace, 'SFMono-Regular', Menlo, monospace;
      font-size: 0.62rem; font-weight: 700; letter-spacing: 0.05em;
      color: #bae6fd; background: rgba(7, 13, 25, 0.78);
      border: 1px solid rgba(56, 189, 248, 0.35); border-radius: 4px;
      padding: 2px 6px; pointer-events: auto; cursor: pointer;
    }
    .sv-qlabel:hover { background: rgba(56, 189, 248, 0.28); color: #ffffff; }
    .sv-qlabel.tl { bottom: calc(50% + 8px); left: 10px; }
    .sv-qswap {
      position: absolute; bottom: calc(50% + 8px); left: 144px;
      font-family: ui-monospace, 'SFMono-Regular', Menlo, monospace;
      font-size: 0.6rem; font-weight: 700; color: #7dd3fc;
      background: rgba(7, 13, 25, 0.84); border: 1px solid rgba(56, 189, 248, 0.45);
      border-radius: 4px; padding: 2px 6px; pointer-events: auto; cursor: pointer;
    }
    .sv-qswap:hover { background: rgba(56, 189, 248, 0.28); color: #ffffff; }
    .sv-qlabel.tr { bottom: calc(50% + 8px); left: calc(50% + 10px); }
    .sv-qlabel.bl { top: calc(50% + 8px); left: 10px; }
    .sv-qlabel.br { top: calc(50% + 8px); left: calc(50% + 10px); }
    .sv-scalebar {
      position: absolute; bottom: 72px; left: 106px; z-index: 6;
      pointer-events: none; background: rgba(7, 13, 25, 0.78);
      border: 1px solid rgba(56, 189, 248, 0.28); border-radius: 6px;
      padding: 5px 9px; display: flex; align-items: center; gap: 10px;
      font-family: ui-monospace, 'SFMono-Regular', Menlo, monospace;
      color: #e2e8f0; backdrop-filter: blur(4px);
    }
    .sv-sb-col { display: flex; flex-direction: column; gap: 2px; }
    .sv-sb-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 0.62rem; font-weight: 700; color: #7dd3fc; }
    .sv-sb-badge { font-size: 0.54rem; padding: 1px 4px; border-radius: 3px; background: rgba(56, 189, 248, 0.18); color: #bae6fd; border: 1px solid rgba(56, 189, 248, 0.35); }
    .sv-sb-bar {
      height: 6px; border-left: 2px solid #38bdf8; border-right: 2px solid #38bdf8;
      border-bottom: 2px solid #38bdf8; box-sizing: border-box;
      transition: width 80ms linear;
    }
    .sv-sb-ms {
      font-size: 0.6rem; color: #cbd5e1; border-left: 1px solid rgba(148, 163, 184, 0.28);
      padding-left: 9px; line-height: 1.3; white-space: nowrap;
    }
    .sv-sb-ms b { color: #34d399; }
    .sv-sb-ms .sv-ms-next { color: #94a3b8; font-size: 0.56rem; }
    .sv-triad {
      position: absolute; bottom: 72px; right: 12px; z-index: 6;
      pointer-events: none; background: rgba(7, 13, 25, 0.72);
      border: 1px solid rgba(56, 189, 248, 0.26); border-radius: 6px;
      padding: 4px 6px; display: flex; flex-direction: column; align-items: center; gap: 2px;
      font-family: ui-monospace, 'SFMono-Regular', Menlo, monospace;
    }
    .sv-triad-lbl { font-size: 0.58rem; color: #94a3b8; font-weight: 700; letter-spacing: 0.04em; }
    @media (max-width: 700px) {
      .sv-bar.floating {
        top: auto; bottom: 0.4rem; left: 0.4rem; right: 0.4rem; transform: none;
        flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; padding: 4px 6px;
      }
      .sv-bar.floating::-webkit-scrollbar { display: none; }
      .sv-bar button { min-height: 32px; white-space: nowrap; flex: 0 0 auto; }
      .sv-scalebar, .sv-triad { display: none !important; }
    }
    .sv-fs-target:fullscreen,
    .sv-fs-target:-webkit-full-screen,
    .sv-fs-target.sv-fs-fallback {
      position: fixed !important; inset: 0 !important;
      width: 100vw !important; height: 100vh !important;
      max-width: none !important; max-height: none !important;
      margin: 0 !important; padding: 8px !important;
      background: #060b14 !important; z-index: 9999 !important;
      display: flex !important; flex-direction: column !important; gap: 6px !important;
      box-sizing: border-box !important;
    }
    .sv-fs-target:fullscreen .stage-wrap,
    .sv-fs-target:-webkit-full-screen .stage-wrap,
    .sv-fs-target.sv-fs-fallback .stage-wrap,
    .sv-fs-target:fullscreen .viewport-wrap,
    .sv-fs-target.sv-fs-fallback .viewport-wrap {
      flex: 1 !important; height: auto !important; min-height: 0 !important;
      width: 100% !important; border-radius: 6px !important;
    }
  `;
  document.head.appendChild(st);
}

/**
 * Contrôleur partagé des vues 3D / X / Y / Z / QUAD (2×2) / Terre (orbite) pour les simulateurs Three.js.
 * - Vues X, Y, Z orthographiques (ou perspective au choix) avec zoom molette et barre d'échelle calibrée.
 * - Vue 3D libre avec OrbitControls verrouillé sur la cible mobile (la fusée ou le milieu trajectoire).
 * - Vue Terre 3D sphérique avec limbe atmosphérique, Cap Canaveral, barge ASDS et arc orbital.
 * - Sélecteur d'échelle rapide 1:1 / Traj / Terre et mode QUAD 2×2 avec bascule TL 3D ↔ Terre.
 */
export class SimViewController {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly earthView?: EarthOrbitalView;
  private readonly onBeforeCameraRender?: (cam: THREE.Camera) => void;
  private readonly onModeChange?: (mode: SimViewMode) => void;
  private readonly onScaleModeChange?: (scale: SimScaleMode) => void;

  private mode: SimViewMode;
  private lastNonEarthMode: Exclude<SimViewMode, 'earth'>;
  private scaleMode: SimScaleMode;
  private quadEarthTL = false;
  private pendingOrbitReset = false;
  private useOrtho: boolean;
  private traceVisible: boolean;
  private hudVisible: boolean;
  private readonly trajectoryObjects: readonly THREE.Object3D[];
  private readonly hudElements: readonly HTMLElement[];
  private readonly fsTarget: HTMLElement;
  private isFsFallback = false;
  private resizeObserver: ResizeObserver | null = null;
  private zoomScale = 1.0;

  private readonly cam3d: THREE.PerspectiveCamera;
  private readonly camPerspAxis: THREE.PerspectiveCamera;
  private readonly camOrthoAxis: THREE.OrthographicCamera;
  private readonly camBgPersp: THREE.PerspectiveCamera;
  private readonly camEarth: THREE.PerspectiveCamera | null;
  private readonly hasBgLayer: boolean;
  private readonly controls: OrbitControls;
  private readonly earthControls: OrbitControls | null;

  private readonly lastTarget = new THREE.Vector3(0, 20, 0);
  private readonly orbitOffset = new THREE.Vector3(70, 34, 130);
  private targetInitialized = false;
  private readonly lastEarthTarget = new THREE.Vector3();
  private earthTargetInitialized = false;

  private readonly barEl: HTMLDivElement;
  private readonly quadEl: HTMLDivElement;
  private readonly triadEl: HTMLDivElement;
  private readonly scaleBarEl: HTMLDivElement;
  private lastScaleText = '';

  private readonly onKeyDown: (ev: KeyboardEvent) => void;
  private readonly onWheel: (ev: WheelEvent) => void;
  private readonly onFsChange: () => void;

  constructor(opts: SimViewOptions) {
    ensureViewStyles();
    this.container = opts.container;
    this.renderer = opts.renderer;
    this.scene = opts.scene;
    this.earthView = opts.earthView;
    this.mode = opts.initialMode ?? 'z';
    this.lastNonEarthMode = this.mode === 'earth' ? 'z' : this.mode;
    this.scaleMode = opts.initialScaleMode ?? 'rocket';
    this.useOrtho = opts.initialOrtho ?? true;
    this.traceVisible = opts.initialTrace ?? true;
    this.hudVisible = opts.initialHud ?? true;
    this.trajectoryObjects = opts.trajectoryObjects ?? [];
    this.hudElements = opts.hudElements ?? [];
    this.fsTarget = opts.fullscreenTarget ?? opts.container.parentElement ?? opts.container;
    this.fsTarget.classList.add('sv-fs-target');
    this.onBeforeCameraRender = opts.onBeforeCameraRender;
    this.onModeChange = opts.onModeChange;
    this.onScaleModeChange = opts.onScaleModeChange;

    const w = Math.max(this.container.clientWidth, 300);
    const h = Math.max(this.container.clientHeight, 300);
    const aspect = w / h;

    this.cam3d = new THREE.PerspectiveCamera(46, aspect, 0.5, 2_500_000);
    this.cam3d.position.copy(this.lastTarget).add(this.orbitOffset);
    this.camPerspAxis = new THREE.PerspectiveCamera(42, aspect, 0.5, 2_500_000);
    this.camOrthoAxis = new THREE.OrthographicCamera(-60 * aspect, 60 * aspect, 60, -60, -1_500_000, 2_500_000);
    this.camBgPersp = new THREE.PerspectiveCamera(46, aspect, 1.0, 65000);

    this.hasBgLayer = Boolean(opts.backgroundObjects && opts.backgroundObjects.length > 0);
    if (this.hasBgLayer && opts.backgroundObjects) {
      for (const obj of opts.backgroundObjects) {
        obj.layers.set(1);
      }
      // Caméras perspective voient couche 0 (scène) + couche 1 (ciel/horizon/étoiles)
      this.cam3d.layers.enable(0);
      this.cam3d.layers.enable(1);
      this.camPerspAxis.layers.enable(0);
      this.camPerspAxis.layers.enable(1);
      // En mode Ortho : camBgPersp rend uniquement la couche 1, camOrthoAxis rend uniquement la couche 0
      this.camBgPersp.layers.set(1);
      this.camOrthoAxis.layers.set(0);
    }

    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.display = 'block';
    this.controls = new OrbitControls(this.cam3d, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.enablePan = false;
    this.controls.minDistance = 12;
    this.controls.maxDistance = 1_500_000;
    this.controls.target.copy(this.lastTarget);

    if (this.earthView) {
      this.camEarth = new THREE.PerspectiveCamera(44, aspect, 0.5, 20000);
      const initOff = this.earthView.getInitialCameraOffset();
      this.camEarth.position.copy(this.earthView.target).add(initOff);
      this.lastEarthTarget.copy(this.earthView.target);
      this.earthTargetInitialized = true;
      this.earthControls = new OrbitControls(this.camEarth, this.renderer.domElement);
      this.earthControls.enableDamping = true;
      this.earthControls.dampingFactor = 0.08;
      this.earthControls.enablePan = false;
      this.earthControls.minDistance = 18;
      this.earthControls.maxDistance = 2600;
      this.earthControls.target.copy(this.earthView.target);
      this.earthControls.update();
    } else {
      this.camEarth = null;
      this.earthControls = null;
    }

    // Barre flottante de sélection des vues, d'échelle et d'options HUD
    this.barEl = document.createElement('div');
    this.barEl.className = 'sv-bar';
    const earthBtnHtml = this.earthView
      ? `<button data-v="earth" title="${tr('Vue Terre 3D courbée & arc orbital (touche 6)', 'Curved 3D Earth view & orbital arc (key 6)')}">🌍 ${tr('Terre', 'Earth')}</button>`
      : '';
    this.barEl.innerHTML = `
      <button data-v="z" title="${tr('Vue Profil X/Y (touche 1)', 'Side view X/Y (key 1)')}">${tr('Z Profil', 'Z Side')}</button>
      <button data-v="x" title="${tr('Vue Face Z/Y (touche 2)', 'Front view Z/Y (key 2)')}">${tr('X Face', 'X Front')}</button>
      <button data-v="y" title="${tr('Vue Dessus X/Z (touche 3)', 'Top view X/Z (key 3)')}">${tr('Y Dessus', 'Y Top')}</button>
      <button data-v="3d" title="${tr('Vue 3D libre souris (touche 4)', 'Free 3D mouse view (key 4)')}">${tr('3D Libre', 'Free 3D')}</button>
      <button data-v="quad" title="${tr('4 vues simultanées (touche 5)', '4 simultaneous views (key 5)')}">QUAD 2×2</button>
      ${earthBtnHtml}
      <span class="sv-sep"></span>
      <button data-scale="rocket" title="${tr('Cadrage 1:1 autour du lanceur (touche G)', '1:1 framing around the launcher (key G)')}">1:1</button>
      <button data-scale="trajectory" title="${tr('Cadrage Trajectoire complète pas de tir → fusée (touche G)', 'Full trajectory framing pad → rocket (key G)')}">Traj</button>
      <span class="sv-sep"></span>
      <button data-ortho="1" title="${tr('Basculer projection Orthographique / Perspective sur X, Y, Z', 'Toggle Orthographic / Perspective projection on X, Y, Z')}">Ortho</button>
      <button data-trace="1" title="${tr('Afficher / masquer la trace de trajectoire (touche T)', 'Show / hide the trajectory trace (key T)')}">Trace ON</button>
      <button data-hud="1" title="${tr('Afficher / masquer les KPI avioniques (touche H)', 'Show / hide the avionics KPIs (key H)')}">KPI ON</button>
      <span class="sv-sep"></span>
      <button data-fs="1" title="${tr('Basculer en plein écran (touche F)', 'Toggle fullscreen (key F)')}">${tr('⛶ Plein écran', '⛶ Fullscreen')}</button>
    `;

    // Grille & étiquettes mode QUAD
    this.quadEl = document.createElement('div');
    this.quadEl.className = 'sv-quad-overlay';
    const swapBtnHtml = this.earthView
      ? `<button class="sv-qswap" data-qswap="1" title="${tr('Basculer ce cadran entre 3D Libre et Terre 3D', 'Switch this quadrant between Free 3D and 3D Earth')}">⇄ 🌍 ${tr('Terre', 'Earth')}</button>`
      : '';
    this.quadEl.innerHTML = `
      <div class="sv-quad-vline"></div>
      <div class="sv-quad-hline"></div>
      <button class="sv-qlabel tl" data-q="3d" title="${tr('Cliquer pour agrandir', 'Click to enlarge')}">${tr('3D · LIBRE', '3D · FREE')}</button>
      ${swapBtnHtml}
      <button class="sv-qlabel tr" data-q="z" title="${tr('Cliquer pour agrandir Profil Z', 'Click to enlarge Z Side view')}">${tr('Z · PROFIL (X / Y)', 'Z · SIDE (X / Y)')}</button>
      <button class="sv-qlabel bl" data-q="x" title="${tr('Cliquer pour agrandir Face X', 'Click to enlarge X Front view')}">${tr('X · FACE (Z / Y)', 'X · FRONT (Z / Y)')}</button>
      <button class="sv-qlabel br" data-q="y" title="${tr('Cliquer pour agrandir Dessus Y', 'Click to enlarge Y Top view')}">${tr('Y · DESSUS (X / Z)', 'Y · TOP (X / Z)')}</button>
    `;

    // Trièdre compact X / Y / Z
    this.triadEl = document.createElement('div');
    this.triadEl.className = 'sv-triad';

    // Barre d'échelle calibrée dynamique + palier d'altitude
    this.scaleBarEl = document.createElement('div');
    this.scaleBarEl.className = 'sv-scalebar';

    const parent = this.container.parentElement ?? this.container;
    if (getComputedStyle(parent).position === 'static') {
      parent.style.position = 'relative';
    }
    parent.appendChild(this.quadEl);
    if (opts.toolbarContainer) {
      opts.toolbarContainer.appendChild(this.barEl);
    } else {
      this.barEl.classList.add('floating');
      parent.appendChild(this.barEl);
    }
    parent.appendChild(this.scaleBarEl);
    parent.appendChild(this.triadEl);

    this.barEl.querySelectorAll<HTMLButtonElement>('button[data-v]').forEach((b) => {
      b.addEventListener('click', () => {
        const m = b.dataset.v as SimViewMode;
        this.setMode(m);
      });
    });
    this.barEl.querySelectorAll<HTMLButtonElement>('button[data-scale]').forEach((b) => {
      b.addEventListener('click', () => {
        const sc = b.dataset.scale as SimScaleMode;
        if (this.mode === 'earth') {
          this.setMode(this.lastNonEarthMode);
        }
        this.setScaleMode(sc);
      });
    });
    const orthoBtn = this.barEl.querySelector<HTMLButtonElement>('button[data-ortho]');
    orthoBtn?.addEventListener('click', () => {
      this.useOrtho = !this.useOrtho;
      this.syncUi();
    });
    const traceBtn = this.barEl.querySelector<HTMLButtonElement>('button[data-trace]');
    traceBtn?.addEventListener('click', () => {
      this.setTraceVisible(!this.traceVisible);
    });
    const hudBtn = this.barEl.querySelector<HTMLButtonElement>('button[data-hud]');
    hudBtn?.addEventListener('click', () => {
      this.setHudVisible(!this.hudVisible);
    });
    const fsBtn = this.barEl.querySelector<HTMLButtonElement>('button[data-fs]');
    fsBtn?.addEventListener('click', () => {
      void this.toggleFullscreen();
    });
    this.quadEl.querySelectorAll<HTMLButtonElement>('button[data-q]').forEach((b) => {
      b.addEventListener('click', () => {
        if (b.classList.contains('tl') && this.quadEarthTL && this.earthView) {
          this.setMode('earth');
          return;
        }
        this.setMode(b.dataset.q as SimViewMode);
      });
    });
    const qSwapBtn = this.quadEl.querySelector<HTMLButtonElement>('button[data-qswap]');
    qSwapBtn?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.quadEarthTL = !this.quadEarthTL;
      this.syncUi();
    });

    this.onKeyDown = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
      // Raccourcis du navigateur (Cmd/Ctrl+F, Cmd+T, Alt+…) : ne pas les détourner en changements de vue.
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
      if (ev.key === '1') this.setMode('z');
      else if (ev.key === '2') this.setMode('x');
      else if (ev.key === '3') this.setMode('y');
      else if (ev.key === '4') this.setMode('3d');
      else if (ev.key === '5') this.setMode('quad');
      else if (ev.key === '6' && this.earthView) this.setMode('earth');
      else if (ev.key.toLowerCase() === 'g') {
        if (this.mode === 'earth') this.setMode(this.lastNonEarthMode);
        this.setScaleMode(this.scaleMode === 'rocket' ? 'trajectory' : 'rocket');
      } else if (ev.key.toLowerCase() === 't') this.setTraceVisible(!this.traceVisible);
      else if (ev.key.toLowerCase() === 'h') this.setHudVisible(!this.hudVisible);
      else if (ev.key.toLowerCase() === 'f') void this.toggleFullscreen();
      else if (ev.key === 'Escape' && this.isFsFallback) void this.toggleFullscreen();
    };
    window.addEventListener('keydown', this.onKeyDown);

    this.onFsChange = () => {
      if (document.fullscreenElement !== this.fsTarget && !this.isFsFallback) {
        this.fsTarget.classList.remove('sv-fs-fallback');
      }
      this.syncUi();
      requestAnimationFrame(() => this.resize());
    };
    document.addEventListener('fullscreenchange', this.onFsChange);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(this.container);
    }

    this.onWheel = (ev: WheelEvent) => {
      if (this.mode === '3d' || this.mode === 'earth') return; // géré par OrbitControls
      ev.preventDefault();
      const factor = ev.deltaY > 0 ? 1.12 : 0.89;
      this.zoomScale = Math.max(0.15, Math.min(18.0, this.zoomScale * factor));
    };
    this.renderer.domElement.addEventListener('wheel', this.onWheel, { passive: false });

    this.syncUi();
  }

  getMode(): SimViewMode {
    return this.mode;
  }

  getScaleMode(): SimScaleMode {
    return this.scaleMode;
  }

  setScaleMode(scale: SimScaleMode): void {
    if (this.scaleMode === scale) {
      this.syncUi();
      return;
    }
    this.scaleMode = scale;
    this.zoomScale = 1.0;
    this.pendingOrbitReset = true;
    this.syncUi();
    this.onScaleModeChange?.(scale);
  }

  getEarthCameraDistance(): number {
    if (!this.camEarth || !this.earthView) return 180;
    return this.camEarth.position.distanceTo(this.earthView.target);
  }

  isOrtho(): boolean {
    return this.useOrtho;
  }

  isTraceVisible(): boolean {
    return this.traceVisible;
  }

  setTraceVisible(visible: boolean): void {
    this.traceVisible = visible;
    for (const obj of this.trajectoryObjects) {
      obj.visible = visible;
    }
    this.earthView?.setTraceVisible(visible);
    this.syncUi();
  }

  isHudVisible(): boolean {
    return this.hudVisible;
  }

  setHudVisible(visible: boolean): void {
    this.hudVisible = visible;
    this.syncUi();
  }

  isFullscreen(): boolean {
    return document.fullscreenElement === this.fsTarget || this.isFsFallback;
  }

  async toggleFullscreen(): Promise<void> {
    if (document.fullscreenElement === this.fsTarget) {
      try {
        await document.exitFullscreen();
      } catch {
        // ignore
      }
      this.isFsFallback = false;
      this.fsTarget.classList.remove('sv-fs-fallback');
      this.syncUi();
      requestAnimationFrame(() => this.resize());
      return;
    }
    if (this.isFsFallback) {
      this.isFsFallback = false;
      this.fsTarget.classList.remove('sv-fs-fallback');
      this.syncUi();
      requestAnimationFrame(() => this.resize());
      return;
    }
    if (typeof this.fsTarget.requestFullscreen === 'function') {
      try {
        await Promise.race([
          this.fsTarget.requestFullscreen(),
          new Promise<void>((resolve) => window.setTimeout(resolve, 180)),
        ]);
      } catch {
        // Bascule propre en pseudo-plein-écran CSS ci-dessous
      }
      if (document.fullscreenElement === this.fsTarget) {
        this.syncUi();
        requestAnimationFrame(() => this.resize());
        return;
      }
    }
    this.isFsFallback = true;
    this.fsTarget.classList.add('sv-fs-fallback');
    this.syncUi();
    requestAnimationFrame(() => this.resize());
  }

  setMode(mode: SimViewMode): void {
    if (mode === 'earth' && !this.earthView) return;
    if (this.mode === mode) return;
    if (mode !== 'earth') {
      this.lastNonEarthMode = mode;
    }
    this.mode = mode;
    this.syncUi();
    this.onModeChange?.(mode);
  }

  resetZoom(): void {
    this.zoomScale = 1.0;
  }

  /** Met à jour la position de référence de la caméra 3D (changement de véhicule / use-case). */
  resetOrbitForDistance(dist: number): void {
    this.orbitOffset.set(dist * 0.52, dist * 0.24, dist * 0.85);
    this.cam3d.position.copy(this.lastTarget).add(this.orbitOffset);
    this.controls.target.copy(this.lastTarget);
    this.controls.update();
    this.zoomScale = 1.0;
  }

  private syncUi(): void {
    this.barEl.querySelectorAll<HTMLButtonElement>('button[data-v]').forEach((b) => {
      b.classList.toggle('active', b.dataset.v === this.mode);
    });
    this.barEl.querySelectorAll<HTMLButtonElement>('button[data-scale]').forEach((b) => {
      b.classList.toggle('active', this.mode !== 'earth' && b.dataset.scale === this.scaleMode);
    });
    const orthoBtn = this.barEl.querySelector<HTMLButtonElement>('button[data-ortho]');
    if (orthoBtn) {
      orthoBtn.classList.toggle('active', this.useOrtho);
      orthoBtn.textContent = this.useOrtho ? 'Ortho' : 'Persp';
    }
    const traceBtn = this.barEl.querySelector<HTMLButtonElement>('button[data-trace]');
    if (traceBtn) {
      traceBtn.classList.toggle('active', this.traceVisible);
      traceBtn.textContent = this.traceVisible ? tr('Trace ON', 'Trace ON') : tr('Trace OFF', 'Trace OFF');
    }
    const hudBtn = this.barEl.querySelector<HTMLButtonElement>('button[data-hud]');
    if (hudBtn) {
      hudBtn.classList.toggle('active', this.hudVisible);
      hudBtn.textContent = this.hudVisible ? 'KPI ON' : 'KPI OFF';
    }
    const fsBtn = this.barEl.querySelector<HTMLButtonElement>('button[data-fs]');
    if (fsBtn) {
      const fs = this.isFullscreen();
      fsBtn.classList.toggle('active', fs);
      fsBtn.textContent = fs ? tr('✕ Quitter', '✕ Exit') : tr('⛶ Plein écran', '⛶ Fullscreen');
    }
    for (const obj of this.trajectoryObjects) {
      obj.visible = this.traceVisible;
    }
    this.earthView?.setTraceVisible(this.traceVisible);
    for (const el of this.hudElements) {
      el.style.visibility = this.hudVisible ? '' : 'hidden';
      el.style.opacity = this.hudVisible ? '' : '0';
      el.style.pointerEvents = this.hudVisible ? '' : 'none';
    }
    const tlLabel = this.quadEl.querySelector<HTMLButtonElement>('button.sv-qlabel.tl');
    const qSwapBtn = this.quadEl.querySelector<HTMLButtonElement>('button[data-qswap]');
    if (tlLabel) {
      tlLabel.textContent = this.quadEarthTL ? tr('🌍 TERRE · ORBITE', '🌍 EARTH · ORBIT') : tr('3D · LIBRE', '3D · FREE');
    }
    if (qSwapBtn) {
      qSwapBtn.textContent = this.quadEarthTL ? tr('⇄ 3D Libre', '⇄ Free 3D') : tr('⇄ 🌍 Terre', '⇄ 🌍 Earth');
    }
    this.quadEl.classList.toggle('active', this.mode === 'quad');
    this.controls.enabled = this.mode === '3d' || (this.mode === 'quad' && !this.quadEarthTL);
    if (this.earthControls) {
      this.earthControls.enabled = this.mode === 'earth' || (this.mode === 'quad' && this.quadEarthTL);
    }
    this.renderTriadSvg();
  }

  private renderTriadSvg(): void {
    if (this.mode === 'quad') {
      this.triadEl.style.display = 'none';
      return;
    }
    this.triadEl.style.display = 'flex';
    const labelMap: Record<Exclude<SimViewMode, 'quad'>, string> = {
      z: tr('VUE Z · PROFIL (X/Y)', 'Z VIEW · SIDE (X/Y)'),
      x: tr('VUE X · FACE (Z/Y)', 'X VIEW · FRONT (Z/Y)'),
      y: tr('VUE Y · DESSUS (X/Z)', 'Y VIEW · TOP (X/Z)'),
      '3d': tr('VUE 3D · LIBRE', '3D VIEW · FREE'),
      earth: tr('VUE TERRE · ORBITE', 'EARTH VIEW · ORBIT'),
    };
    let svgBody = '';
    if (this.mode === 'z') {
      svgBody = `
        <line x1="22" y1="34" x2="50" y2="34" stroke="#f87171" stroke-width="2" />
        <text x="53" y="37" fill="#f87171" font-size="9" font-weight="700">X</text>
        <line x1="22" y1="34" x2="22" y2="8" stroke="#34d399" stroke-width="2" />
        <text x="19" y="7" fill="#34d399" font-size="9" font-weight="700">Y</text>
        <circle cx="22" cy="34" r="3.2" fill="#38bdf8" />
        <text x="7" y="42" fill="#38bdf8" font-size="8" font-weight="700">Z</text>
      `;
    } else if (this.mode === 'x') {
      svgBody = `
        <line x1="34" y1="34" x2="8" y2="34" stroke="#38bdf8" stroke-width="2" />
        <text x="2" y="37" fill="#38bdf8" font-size="9" font-weight="700">Z</text>
        <line x1="34" y1="34" x2="34" y2="8" stroke="#34d399" stroke-width="2" />
        <text x="31" y="7" fill="#34d399" font-size="9" font-weight="700">Y</text>
        <circle cx="34" cy="34" r="3.2" fill="#f87171" />
        <text x="41" y="42" fill="#f87171" font-size="8" font-weight="700">X</text>
      `;
    } else if (this.mode === 'y') {
      svgBody = `
        <line x1="22" y1="32" x2="50" y2="32" stroke="#f87171" stroke-width="2" />
        <text x="53" y="35" fill="#f87171" font-size="9" font-weight="700">X</text>
        <line x1="22" y1="32" x2="22" y2="8" stroke="#38bdf8" stroke-width="2" />
        <text x="13" y="8" fill="#38bdf8" font-size="8.5" font-weight="700">-Z(N)</text>
        <circle cx="22" cy="32" r="3.2" fill="#34d399" />
        <text x="8" y="42" fill="#34d399" font-size="8" font-weight="700">Y</text>
      `;
    } else if (this.mode === 'earth') {
      svgBody = `
        <circle cx="32" cy="23" r="14" fill="rgba(14,165,233,0.18)" stroke="#38bdf8" stroke-width="1.5" />
        <ellipse cx="32" cy="23" rx="6" ry="14" fill="none" stroke="#38bdf8" stroke-opacity="0.5" stroke-width="1" />
        <line x1="18" y1="23" x2="46" y2="23" stroke="#38bdf8" stroke-opacity="0.5" stroke-width="1" />
        <circle cx="37" cy="17" r="2.2" fill="#34d399" />
      `;
    } else {
      svgBody = `
        <line x1="26" y1="32" x2="50" y2="38" stroke="#f87171" stroke-width="2" />
        <text x="52" y="42" fill="#f87171" font-size="9" font-weight="700">X</text>
        <line x1="26" y1="32" x2="26" y2="7" stroke="#34d399" stroke-width="2" />
        <text x="23" y="7" fill="#34d399" font-size="9" font-weight="700">Y</text>
        <line x1="26" y1="32" x2="9" y2="41" stroke="#38bdf8" stroke-width="2" />
        <text x="2" y="44" fill="#38bdf8" font-size="9" font-weight="700">Z</text>
      `;
    }
    this.triadEl.innerHTML = `
      <svg width="64" height="46" viewBox="0 0 64 46" aria-hidden="true">${svgBody}</svg>
      <span class="sv-triad-lbl">${labelMap[this.mode]}</span>
    `;
  }

  private updateScaleBar(metersPerPixel: number, currentAltM: number): void {
    const altStr =
      currentAltM >= 1000 ? `${(currentAltM / 1000).toFixed(1)} km` : `${Math.round(Math.max(0, currentAltM))} m`;
    let reached = tr('Pas de tir (0 m)', 'Launch pad (0 m)');
    let nextLabel = ALTITUDE_MILESTONES[0]?.label ?? '';
    for (const ms of ALTITUDE_MILESTONES) {
      if (currentAltM >= ms.altM) {
        reached = ms.label;
      } else {
        nextLabel = ms.label;
        break;
      }
    }
    if (currentAltM >= (ALTITUDE_MILESTONES[ALTITUDE_MILESTONES.length - 1]?.altM ?? 100_000)) {
      nextLabel = tr('Espace extra-atmosphérique', 'Outer space');
    }

    let html: string;
    if (this.mode === 'earth') {
      const camKm = Math.round(this.getEarthCameraDistance() * 10);
      html = `
        <div class="sv-sb-col">
          <div class="sv-sb-top"><span>${tr('TERRE R = 6 371 km', 'EARTH R = 6,371 km')}</span><span class="sv-sb-badge">${tr('ORBITE', 'ORBIT')}</span></div>
          <div style="font-size:0.57rem;color:#94a3b8;">${tr(`Caméra ~${camKm.toLocaleString('fr-FR')} km · Limbe Kármán 100 km`, `Camera ~${camKm.toLocaleString('en-US')} km · Kármán limb 100 km`)}</div>
        </div>
        <div class="sv-sb-ms">
          <div>${tr('ALT', 'ALT')} <b>${altStr}</b> · ${reached}</div>
          <div class="sv-ms-next">↑ ${nextLabel}</div>
        </div>
      `;
    } else {
      const bar = computeNiceScaleBar(metersPerPixel, 96);
      const badge = this.scaleMode === 'trajectory' ? 'TRAJ' : '1:1';
      const approx = this.mode === '3d' || !this.useOrtho ? '~' : '';
      html = `
        <div class="sv-sb-col">
          <div class="sv-sb-top"><span>${approx}${bar.label}</span><span class="sv-sb-badge">${badge}</span></div>
          <div class="sv-sb-bar" style="width:${Math.round(bar.widthPx)}px"></div>
        </div>
        <div class="sv-sb-ms">
          <div>${tr('ALT', 'ALT')} <b>${altStr}</b> · ${reached}</div>
          <div class="sv-ms-next">↑ ${nextLabel}</div>
        </div>
      `;
    }
    if (html !== this.lastScaleText) {
      this.lastScaleText = html;
      this.scaleBarEl.innerHTML = html;
    }
  }

  private configureAxisCamera(
    axis: 'z' | 'x' | 'y',
    target: THREE.Vector3,
    baseDist: number,
    aspect: number,
  ): THREE.Camera {
    const dist = Math.max(20, baseDist * this.zoomScale);
    const cam: THREE.Camera = this.useOrtho ? this.camOrthoAxis : this.camPerspAxis;

    if (axis === 'z') {
      cam.up.set(0, 1, 0);
      cam.position.set(target.x, target.y, target.z + dist);
    } else if (axis === 'x') {
      cam.up.set(0, 1, 0);
      cam.position.set(target.x + dist, target.y, target.z);
    } else {
      // Vue de dessus (+Y vers -Y), Nord (-Z) en haut de l'écran, Est (+X) à droite
      cam.up.set(0, 0, -1);
      cam.position.set(target.x, target.y + dist, target.z);
    }
    cam.lookAt(target);

    if (this.useOrtho) {
      const halfH = dist * 0.42;
      const halfW = halfH * aspect;
      this.camOrthoAxis.left = -halfW;
      this.camOrthoAxis.right = halfW;
      this.camOrthoAxis.top = halfH;
      this.camOrthoAxis.bottom = -halfH;
      this.camOrthoAxis.updateProjectionMatrix();
    } else {
      this.camPerspAxis.aspect = aspect;
      this.camPerspAxis.updateProjectionMatrix();
    }
    return cam;
  }

  private renderViewport(
    cam: THREE.Camera,
    x: number,
    y: number,
    w: number,
    h: number,
    scissor: boolean,
  ): void {
    this.renderer.setViewport(x, y, w, h);
    this.renderer.setScissorTest(scissor);
    if (scissor) {
      this.renderer.setScissor(x, y, w, h);
    }
    if (this.hasBgLayer && cam === this.camOrthoAxis) {
      // Passe 1 : ciel / horizon / limbe / étoiles en perspective alignée sur l'axe ortho (préserve le dégradé)
      this.camBgPersp.aspect = w / Math.max(h, 1);
      this.camBgPersp.position.copy(cam.position);
      this.camBgPersp.quaternion.copy(cam.quaternion);
      this.camBgPersp.updateProjectionMatrix();
      this.renderer.autoClear = false;
      this.renderer.clear(true, true, true);
      this.onBeforeCameraRender?.(this.camBgPersp);
      this.renderer.render(this.scene, this.camBgPersp);
      // Passe 2 : géométrie 3D en orthographique vrai par-dessus le ciel
      this.renderer.clearDepth();
      this.renderer.render(this.scene, cam);
      this.renderer.autoClear = true;
      return;
    }
    this.onBeforeCameraRender?.(cam);
    this.renderer.render(this.scene, cam);
  }

  private renderEarthViewport(x: number, y: number, w: number, h: number, scissor: boolean): void {
    if (!this.earthView || !this.camEarth || !this.earthControls) return;
    if (!this.earthTargetInitialized) {
      this.lastEarthTarget.copy(this.earthView.target);
      this.camEarth.position.copy(this.earthView.target).add(this.earthView.getInitialCameraOffset());
      this.earthControls.target.copy(this.earthView.target);
      this.earthTargetInitialized = true;
    } else {
      const dx = this.earthView.target.x - this.lastEarthTarget.x;
      const dy = this.earthView.target.y - this.lastEarthTarget.y;
      const dz = this.earthView.target.z - this.lastEarthTarget.z;
      this.camEarth.position.x += dx;
      this.camEarth.position.y += dy;
      this.camEarth.position.z += dz;
      this.earthControls.target.copy(this.earthView.target);
      this.lastEarthTarget.copy(this.earthView.target);
    }
    this.earthControls.update();
    this.camEarth.aspect = w / Math.max(h, 1);
    this.camEarth.updateProjectionMatrix();

    this.renderer.setViewport(x, y, w, h);
    this.renderer.setScissorTest(scissor);
    if (scissor) {
      this.renderer.setScissor(x, y, w, h);
    }
    this.renderer.render(this.earthView.scene, this.camEarth);
  }

  /**
   * Effectue le rendu de la scène dans le mode actif (mono-vue, QUAD 2×2 ou Terre 3D),
   * centré sur `target` avec une distance de cadrage de référence `baseDist`.
   */
  render(target: THREE.Vector3, baseDist: number, currentAltM = 0): void {
    const w = Math.max(this.container.clientWidth, 1);
    const h = Math.max(this.container.clientHeight, 1);

    if (this.mode === 'earth' && this.earthView) {
      this.renderEarthViewport(0, 0, w, h, false);
      this.updateScaleBar(1000, currentAltM);
      return;
    }

    // Maintient le suivi fluide de la caméra 3D OrbitControls sur la cible mobile
    if (!this.targetInitialized) {
      this.lastTarget.copy(target);
      this.cam3d.position.copy(target).add(this.orbitOffset);
      this.controls.target.copy(target);
      this.targetInitialized = true;
    } else {
      const dx = target.x - this.lastTarget.x;
      const dy = target.y - this.lastTarget.y;
      const dz = target.z - this.lastTarget.z;
      this.cam3d.position.x += dx;
      this.cam3d.position.y += dy;
      this.cam3d.position.z += dz;
      this.controls.target.copy(target);
      this.lastTarget.copy(target);
    }

    if (this.pendingOrbitReset) {
      this.pendingOrbitReset = false;
      this.resetOrbitForDistance(baseDist);
    } else if (this.scaleMode === 'trajectory') {
      // En mode Traj, accompagne automatiquement l'éloignement de la fusée en 3D Libre
      const curOff = this.cam3d.position.clone().sub(target);
      const curDist = curOff.length();
      const desiredDist = Math.max(200, baseDist * 1.15);
      if (curDist > 1e-3 && Math.abs(curDist - desiredDist) / desiredDist > 0.25) {
        curOff.setLength(curDist + (desiredDist - curDist) * 0.12);
        this.cam3d.position.copy(target).add(curOff);
      }
    }

    if (this.mode === '3d' || (this.mode === 'quad' && !this.quadEarthTL)) {
      this.controls.update();
    }

    if (this.mode === '3d') {
      this.cam3d.aspect = w / h;
      this.cam3d.updateProjectionMatrix();
      this.renderViewport(this.cam3d, 0, 0, w, h, false);
      const d3d = Math.max(10, this.cam3d.position.distanceTo(target));
      const mpp = (2 * d3d * Math.tan((this.cam3d.fov * Math.PI) / 360)) / Math.max(h, 1);
      this.updateScaleBar(mpp, currentAltM);
      return;
    }

    if (this.mode === 'z' || this.mode === 'x' || this.mode === 'y') {
      const cam = this.configureAxisCamera(this.mode, target, baseDist, w / h);
      this.renderViewport(cam, 0, 0, w, h, false);
      const dist = Math.max(20, baseDist * this.zoomScale);
      const mpp = this.useOrtho
        ? (2 * dist * 0.42) / Math.max(h, 1)
        : (2 * dist * Math.tan((this.camPerspAxis.fov * Math.PI) / 360)) / Math.max(h, 1);
      this.updateScaleBar(mpp, currentAltM);
      return;
    }

    // Mode QUAD 2×2 : TL = 3D (ou Terre), TR = Z (Profil), BL = X (Face), BR = Y (Dessus)
    const hw = Math.floor(w / 2);
    const hh = Math.floor(h / 2);
    const rw = w - hw;
    const th = h - hh;
    const aspTL = hw / Math.max(th, 1);
    const aspTR = rw / Math.max(th, 1);
    const aspBL = hw / Math.max(hh, 1);
    const aspBR = rw / Math.max(hh, 1);

    // Three.js viewport origin = bas-gauche !
    if (this.quadEarthTL && this.earthView) {
      this.renderEarthViewport(0, hh, hw, th, true);
    } else {
      this.cam3d.aspect = aspTL;
      this.cam3d.updateProjectionMatrix();
      this.renderViewport(this.cam3d, 0, hh, hw, th, true);
    }

    const camZ = this.configureAxisCamera('z', target, baseDist * 1.15, aspTR);
    this.renderViewport(camZ, hw, hh, rw, th, true);

    const camX = this.configureAxisCamera('x', target, baseDist * 1.15, aspBL);
    this.renderViewport(camX, 0, 0, hw, hh, true);

    const camY = this.configureAxisCamera('y', target, baseDist * 1.25, aspBR);
    this.renderViewport(camY, hw, 0, rw, hh, true);

    this.renderer.setScissorTest(false);
    const qDist = Math.max(20, baseDist * 1.15 * this.zoomScale);
    const qMpp = this.useOrtho
      ? (2 * qDist * 0.42) / Math.max(th, 1)
      : (2 * qDist * Math.tan((this.camPerspAxis.fov * Math.PI) / 360)) / Math.max(th, 1);
    this.updateScaleBar(qMpp, currentAltM);
  }

  resize(): void {
    const w = Math.max(this.container.clientWidth, 1);
    const h = Math.max(this.container.clientHeight, 1);
    this.renderer.setSize(w, h, false);
    this.cam3d.aspect = w / h;
    this.cam3d.updateProjectionMatrix();
    if (this.camEarth) {
      this.camEarth.aspect = w / h;
      this.camEarth.updateProjectionMatrix();
    }
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    document.removeEventListener('fullscreenchange', this.onFsChange);
    this.resizeObserver?.disconnect();
    this.fsTarget.classList.remove('sv-fs-fallback');
    this.renderer.domElement.removeEventListener('wheel', this.onWheel);
    this.controls.dispose();
    this.earthControls?.dispose();
    this.earthView?.dispose();
    this.barEl.remove();
    this.quadEl.remove();
    this.scaleBarEl.remove();
    this.triadEl.remove();
  }
}
