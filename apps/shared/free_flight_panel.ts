import { tr } from '@projetfusee/specs';
import type {
  ActuatorAllocationTelemetry,
  ActuatorGroupState,
  PilotFlightMode,
  PilotStickInput,
} from '@projetfusee/gnc';

export interface FreeFlightPanelOptions {
  readonly container: HTMLElement;
  readonly isMultiEngine: boolean;
  readonly supportsGridFins: boolean;
  readonly initialMode?: PilotFlightMode;
  readonly onModeChange: (mode: PilotFlightMode) => void;
  readonly onStickChange: (stick: Partial<PilotStickInput>) => void;
  readonly onGroupsChange: (groups: Partial<ActuatorGroupState>) => void;
  readonly onLaunchFreeStart?: (kind: 'free_pad' | 'free_approach') => void;
}

const FF_CSS_ID = 'free-flight-panel-css';

function ensureStyles(): void {
  if (document.getElementById(FF_CSS_ID)) return;
  const st = document.createElement('style');
  st.id = FF_CSS_ID;
  st.textContent = `
    .ff-seg {
      display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px;
      background: rgba(7, 13, 25, 0.7); border: 1px solid rgba(56, 189, 248, 0.28);
      border-radius: 7px; padding: 3px; margin-bottom: 0.6rem;
    }
    .ff-seg button {
      background: transparent; border: 1px solid transparent; color: #94a3b8;
      border-radius: 5px; padding: 5px 4px; font-size: 0.67rem; font-weight: 700;
      cursor: pointer; letter-spacing: 0.03em; font-family: ui-monospace, 'SFMono-Regular', Menlo, monospace;
    }
    .ff-seg button:hover { color: #e2e8f0; }
    .ff-seg button.active {
      background: rgba(56, 189, 248, 0.22); color: #e0f2fe; border-color: rgba(56, 189, 248, 0.7);
    }
    .ff-seg button.active.warn {
      background: rgba(251, 191, 36, 0.2); color: #fef08a; border-color: rgba(251, 191, 36, 0.7);
    }
    .ff-stick-row {
      display: grid; grid-template-columns: 1fr 78px; gap: 0.6rem; align-items: center;
      margin-bottom: 0.55rem;
    }
    .ff-pad-wrap { display: flex; flex-direction: column; align-items: center; gap: 0.35rem; }
    .ff-pad {
      position: relative; width: 112px; height: 112px; border-radius: 50%;
      background: radial-gradient(circle at center, rgba(56, 189, 248, 0.14), rgba(8, 15, 30, 0.95));
      border: 1px solid rgba(56, 189, 248, 0.45); touch-action: none; cursor: crosshair; user-select: none;
    }
    .ff-pad::before, .ff-pad::after {
      content: ''; position: absolute; background: rgba(148, 163, 184, 0.25); pointer-events: none;
    }
    .ff-pad::before { left: 50%; top: 8px; bottom: 8px; width: 1px; }
    .ff-pad::after { top: 50%; left: 8px; right: 8px; height: 1px; }
    .ff-pad-ring {
      position: absolute; inset: 22px; border-radius: 50%;
      border: 1px dashed rgba(148, 163, 184, 0.25); pointer-events: none;
    }
    .ff-pad-lbl {
      position: absolute; font-size: 0.6rem; color: #94a3b8; font-weight: 700;
      font-family: ui-monospace, 'SFMono-Regular', Menlo, monospace; pointer-events: none;
    }
    .ff-pad-lbl.n { top: 4px; left: 50%; transform: translateX(-50%); }
    .ff-pad-lbl.s { bottom: 4px; left: 50%; transform: translateX(-50%); }
    .ff-pad-lbl.w { left: 6px; top: 50%; transform: translateY(-50%); }
    .ff-pad-lbl.e { right: 6px; top: 50%; transform: translateY(-50%); }
    .ff-knob {
      position: absolute; left: 50%; top: 50%; width: 22px; height: 22px; border-radius: 50%;
      transform: translate(-50%, -50%); pointer-events: none;
      background: radial-gradient(circle at 35% 35%, #7dd3fc, #0284c7);
      border: 2px solid #e0f2fe; box-shadow: 0 0 12px rgba(56, 189, 248, 0.75);
    }
    .ff-thr-col { display: flex; flex-direction: column; align-items: center; gap: 0.28rem; }
    .ff-thr-val {
      font-family: ui-monospace, 'SFMono-Regular', Menlo, monospace; font-size: 0.72rem;
      font-weight: 700; color: #fbbf24;
    }
    .ff-thr-range {
      writing-mode: vertical-lr; direction: rtl; width: 20px; height: 78px; cursor: pointer;
    }
    .ff-clusters { display: grid; grid-template-columns: repeat(2, 1fr); gap: 3px; width: 100%; }
    .ff-clusters button {
      padding: 2px 3px; font-size: 0.6rem; font-family: ui-monospace, 'SFMono-Regular', Menlo, monospace;
      border-radius: 4px; border: 1px solid rgba(148, 163, 184, 0.3);
      background: rgba(15, 23, 42, 0.8); color: #94a3b8; cursor: pointer;
    }
    .ff-clusters button.active {
      background: rgba(56, 189, 248, 0.26); border-color: #38bdf8; color: #ffffff; font-weight: 700;
    }
    .ff-clusters button.stop.active {
      background: rgba(248, 113, 113, 0.22); border-color: #f87171; color: #fecaca;
    }
    .ff-card {
      background: rgba(9, 16, 31, 0.85); border: 1px solid rgba(56, 189, 248, 0.22);
      border-radius: 7px; padding: 0.34rem 0.5rem; margin-bottom: 0.32rem;
    }
    .ff-card-head {
      display: flex; justify-content: space-between; align-items: center; gap: 0.4rem;
      margin-bottom: 0.28rem; font-size: 0.7rem; font-weight: 700;
    }
    .ff-switch {
      display: inline-flex; align-items: center; gap: 4px; cursor: pointer; font-size: 0.64rem;
      font-family: ui-monospace, 'SFMono-Regular', Menlo, monospace;
    }
    .ff-meter {
      display: grid; grid-template-columns: 58px 1fr 44px; gap: 6px; align-items: center;
      font-size: 0.64rem; color: #94a3b8; margin-top: 2px;
      font-family: ui-monospace, 'SFMono-Regular', Menlo, monospace;
    }
    .ff-mbar { height: 5px; background: rgba(148, 163, 184, 0.18); border-radius: 3px; position: relative; overflow: hidden; }
    .ff-mfill { position: absolute; top: 0; bottom: 0; border-radius: 3px; transition: width 40ms linear, left 40ms linear; }
    .ff-schem {
      display: flex; align-items: center; justify-content: space-between; gap: 0.5rem;
      background: rgba(7, 13, 25, 0.78); border: 1px solid rgba(56, 189, 248, 0.22);
      border-radius: 7px; padding: 0.35rem 0.55rem; margin-top: 0.35rem;
    }
    .ff-schem-tags {
      display: flex; flex-direction: column; gap: 2px; font-size: 0.62rem;
      font-family: ui-monospace, 'SFMono-Regular', Menlo, monospace;
    }
    .ff-kbd { font-size: 0.62rem; color: #94a3b8; line-height: 1.35; margin-top: 0.35rem; }
    .ff-kbd code {
      background: rgba(56, 189, 248, 0.14); color: #bae6fd; padding: 1px 4px; border-radius: 3px;
    }
  `;
  document.head.appendChild(st);
}

/**
 * Panneau UI mince « VOL LIBRE · PILOTAGE ACTIONNEURS » (zéro physique locale).
 * Pilote `ManualActuatorController` via callbacks (souris, tactile, clavier Z/S/Q/D/A/E/Shift/Ctrl/Espace/L)
 * et affiche en direct la répartition par groupes d'actionneurs (`TVC`, `RCS N₂`, `Grid Fins`).
 */
export class FreeFlightPanel {
  private readonly opts: FreeFlightPanelOptions;
  private mode: PilotFlightMode;
  private stick: PilotStickInput = { pitch: 0, yaw: 0, roll: 0, throttle: 1 };
  private groups: ActuatorGroupState;
  private keys = new Set<string>();
  private keyPollTimer = 0;

  private readonly modeBarEl: HTMLDivElement;
  private readonly bodyEl: HTMLDivElement;

  private readonly onKeyDown: (ev: KeyboardEvent) => void;
  private readonly onKeyUp: (ev: KeyboardEvent) => void;
  private readonly onBlur: () => void;

  constructor(opts: FreeFlightPanelOptions) {
    ensureStyles();
    this.opts = opts;
    this.mode = opts.initialMode ?? 'auto';
    this.groups = {
      tvc: true,
      rcs: true,
      gridFins: opts.supportsGridFins,
      legsDeployed: false,
      engineCluster: opts.isMultiEngine ? 9 : 1,
    };

    opts.container.innerHTML = '';

    // 1. Sélecteur de mode toujours visible (AUTO GNC | SAS AMORTI | MANUEL PUR)
    this.modeBarEl = document.createElement('div');
    this.modeBarEl.className = 'ff-seg';
    this.modeBarEl.innerHTML = `
      <button data-mode="auto">AUTO GNC</button>
      <button data-mode="sas">${tr('SAS AMORTI', 'SAS DAMPED')}</button>
      <button data-mode="manual" class="warn">${tr('MANUEL PUR', 'PURE MANUAL')}</button>
    `;
    opts.container.appendChild(this.modeBarEl);

    // 2. Corps du panneau Vol Libre (masqué en mode AUTO GNC pour garder l'écran aéré)
    this.bodyEl = document.createElement('div');
    this.bodyEl.innerHTML = `
      <div style="display:flex; gap:0.35rem; margin-bottom:0.5rem;">
        <button id="ff-start-pad" style="flex:1; font-size:0.68rem; padding:0.32rem 0.45rem;">${tr('Départ Pas de tir', 'Start from pad')}</button>
        <button id="ff-start-app" style="flex:1; font-size:0.68rem; padding:0.32rem 0.45rem;">${tr('Approche Barge 2,5 km', 'Barge approach 2.5 km')}</button>
      </div>

      <div class="ff-stick-row">
        <div class="ff-pad-wrap">
          <div style="font-size:0.64rem; color:#94a3b8; font-weight:700; letter-spacing:0.04em;">${tr('TANGAGE ↑↓ / LACET ←→', 'PITCH ↑↓ / YAW ←→')}</div>
          <div class="ff-pad" id="ff-pad" role="application" aria-label="${tr('Manche de tangage et de lacet : faire glisser, ou touches Z/S et Q/D', 'Pitch and yaw stick: drag, or keys Z/S and Q/D')}">
            <div class="ff-pad-ring"></div>
            <span class="ff-pad-lbl n">Z</span>
            <span class="ff-pad-lbl s">S</span>
            <span class="ff-pad-lbl w">Q</span>
            <span class="ff-pad-lbl e">D</span>
            <div class="ff-knob" id="ff-knob"></div>
          </div>
          <div style="width:100%; display:flex; align-items:center; gap:6px; font-size:0.64rem; color:#94a3b8;">
            <span style="min-width:52px;">${tr('ROULIS A/E', 'ROLL A/E')}</span>
            <input id="ff-roll" type="range" min="-1" max="1" step="0.05" value="0" style="flex:1;" />
          </div>
        </div>

        <div class="ff-thr-col">
          <div style="font-size:0.62rem; color:#94a3b8; font-weight:700;">${tr('POUSSÉE', 'THRUST')}</div>
          <input id="ff-thr" class="ff-thr-range" type="range" min="0" max="100" step="1" value="100" />
          <div class="ff-thr-val" id="ff-thr-val">100%</div>
          <div class="ff-clusters" id="ff-clusters">
            ${
              opts.isMultiEngine
                ? '<button data-c="1">1×</button><button data-c="3">3×</button><button data-c="9" class="active">9×</button><button data-c="0" class="stop">STOP</button>'
                : '<button data-c="1" class="active">1×</button><button data-c="0" class="stop">STOP</button>'
            }
          </div>
        </div>
      </div>

      <div style="font-size:0.64rem; color:#94a3b8; font-weight:700; letter-spacing:0.05em; margin-bottom:0.3rem;">${tr("GROUPES D'ACTIONNEURS (MIXEUR COORDONNÉ)", 'ACTUATOR GROUPS (COORDINATED MIXER)')}</div>

      <div class="ff-card">
        <div class="ff-card-head">
          <span style="color:#38bdf8;">${tr('TVC · CARDAN MOTEURS', 'TVC · ENGINE GIMBAL')}</span>
          <label class="ff-switch"><input id="ff-g-tvc" type="checkbox" checked /> ON</label>
        </div>
        <div class="ff-meter"><span>${tr('Tangage', 'Pitch')}</span><div class="ff-mbar"><div id="ff-b-tvcp" class="ff-mfill" style="background:#38bdf8; left:50%; width:0%;"></div></div><span id="ff-v-tvcp">0.0°</span></div>
        <div class="ff-meter"><span>${tr('Lacet', 'Yaw')}</span><div class="ff-mbar"><div id="ff-b-tvcy" class="ff-mfill" style="background:#38bdf8; left:50%; width:0%;"></div></div><span id="ff-v-tvcy">0.0°</span></div>
        <div class="ff-meter"><span>${tr('Roulis diff', 'Diff. roll')}</span><div class="ff-mbar"><div id="ff-b-tvcr" class="ff-mfill" style="background:#7dd3fc; left:50%; width:0%;"></div></div><span id="ff-v-tvcr">0 kNm</span></div>
      </div>

      <div class="ff-card">
        <div class="ff-card-head">
          <span style="color:#34d399;">${tr('RCS · GAZ FROIDS N₂', 'RCS · N₂ COLD GAS')}</span>
          <label class="ff-switch"><input id="ff-g-rcs" type="checkbox" checked /> ON</label>
        </div>
        <div class="ff-meter"><span>${tr('Autorité', 'Authority')}</span><div class="ff-mbar"><div id="ff-b-rcs" class="ff-mfill" style="background:#34d399; left:0; width:100%;"></div></div><span id="ff-v-rcs">100%</span></div>
      </div>

      <div class="ff-card" style="${opts.supportsGridFins ? '' : 'opacity:0.45;'}">
        <div class="ff-card-head">
          <span style="color:#fbbf24;">${tr('GRID FINS · 4 AILERONS', 'GRID FINS · 4 FINS')}</span>
          <div style="display:flex; align-items:center; gap:6px;">
            ${opts.supportsGridFins ? `<button id="ff-legs" style="font-size:0.6rem; padding:2px 6px;">${tr('JAMBES (L)', 'LEGS (L)')}</button>` : ''}
            <label class="ff-switch"><input id="ff-g-gf" type="checkbox" ${opts.supportsGridFins ? 'checked' : 'disabled'} /> ${opts.supportsGridFins ? 'ON' : 'N/A'}</label>
          </div>
        </div>
        <div class="ff-meter"><span>q·η(M)</span><div class="ff-mbar"><div id="ff-b-gf" class="ff-mfill" style="background:#fbbf24; left:0; width:0%;"></div></div><span id="ff-v-gf">0%</span></div>
      </div>

      <div class="ff-schem">
        <svg width="160" height="34" viewBox="0 0 160 34" aria-label="${tr('Synoptique groupes actionneurs', 'Actuator groups schematic')}">
          <rect x="26" y="13" width="96" height="8" rx="3" fill="#e2e8f0" />
          <polygon points="122,13 136,17 122,21" fill="#cbd5e1" />
          <rect x="16" y="14" width="10" height="6" rx="1" fill="#334155" />
          <circle id="ff-s-rcs" cx="106" cy="17" r="4.5" fill="#34d399" opacity="0.25" />
          <rect id="ff-s-gf1" x="92" y="6" width="8" height="5" rx="1" fill="#fbbf24" opacity="0.25" />
          <rect id="ff-s-gf2" x="92" y="23" width="8" height="5" rx="1" fill="#fbbf24" opacity="0.25" />
          <polygon id="ff-s-tvc" points="16,13 4,17 16,21" fill="#38bdf8" opacity="0.3" />
        </svg>
        <div class="ff-schem-tags">
          <span id="ff-t-rcs" style="color:#34d399;">${tr('RCS N₂ : prêt', 'RCS N₂: ready')}</span>
          <span id="ff-t-gf" style="color:#fbbf24;">${tr('Grid Fins : 0%', 'Grid Fins: 0%')}</span>
          <span id="ff-t-tvc" style="color:#38bdf8;">${tr('TVC : prêt', 'TVC: ready')}</span>
        </div>
      </div>

      <div class="ff-kbd">
        ${tr('Clavier : <code>Z/S</code> ou <code>↑/↓</code> Tangage · <code>Q/D</code> ou <code>←/→</code> Lacet · <code>A/E</code> Roulis · <code>Shift/Ctrl</code> Gaz · <code>Espace</code> Coupure', 'Keyboard: <code>Z/S</code> or <code>↑/↓</code> Pitch · <code>Q/D</code> or <code>←/→</code> Yaw · <code>A/E</code> Roll · <code>Shift/Ctrl</code> Throttle · <code>Space</code> Cut-off')}${opts.supportsGridFins ? tr(' · <code>L</code> Jambes', ' · <code>L</code> Legs') : ''}${tr(' · <code>1-6</code> Vues', ' · <code>1-6</code> Views')}
      </div>
    `;
    opts.container.appendChild(this.bodyEl);

    const q = <T extends HTMLElement>(id: string) => this.bodyEl.querySelector<T>(`#${id}`)!;

    // Mode switch
    this.modeBarEl.querySelectorAll<HTMLButtonElement>('button[data-mode]').forEach((b) => {
      b.addEventListener('click', () => {
        this.setMode(b.dataset.mode as PilotFlightMode, true);
      });
    });

    q('ff-start-pad').addEventListener('click', () => {
      if (this.mode === 'auto') this.setMode('sas', true);
      this.opts.onLaunchFreeStart?.('free_pad');
    });
    q('ff-start-app').addEventListener('click', () => {
      if (this.mode === 'auto') this.setMode('sas', true);
      this.opts.onLaunchFreeStart?.('free_approach');
    });

    // Joystick circulaire interactif (souris + tactile)
    const pad = q<HTMLDivElement>('ff-pad');
    let dragging = false;
    const updatePadFromPointer = (clientX: number, clientY: number) => {
      const r = pad.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const maxR = r.width / 2 - 12;
      let dx = (clientX - cx) / maxR;
      let dy = (cy - clientY) / maxR; // haut = +1 tangage
      const mag = Math.hypot(dx, dy);
      if (mag > 1) {
        dx /= mag;
        dy /= mag;
      }
      this.stick.yaw = dx;
      this.stick.pitch = dy;
      this.syncStickVisual();
      this.opts.onStickChange({ pitch: this.stick.pitch, yaw: this.stick.yaw });
    };
    pad.addEventListener('pointerdown', (ev) => {
      dragging = true;
      pad.setPointerCapture(ev.pointerId);
      updatePadFromPointer(ev.clientX, ev.clientY);
    });
    pad.addEventListener('pointermove', (ev) => {
      if (!dragging) return;
      updatePadFromPointer(ev.clientX, ev.clientY);
    });
    const releasePad = () => {
      if (!dragging) return;
      dragging = false;
      this.stick.pitch = 0;
      this.stick.yaw = 0;
      this.syncStickVisual();
      this.opts.onStickChange({ pitch: 0, yaw: 0 });
    };
    pad.addEventListener('pointerup', releasePad);
    pad.addEventListener('pointercancel', releasePad);

    // Roll slider (retourne au neutre sur relâchement)
    const rollEl = q<HTMLInputElement>('ff-roll');
    rollEl.addEventListener('input', () => {
      this.stick.roll = Number(rollEl.value);
      this.opts.onStickChange({ roll: this.stick.roll });
    });
    rollEl.addEventListener('change', () => {
      this.stick.roll = 0;
      rollEl.value = '0';
      this.opts.onStickChange({ roll: 0 });
    });

    // Throttle slider
    const thrEl = q<HTMLInputElement>('ff-thr');
    thrEl.addEventListener('input', () => {
      this.stick.throttle = Number(thrEl.value) / 100;
      q('ff-thr-val').textContent = `${Math.round(this.stick.throttle * 100)}%`;
      this.opts.onStickChange({ throttle: this.stick.throttle });
    });

    // Grappe moteur
    this.bodyEl.querySelectorAll<HTMLButtonElement>('#ff-clusters button').forEach((b) => {
      b.addEventListener('click', () => {
        const c = Number(b.dataset.c) as 0 | 1 | 3 | 9;
        this.groups.engineCluster = c;
        if (c > 0 && this.stick.throttle < 0.05) {
          this.stick.throttle = 0.75;
          thrEl.value = '75';
          q('ff-thr-val').textContent = '75%';
          this.opts.onStickChange({ throttle: 0.75 });
        }
        this.syncGroupButtons();
        this.opts.onGroupsChange({ engineCluster: c });
      });
    });

    // Toggles des 3 groupes d'actionneurs
    q<HTMLInputElement>('ff-g-tvc').addEventListener('change', (e) => {
      this.groups.tvc = (e.target as HTMLInputElement).checked;
      this.opts.onGroupsChange({ tvc: this.groups.tvc });
    });
    q<HTMLInputElement>('ff-g-rcs').addEventListener('change', (e) => {
      this.groups.rcs = (e.target as HTMLInputElement).checked;
      this.opts.onGroupsChange({ rcs: this.groups.rcs });
    });
    const gfChk = q<HTMLInputElement>('ff-g-gf');
    gfChk.addEventListener('change', () => {
      this.groups.gridFins = gfChk.checked;
      this.opts.onGroupsChange({ gridFins: this.groups.gridFins });
    });
    const legsBtn = this.bodyEl.querySelector<HTMLButtonElement>('#ff-legs');
    legsBtn?.addEventListener('click', () => {
      this.groups.legsDeployed = !this.groups.legsDeployed;
      legsBtn.style.borderColor = this.groups.legsDeployed ? '#34d399' : '';
      legsBtn.style.color = this.groups.legsDeployed ? '#34d399' : '';
      this.opts.onGroupsChange({ legsDeployed: this.groups.legsDeployed });
    });

    // Clavier AZERTY/QWERTY + flèches pour Vol Libre
    this.onKeyDown = (ev: KeyboardEvent) => {
      if (this.mode === 'auto') return;
      const target = ev.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
      // Cmd/Alt+touche = raccourci du navigateur ; sous macOS la touche relâchée n'émet alors pas de keyup
      // et resterait « enfoncée » dans la commande (Ctrl reste autorisé : c'est la commande « moins de gaz »).
      if (ev.metaKey || ev.altKey) return;
      const k = ev.key.toLowerCase();
      if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) {
        ev.preventDefault();
      }
      if (k === ' ') {
        this.stick.throttle = this.stick.throttle > 0.05 ? 0 : 0.85;
        thrEl.value = String(Math.round(this.stick.throttle * 100));
        q('ff-thr-val').textContent = `${Math.round(this.stick.throttle * 100)}%`;
        this.opts.onStickChange({ throttle: this.stick.throttle });
        return;
      }
      if (k === 'l' && legsBtn) {
        legsBtn.click();
        return;
      }
      this.keys.add(k);
    };
    this.onKeyUp = (ev: KeyboardEvent) => {
      this.keys.delete(ev.key.toLowerCase());
    };
    // Fenêtre quittée (Cmd+Tab, clic ailleurs) : aucune keyup ne viendra, on relâche toutes les touches.
    this.onBlur = () => {
      this.keys.clear();
    };
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);

    // Boucle 30 Hz pour traduire les touches enfoncées en commandes douces
    this.keyPollTimer = window.setInterval(() => {
      if (this.mode === 'auto' || dragging) return;
      const pKey =
        (this.keys.has('z') || this.keys.has('w') || this.keys.has('arrowup') ? 1 : 0) -
        (this.keys.has('s') || this.keys.has('arrowdown') ? 1 : 0);
      const yKey =
        (this.keys.has('d') || this.keys.has('arrowright') ? 1 : 0) -
        (this.keys.has('q') || this.keys.has('arrowleft') ? 1 : 0);
      const rKey = (this.keys.has('e') ? 1 : 0) - (this.keys.has('a') ? 1 : 0);
      const tDelta = (this.keys.has('shift') ? 0.03 : 0) - (this.keys.has('control') ? 0.03 : 0);

      let changed = false;
      if (pKey !== this.stick.pitch || yKey !== this.stick.yaw || rKey !== this.stick.roll) {
        this.stick.pitch = pKey;
        this.stick.yaw = yKey;
        this.stick.roll = rKey;
        rollEl.value = String(rKey);
        this.syncStickVisual();
        changed = true;
      }
      if (tDelta !== 0) {
        this.stick.throttle = Math.max(0, Math.min(1, this.stick.throttle + tDelta));
        thrEl.value = String(Math.round(this.stick.throttle * 100));
        q('ff-thr-val').textContent = `${Math.round(this.stick.throttle * 100)}%`;
        changed = true;
      }
      if (changed) {
        this.opts.onStickChange({ ...this.stick });
      }
    }, 33);

    this.setMode(this.mode, false);
  }

  setMode(mode: PilotFlightMode, notify: boolean): void {
    this.mode = mode;
    this.modeBarEl.querySelectorAll<HTMLButtonElement>('button[data-mode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.mode === mode);
    });
    this.bodyEl.style.display = mode === 'auto' ? 'none' : 'block';
    if (notify) this.opts.onModeChange(mode);
  }

  syncState(groups: Partial<ActuatorGroupState>, throttle?: number): void {
    Object.assign(this.groups, groups);
    const q = <T extends HTMLElement>(id: string) => this.bodyEl.querySelector<T>(`#${id}`)!;
    q<HTMLInputElement>('ff-g-tvc').checked = this.groups.tvc;
    q<HTMLInputElement>('ff-g-rcs').checked = this.groups.rcs;
    const gf = q<HTMLInputElement>('ff-g-gf');
    if (!gf.disabled) gf.checked = this.groups.gridFins;
    this.syncGroupButtons();
    if (throttle !== undefined) {
      this.stick.throttle = throttle;
      q<HTMLInputElement>('ff-thr').value = String(Math.round(throttle * 100));
      q('ff-thr-val').textContent = `${Math.round(throttle * 100)}%`;
    }
    const legsBtn = this.bodyEl.querySelector<HTMLButtonElement>('#ff-legs');
    if (legsBtn) {
      legsBtn.style.borderColor = this.groups.legsDeployed ? '#34d399' : '';
      legsBtn.style.color = this.groups.legsDeployed ? '#34d399' : '';
    }
  }

  private syncGroupButtons(): void {
    this.bodyEl.querySelectorAll<HTMLButtonElement>('#ff-clusters button').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.c) === this.groups.engineCluster);
    });
  }

  private syncStickVisual(): void {
    const knob = this.bodyEl.querySelector<HTMLDivElement>('#ff-knob');
    if (!knob) return;
    const xPct = 50 + this.stick.yaw * 38;
    const yPct = 50 - this.stick.pitch * 38;
    knob.style.left = `${xPct}%`;
    knob.style.top = `${yPct}%`;
  }

  /** Met à jour les jauges temps réel des 3 groupes d'actionneurs et le synoptique fusée. */
  updateTelemetry(tel: ActuatorAllocationTelemetry): void {
    if (this.mode === 'auto') return;
    const q = <T extends HTMLElement>(id: string) => this.bodyEl.querySelector<T>(`#${id}`)!;
    const setSymBar = (el: HTMLElement, frac: number) => {
      const f = Math.max(-1, Math.min(1, frac));
      if (f >= 0) {
        el.style.left = '50%';
        el.style.width = `${(f * 50).toFixed(1)}%`;
      } else {
        el.style.left = `${(50 + f * 50).toFixed(1)}%`;
        el.style.width = `${(-f * 50).toFixed(1)}%`;
      }
    };

    setSymBar(q('ff-b-tvcp'), tel.tvcPitchDeg / 6);
    q('ff-v-tvcp').textContent = `${tel.tvcPitchDeg >= 0 ? '+' : ''}${tel.tvcPitchDeg.toFixed(1)}°`;
    setSymBar(q('ff-b-tvcy'), tel.tvcYawDeg / 6);
    q('ff-v-tvcy').textContent = `${tel.tvcYawDeg >= 0 ? '+' : ''}${tel.tvcYawDeg.toFixed(1)}°`;
    setSymBar(q('ff-b-tvcr'), tel.tvcRollNm / 3e5);
    q('ff-v-tvcr').textContent = `${(tel.tvcRollNm / 1000).toFixed(0)} kNm`;

    const rcsMag = Math.min(100, Math.hypot(tel.rcsPitchPct, tel.rcsYawPct, tel.rcsRollPct));
    q('ff-b-rcs').style.width = `${tel.rcsAuthorityPct.toFixed(0)}%`;
    q('ff-v-rcs').textContent = tel.rcsAuthorityPct > 0 ? `${rcsMag > 2 ? tr('ACTIF', 'ACTIVE') : tr('PRÊT', 'READY')}` : 'OFF';

    q('ff-b-gf').style.width = `${tel.gridFinAuthorityPct.toFixed(0)}%`;
    q('ff-v-gf').textContent = `${tel.gridFinAuthorityPct.toFixed(0)}%`;

    // Synoptique fusée illuminé
    const sRcs = q('ff-s-rcs');
    const sGf1 = q('ff-s-gf1');
    const sGf2 = q('ff-s-gf2');
    const sTvc = q('ff-s-tvc');
    sRcs.setAttribute('opacity', rcsMag > 4 ? '0.95' : tel.rcsAuthorityPct > 0 ? '0.3' : '0.08');
    const gfOp = tel.gridFinAuthorityPct > 5 && Math.hypot(tel.gridFinPitchDeg, tel.gridFinYawDeg, tel.gridFinRollDeg) > 0.5 ? '0.95' : tel.gridFinAuthorityPct > 5 ? '0.4' : '0.1';
    sGf1.setAttribute('opacity', gfOp);
    sGf2.setAttribute('opacity', gfOp);
    sTvc.setAttribute('opacity', tel.effectiveThrottle > 0.01 && this.groups.tvc ? '0.95' : '0.15');

    q('ff-t-rcs').textContent = `${tr('RCS N₂ : ', 'RCS N₂: ')}${rcsMag > 4 ? `${rcsMag.toFixed(0)}%` : tel.rcsAuthorityPct > 0 ? tr('prêt', 'ready') : 'OFF'}`;
    q('ff-t-gf').textContent = `${tr('Grid Fins : ', 'Grid Fins: ')}${tel.gridFinAuthorityPct.toFixed(0)}%`;
    q('ff-t-tvc').textContent = `${tr('TVC : ', 'TVC: ')}${tel.activeEngines > 0 && this.groups.tvc ? `${tel.activeEngines}× (${(tel.effectiveThrottle * 100).toFixed(0)}%)` : 'OFF'}`;
  }

  dispose(): void {
    window.clearInterval(this.keyPollTimer);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
  }
}
