/**
 * Scène « Actionneur » : tuyère TVC qui braque (angle β) derrière une consigne.
 * MODÈLE : le vrai actionneur électromécanique d'ordre 5 du noyau (EmaActuator5thOrder, paramètres DEFAULT_EMA_PARAMS),
 * intégré en direct au pas de 0,5 ms (EMA_MAX_SUBSTEP_S, schéma de Strang) : ~33 sous-pas par image, très léger.
 * Chiffres : bande passante −3 dB = 10,1 Hz (fiche de vérification « actionneur », réponse en fréquence exacte, valeur figée ici
 * pour ne pas embarquer le module d'analyse) ; saturation = betaMaxRad des paramètres ; retard = temps pour atteindre 50 % d'un échelon de 2°,
 * MESURÉ au montage sur ce même modèle. Paramètres = hypothèses de l'étude (aucune mesure d'actionneur réel).
 */
import { tr } from '@projetfusee/specs';
import { DEFAULT_EMA_PARAMS, EMA_MAX_SUBSTEP_S, EmaActuator5thOrder } from '../../../packages/kernel/src/physics/ema_tvc.js';
import type { MountScene } from './scene_types.js';
import './scene_actuator.css';

const BETA_MAX_DEG = (DEFAULT_EMA_PARAMS.betaMaxRad * 180) / Math.PI;
const BW_HZ = 10.1;
const WINDOW_S = 3;
const SAMPLE_DT = 0.02;
const NOZZLE_GAIN = 3; // angle dessiné = 3 × angle réel (8° seraient peu lisibles)
const DEMO = [4, -6, 9, -3, 6, 0]; // degrés ; 9° dépasse la butée de 8°
const DEMO_STEP_S = 1.6;
const D2R = Math.PI / 180;

const fmt = (n: number, d = 1): string => {
  const s = n.toFixed(d).replace('-', '−');
  return tr(s.replace('.', ','), s);
};

function newSim() {
  const ema = new EmaActuator5thOrder(DEFAULT_EMA_PARAMS);
  const x = new Float64Array(5);
  return {
    x,
    advance(cmdRad: number, dt: number): void {
      const n = Math.max(1, Math.ceil(dt / EMA_MAX_SUBSTEP_S));
      const h = dt / n;
      for (let i = 0; i < n; i += 1) ema.stepStrang(x, 0, cmdRad, h);
    },
  };
}

/** Retard à 50 % (ms) sur un échelon de 2° : mesuré sur le modèle réel. */
function measureDelayMs(): number {
  const s = newSim();
  const target = 2 * D2R;
  let t = 0;
  while (t < 0.5) {
    s.advance(target, 0.0005);
    t += 0.0005;
    if (s.x[0]! >= 0.5 * target * 0.99663) return t * 1000;
  }
  return NaN;
}

export const mountActuatorScene: MountScene = (host, ctx) => {
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  const delayMs = measureDelayMs();
  const root = document.createElement('section');
  root.className = 'sa-root';
  root.setAttribute('aria-label', tr('Actionneur de tuyère', 'Nozzle actuator'));
  root.innerHTML = `
    <div class="sa-head"><p class="sa-eyebrow">${tr('Pilotage', 'Control')}</p><h2>${tr('La tuyère braque', 'The nozzle gimbals')}</h2></div>
    <div class="sa-card sa-stage" role="img" aria-label="${tr('Schéma animé : la tuyère suit la consigne avec un retard', 'Animated diagram: the nozzle follows the command with a lag')}">
      <canvas></canvas><span class="sa-tag">${tr('Consigne', 'Command')} <b data-cmd>0</b>°</span><span class="sa-live">β <span data-beta>0</span>°</span>
    </div>
    <div class="sa-card sa-chart" aria-hidden="true"><canvas></canvas></div>
    <div class="sa-kpis">
      <div class="sa-kpi"><span class="sa-kpi-l">${tr('Bande passante', 'Bandwidth')}</span><span class="sa-kpi-v">${fmt(BW_HZ)}<small>Hz</small></span></div>
      <div class="sa-kpi warn"><span class="sa-kpi-l">${tr('Saturation', 'Saturation')}</span><span class="sa-kpi-v">±${fmt(BETA_MAX_DEG)}<small>°</small></span></div>
      <div class="sa-kpi"><span class="sa-kpi-l">${tr('Retard à 50 %', 'Delay to 50 %')}</span><span class="sa-kpi-v">${Number.isFinite(delayMs) ? fmt(delayMs, 0) : '—'}<small>ms</small></span></div>
    </div>
    <div class="sa-ctl"><label for="sa-r"><span>${tr('Consigne de braquage', 'Gimbal command')}</span><span data-cmd2>0°</span></label>
      <input id="sa-r" class="sa-range" type="range" min="-12" max="12" step="0.5" value="0" aria-valuetext="0°" />
      <p class="sa-hint">${tr('Facultatif : glissez la consigne (ou le schéma). Au-delà de ±8° la tuyère sature.', 'Optional: drag the command (or the diagram). Beyond ±8° the nozzle saturates.')}</p></div>
    <p class="sa-txt">${tr(
      'La tuyère ne peut pas obéir instantanément : moteur, vis et inertie de la tuyère forment un système d\'ordre 5, qui suit la consigne avec un retard d\'environ ' + (Number.isFinite(delayMs) ? fmt(delayMs, 0) : '—') + ' ms et plafonne à ±8°. Le pilote automatique doit en tenir compte.',
      'The nozzle cannot obey instantly: motor, screw and nozzle inertia form a 5th-order system that follows the command with about ' + (Number.isFinite(delayMs) ? fmt(delayMs, 0) : '—') + ' ms of lag and caps at ±8°. The autopilot has to account for it.',
    )}</p>`;
  host.appendChild(root);

  const q = <T extends Element>(s: string): T => root.querySelector(s) as T;
  const stageEl = q<HTMLElement>('.sa-stage');
  const stageCv = q<HTMLCanvasElement>('.sa-stage canvas');
  const chartCv = q<HTMLCanvasElement>('.sa-chart canvas');
  const range = q<HTMLInputElement>('.sa-range');
  const cmdEl = q<HTMLElement>('[data-cmd]');
  const betaEl = q<HTMLElement>('[data-beta]');
  const cmd2 = q<HTMLElement>('[data-cmd2]');

  const css = getComputedStyle(root);
  const col = (n: string, f: string): string => css.getPropertyValue(n).trim() || f;
  const C = { accent: col('--accent', '#38bdf8'), warn: col('--warn', '#fbbf24'), muted: col('--muted', '#8ea1be'), text: col('--text', '#e6edf7') };

  let sim = newSim();
  let cmdDeg = 0;
  let userUntil = 0; // horodatage jusqu'auquel la consigne manuelle prime sur la démo
  let simT = 0;
  let sampleAcc = 0;
  const N = Math.round(WINDOW_S / SAMPLE_DT);
  const hCmd = new Float32Array(N);
  const hBeta = new Float32Array(N);
  let active = false;
  let raf = 0;
  let last = 0;
  let dirty = true;

  function pushSample(): void {
    hCmd.copyWithin(0, 1);
    hBeta.copyWithin(0, 1);
    hCmd[N - 1] = cmdDeg;
    hBeta[N - 1] = sim.x[0]! / D2R;
  }
  const effCmd = (): number => Math.max(-BETA_MAX_DEG * 1.0, Math.min(BETA_MAX_DEG, cmdDeg));

  function setCmd(v: number, user: boolean): void {
    cmdDeg = v;
    if (user) userUntil = performance.now() + 3500;
    range.value = String(v);
    const t = (v >= 0 ? '' : '') + fmt(v, 1) + '°';
    cmdEl.textContent = fmt(v, 1);
    cmd2.textContent = t;
    range.setAttribute('aria-valuetext', t);
    dirty = true;
  }

  function stepTime(dt: number): void {
    // demo : consigne en escalier tant que l'utilisateur ne touche à rien
    if (performance.now() > userUntil && !reduced) {
      const k = Math.floor(simT / DEMO_STEP_S) % DEMO.length;
      const v = DEMO[k]!;
      if (v !== cmdDeg) setCmd(v, false);
    }
    sim.advance(effCmd() * D2R, dt);
    simT += dt;
    sampleAcc += dt;
    while (sampleAcc >= SAMPLE_DT) { sampleAcc -= SAMPLE_DT; pushSample(); }
  }

  /* ---------- dessin ---------- */
  function fit(cv: HTMLCanvasElement): { w: number; h: number; g: CanvasRenderingContext2D } {
    const r = cv.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(r.width));
    const h = Math.max(1, Math.round(r.height));
    if (cv.width !== w * dpr || cv.height !== h * dpr) { cv.width = w * dpr; cv.height = h * dpr; }
    const g = cv.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    return { w, h, g };
  }

  function nozzlePath(g: CanvasRenderingContext2D, len: number, wTop: number, wBot: number): void {
    g.beginPath();
    g.moveTo(-wTop / 2, 0);
    g.lineTo(wTop / 2, 0);
    g.quadraticCurveTo(wTop * 0.45, len * 0.35, wBot / 2, len);
    g.lineTo(-wBot / 2, len);
    g.quadraticCurveTo(-wTop * 0.45, len * 0.35, -wTop / 2, 0);
    g.closePath();
  }

  function drawStage(): void {
    const { w, h, g } = fit(stageCv);
    const s = Math.min(w, h * 1.25) / 320;
    const px = w / 2;
    const py = h * 0.36;
    const len = 96 * s, wTop = 34 * s, wBot = 62 * s;
    const bDeg = sim.x[0]! / D2R;
    // corps de fusée
    g.fillStyle = 'rgba(230,237,247,0.10)';
    g.strokeStyle = 'rgba(230,237,247,0.28)';
    g.lineWidth = 1.5;
    g.beginPath(); g.roundRect(px - 36 * s, 0 - 20 * s, 72 * s, py + 20 * s, 8 * s); g.fill(); g.stroke();
    // consigne (fantôme pointillé)
    const draw = (deg: number, ghost: boolean): void => {
      g.save();
      g.translate(px, py);
      g.rotate(deg * NOZZLE_GAIN * D2R);
      if (!ghost) {
        const grad = g.createLinearGradient(0, len, 0, len + 90 * s);
        grad.addColorStop(0, 'rgba(255,190,90,0.75)'); grad.addColorStop(1, 'rgba(255,120,40,0)');
        g.fillStyle = grad;
        g.beginPath(); g.moveTo(-wBot * 0.42, len); g.lineTo(wBot * 0.42, len); g.lineTo(0, len + 90 * s); g.closePath(); g.fill();
        const f = g.createLinearGradient(0, 0, 0, len);
        f.addColorStop(0, '#5b6b86'); f.addColorStop(1, '#2d3b55');
        g.fillStyle = f; nozzlePath(g, len, wTop, wBot); g.fill();
        g.strokeStyle = C.accent; g.lineWidth = 2; g.stroke();
      } else {
        g.setLineDash([5, 4]); g.strokeStyle = C.warn; g.lineWidth = 1.5; nozzlePath(g, len, wTop, wBot); g.stroke();
      }
      g.restore();
    };
    draw(effCmd(), true);
    draw(bDeg, false);
    // pivot
    g.fillStyle = '#fff'; g.beginPath(); g.arc(px, py, 5 * s, 0, 7); g.fill();
    // vis de l'actionneur : fixée au corps, attachée à la tuyère (point en repère tuyère tourné de l'angle dessiné)
    g.strokeStyle = C.muted; g.lineWidth = 3.5 * s; g.lineCap = 'round';
    const a = bDeg * NOZZLE_GAIN * D2R;
    const lx = wTop * 0.5, ly = len * 0.3;
    const tx = px + lx * Math.cos(a) - ly * Math.sin(a), ty = py + lx * Math.sin(a) + ly * Math.cos(a);
    g.beginPath(); g.moveTo(px + 36 * s, py - 24 * s); g.lineTo(tx, ty); g.stroke();
    g.fillStyle = '#fff'; g.beginPath(); g.arc(tx, ty, 3 * s, 0, 7); g.fill();
    g.fillStyle = C.muted; g.font = `600 ${11 * Math.max(s, 0.9)}px system-ui`; g.textAlign = 'center';
    g.fillText(tr('angle ×3 pour la lisibilité', 'angle ×3 for legibility'), w / 2, h - 10);
    betaEl.textContent = fmt(bDeg, 1);
  }

  function drawChart(): void {
    const { w, h, g } = fit(chartCv);
    const padL = 8, padR = 8, padT = 10, padB = 10;
    const ym = BETA_MAX_DEG * 1.5;
    const X = (i: number): number => padL + (i / (N - 1)) * (w - padL - padR);
    const Y = (d: number): number => padT + (1 - (d + ym) / (2 * ym)) * (h - padT - padB);
    g.strokeStyle = 'rgba(251,191,36,0.55)'; g.lineWidth = 1; g.setLineDash([4, 4]);
    for (const d of [-BETA_MAX_DEG, BETA_MAX_DEG]) { g.beginPath(); g.moveTo(padL, Y(d)); g.lineTo(w - padR, Y(d)); g.stroke(); }
    g.setLineDash([]); g.strokeStyle = 'rgba(255,255,255,0.12)';
    g.beginPath(); g.moveTo(padL, Y(0)); g.lineTo(w - padR, Y(0)); g.stroke();
    const line = (a: Float32Array, color: string, lw: number, dash: number[]): void => {
      g.strokeStyle = color; g.lineWidth = lw; g.setLineDash(dash); g.lineJoin = 'round'; g.beginPath();
      for (let i = 0; i < N; i += 1) { const v = Math.max(-ym, Math.min(ym, a[i]!)); if (i) g.lineTo(X(i), Y(v)); else g.moveTo(X(i), Y(v)); }
      g.stroke();
    };
    line(hCmd, C.warn, 1.6, [5, 4]);
    line(hBeta, C.accent, 2.4, []);
    g.setLineDash([]);
    g.fillStyle = C.muted; g.font = '600 11px system-ui'; g.textAlign = 'left';
    g.fillText(tr('consigne', 'command') + ' ┄  β ─', padL + 2, h - 2);
  }

  function render(): void { drawStage(); drawChart(); dirty = false; }

  /* ---------- mode statique : on calcule hors ligne une réponse jusqu'à l'équilibre ---------- */
  function settleStatic(): void {
    sim = newSim(); simT = 0; sampleAcc = 0; hCmd.fill(0); hBeta.fill(0);
    const total = WINDOW_S;
    const stepAt = 0.5;
    const saved = cmdDeg;
    const target = Math.abs(saved) < 0.5 ? 5 : saved;
    for (let t = 0; t < total; t += SAMPLE_DT) {
      const c = t >= stepAt ? target : 0;
      cmdDeg = c; sim.advance(Math.max(-BETA_MAX_DEG, Math.min(BETA_MAX_DEG, c)) * D2R, SAMPLE_DT);
      pushSample();
    }
    cmdDeg = target; setCmd(target, true); render();
  }

  /* ---------- boucle ---------- */
  function frame(ts: number): void {
    raf = 0;
    if (!active) return;
    const dt = Math.min(0.05, Math.max(0.001, (ts - (last || ts)) / 1000));
    last = ts;
    stepTime(dt);
    render();
    raf = requestAnimationFrame(frame);
  }

  /* ---------- interactions ---------- */
  range.addEventListener('input', () => {
    setCmd(parseFloat(range.value), true);
    if (reduced) settleStatic();
  });
  let dragging = false;
  const dragTo = (e: PointerEvent): void => {
    const r = stageEl.getBoundingClientRect();
    const v = Math.round(((e.clientX - r.left) / r.width - 0.5) * 2 * 12 * 2) / 2;
    setCmd(Math.max(-12, Math.min(12, v)), true);
    if (reduced) settleStatic();
  };
  stageEl.addEventListener('pointerdown', (e) => { dragging = true; stageEl.setPointerCapture(e.pointerId); dragTo(e); });
  stageEl.addEventListener('pointermove', (e) => { if (dragging) dragTo(e); });
  const endDrag = (): void => { dragging = false; };
  stageEl.addEventListener('pointerup', endDrag);
  stageEl.addEventListener('pointercancel', endDrag);
  const ro = new ResizeObserver(() => { dirty = true; if (!raf) render(); });
  ro.observe(stageEl);
  ro.observe(chartCv);

  void ctx; // pas de lien « mode ordinateur » dans cette scène
  if (reduced) { setCmd(5, true); settleStatic(); } else { setCmd(0, false); render(); }
  void dirty;

  return {
    setActive(a: boolean): void {
      active = a;
      if (a && !reduced && !raf) { last = 0; raf = requestAnimationFrame(frame); }
      if (!a && raf) { cancelAnimationFrame(raf); raf = 0; }
      if (a) render();
    },
    destroy(): void {
      active = false;
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
      root.remove();
    },
  };
};
