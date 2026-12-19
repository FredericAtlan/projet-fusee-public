import katex from 'katex';
import 'katex/dist/katex.min.css';
import { tr, type FlightStateflowId, type GainSchedulePoint } from '@projetfusee/specs';
import { FLIGHT_STATEFLOW_META, resolveAscentMlpSpec } from '@projetfusee/gnc';
import {
  ASCENT_CALIBRATION_SCENARIOS,
  LANDING_CALIBRATION_SCENARIOS,
  buildDefaultGainSchedule,
  computeNicholsExclusionTemplate,
  createLiveParamSetArtifact,
  evaluateSelectedAscentScenarios,
  evaluateSelectedLandingScenarios,
  runAscentCalibrationBatch,
  runLandingCalibrationBatch,
  trainAscentNeuralBatch,
  trainLandingNeuralBatch,
  type AscentCalibrationBatchResult,
  type AscentNeuralBatchResult,
  type ClosedLoopSpectrum17,
  type LandingCalibrationBatchResult,
  type LandingNeuralBatchResult,
} from '@projetfusee/analysis';
import { saveArtifacts } from '../../shared/artifacts_client.js';
import { renderStep6ChoiceHtml, renderTuningMethodsHtml } from './step_regulators_extra.js';
import { ASCENT_MLP_ARCH, ASCENT_MLP_WEIGHTS, LANDING_MLP_ARCH } from './mlp_arch.js';
import {
  ASCENT_BLOCK_DOCS,
  LANDING_BLOCK_DOCS,
  renderAscentSimulinkSvg,
  renderChronogramSvg,
  renderFlightStateflowSvg,
  renderGainScheduleSvg,
  renderLandingSimulinkSvg,
  renderNeuralLearningSvg,
  type AscentSimulinkBlockId,
  type LandingSimulinkBlockId,
} from '../../shared/simulink_diagram.js';
import {
  mountStep1ViewSwitcher,
  mountStep2MixerAnimator,
  renderStep1ActuatorsHtml,
  renderStep4TuningGuideHtml,
} from '../../shared/regulator_pedagogy.js';
import {
  getParamSetsForStudy,
  getVehicleEntry,
  outcomeLabel,
  persistStudyCase,
  propF9Spec,
  propGenSpec,
  reloadArtifactsIntoState,
  type StudyWorkbenchState,
} from './state.js';

type PedSubStep = 1 | 2 | 3 | 4 | 5 | 6;
const PED_STEPS: readonly { readonly id: PedSubStep; readonly short: string; readonly title: string }[] = [
  { id: 1, short: tr('① Actionneurs', '① Actuators'), title: tr('Inventaire des actionneurs & vent', 'Actuator & wind inventory') },
  { id: 2, short: tr('② Regroupement', '② Grouping'), title: tr('Mixeur animé (Côté + Dessous)', 'Animated mixer (Side + Bottom)') },
  { id: 3, short: tr('③ Boucles de pilotage', '③ Control loops'), title: tr('Les boucles de contrôle & Simulink', 'Control loops & Simulink') },
  { id: 4, short: tr('④ Comprendre le tuning', '④ Understanding tuning'), title: tr('Comment on règle chaque boucle (PID ou réseau)', 'How each loop is tuned (PID or network)') },
  { id: 5, short: tr('⑤ Faire le tuning', '⑤ Do the tuning'), title: tr('Scénarios, réglages & batch', 'Scenarios, settings & batch') },
  { id: 6, short: tr('⑥ Choisir le régulateur', '⑥ Choose the regulator'), title: tr('PID classique ou Réseau de Neurones End-to-End', 'Classic PID or End-to-End Neural Network') },
];

let regTab: 'ascent' | 'landing' = 'ascent';
let pedStep: PedSubStep = 1;
let showEquationsMode = false;
let lastBatchBanner = '';
let selectedAscBlock: AscentSimulinkBlockId = 'pid';
let selectedLandBlock: LandingSimulinkBlockId = 'guidance';
let selectedStateflow: FlightStateflowId = 'MAX_Q_TRANSONIC';
let activeMixerDispose: (() => void) | null = null;

const selectedAscScenarios = new Set<string>(
  ASCENT_CALIBRATION_SCENARIOS.filter((s) => s.defaultSelected).map((s) => s.id),
);
const selectedLandScenarios = new Set<string>(
  LANDING_CALIBRATION_SCENARIOS.filter((s) => s.defaultSelected).map((s) => s.id),
);
const openAccordions = new Set<string>(['asc-maxq-gust-15', 'asc-tower-clearance-wind', 'ret-nominal-150m']);

let lastAscBatch: AscentCalibrationBatchResult | null = null;
let lastAscNeuralBatch: AscentNeuralBatchResult | null = null;
let lastLandBatch: LandingCalibrationBatchResult | null = null;
let lastLandNeuralBatch: LandingNeuralBatchResult | null = null;

function renderLatex(tex: string): string {
  try {
    return katex.renderToString(tex, { displayMode: false, throwOnError: false });
  } catch {
    return `<code>${tex}</code>`;
  }
}

function ensureGainSchedule(st: StudyWorkbenchState): GainSchedulePoint[] {
  if (st.ascentParams.gainSchedule && st.ascentParams.gainSchedule.length >= 4) {
    return st.ascentParams.gainSchedule.map((p) => ({ ...p }));
  }
  const built = buildDefaultGainSchedule(
    st.vehicleId,
    st.ascentParams.kp,
    st.ascentParams.kd,
    st.ascentParams.ki ?? 0.08,
    st.ascentParams.notchF0Hz,
  );
  st.ascentParams = { ...st.ascentParams, gainSchedule: built };
  return built.map((p) => ({ ...p }));
}

function drawPoles(canvas: HTMLCanvasElement, spec: ClosedLoopSpectrum17): void {
  const ctx = canvas.getContext('2d')!;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  const reMin = -25;
  const reMax = 5;
  const imMax = 55;
  const toX = (re: number) => 34 + ((re - reMin) / (reMax - reMin)) * (w - 48);
  const toY = (im: number) => h / 2 - (im / imMax) * (h / 2 - 16);
  const xZero = toX(0);
  ctx.fillStyle = 'rgba(248, 113, 113, 0.12)';
  ctx.fillRect(xZero, 0, w - xZero, h);
  ctx.strokeStyle = '#2a3c5c';
  ctx.beginPath();
  ctx.moveTo(xZero, 0);
  ctx.lineTo(xZero, h);
  ctx.moveTo(0, h / 2);
  ctx.lineTo(w, h / 2);
  ctx.stroke();
  for (const ev of spec.eigenvalues) {
    if (ev.re < reMin - 2) continue;
    const x = toX(Math.max(reMin, Math.min(reMax, ev.re)));
    const y = toY(Math.max(-imMax, Math.min(imMax, ev.im)));
    ctx.strokeStyle = ev.re >= 0 ? '#f87171' : '#38bdf8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x - 4, y - 4);
    ctx.lineTo(x + 4, y + 4);
    ctx.moveTo(x - 4, y + 4);
    ctx.lineTo(x + 4, y - 4);
    ctx.stroke();
  }
}

function drawBode(canvas: HTMLCanvasElement, spec: ClosedLoopSpectrum17, f0Hz: number): void {
  const ctx = canvas.getContext('2d')!;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  const fMin = 0.08;
  const fMax = 25.0;
  const dbMin = -45;
  const dbMax = 35;
  const toX = (f: number) => 38 + ((Math.log10(f) - Math.log10(fMin)) / (Math.log10(fMax) - Math.log10(fMin))) * (w - 52);
  const toY = (db: number) => 14 + ((dbMax - db) / (dbMax - dbMin)) * (h - 32);
  const y0 = toY(0);
  ctx.strokeStyle = '#3b4f73';
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(38, y0);
  ctx.lineTo(w - 14, y0);
  ctx.stroke();
  ctx.setLineDash([]);
  const xN = toX(Math.max(fMin, Math.min(fMax, f0Hz)));
  ctx.strokeStyle = 'rgba(251, 191, 36, 0.55)';
  ctx.beginPath();
  ctx.moveTo(xN, 14);
  ctx.lineTo(xN, h - 18);
  ctx.stroke();
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 2;
  ctx.beginPath();
  spec.bode.forEach((pt, idx) => {
    const x = toX(pt.freqHz);
    const y = toY(Math.max(dbMin, Math.min(dbMax, pt.gainDb)));
    if (idx === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
}

/** Diagramme de Black-Nichols (Phase ouverte déroulée vs Gain dB) + gabarit d'exclusion lanceur ±6 dB / ±30°. */
function drawNichols(canvas: HTMLCanvasElement, spec: ClosedLoopSpectrum17, f1Hz: number): void {
  const ctx = canvas.getContext('2d')!;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const phMin = -270;
  const phMax = -60;
  const dbMin = -32;
  const dbMax = 28;
  const padL = 38;
  const padR = 14;
  const padT = 14;
  const padB = 24;
  const toX = (ph: number) => padL + ((ph - phMin) / (phMax - phMin)) * (w - padL - padR);
  const toY = (db: number) => padT + ((dbMax - db) / (dbMax - dbMin)) * (h - padT - padB);

  // Grille phase / gain
  ctx.strokeStyle = 'rgba(71, 85, 105, 0.35)';
  ctx.lineWidth = 1;
  ctx.font = '10px ui-monospace, monospace';
  ctx.fillStyle = '#94a3b8';
  for (const ph of [-240, -210, -180, -150, -120, -90]) {
    const x = toX(ph);
    ctx.beginPath();
    ctx.moveTo(x, padT);
    ctx.lineTo(x, h - padB);
    ctx.stroke();
    ctx.fillText(`${ph}°`, x - 12, h - 8);
  }
  for (const db of [-24, -12, -6, 0, 6, 12, 24]) {
    const y = toY(db);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();
    if (db % 12 === 0 || db === 0) ctx.fillText(`${db}dB`, 4, y + 3);
  }

  // Gabarit d'exclusion rouge ±6 dB / ±30° autour de (-180°, 0 dB)
  const tpl = computeNicholsExclusionTemplate(6.0, 30.0);
  ctx.fillStyle = 'rgba(248, 113, 113, 0.16)';
  ctx.strokeStyle = '#f87171';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  tpl.polygon.forEach((pt, idx) => {
    const x = toX(pt.phaseDeg);
    const y = toY(pt.gainDb);
    if (idx === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Croix au point critique (-180°, 0 dB)
  const cx = toX(tpl.criticalPhaseDeg);
  const cy = toY(tpl.criticalGainDb);
  ctx.strokeStyle = '#ef4444';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(cx - 5, cy - 5);
  ctx.lineTo(cx + 5, cy + 5);
  ctx.moveTo(cx - 5, cy + 5);
  ctx.lineTo(cx + 5, cy - 5);
  ctx.stroke();

  // Courbe de Nichols L(jw)
  const pts = spec.nichols;
  ctx.strokeStyle = '#22d3ee';
  ctx.lineWidth = 2.1;
  ctx.beginPath();
  let started = false;
  for (const pt of pts) {
    const ph = Math.max(phMin - 20, Math.min(phMax + 20, pt.phaseUnwrappedDeg));
    const db = Math.max(dbMin, Math.min(dbMax, pt.gainDb));
    const x = toX(ph);
    const y = toY(db);
    if (!started) {
      ctx.moveTo(x, y);
      started = true;
    } else {
      ctx.lineTo(x, y);
    }
  }
  ctx.stroke();

  // Marqueur fréquence de flexion f1
  let nearF1 = pts[0];
  for (const pt of pts) {
    if (nearF1 && Math.abs(pt.freqHz - f1Hz) < Math.abs(nearF1.freqHz - f1Hz)) nearF1 = pt;
  }
  if (nearF1) {
    const fx = toX(Math.max(phMin, Math.min(phMax, nearF1.phaseUnwrappedDeg)));
    const fy = toY(Math.max(dbMin, Math.min(dbMax, nearF1.gainDb)));
    ctx.fillStyle = '#fbbf24';
    ctx.beginPath();
    ctx.arc(fx, fy, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillText(`f₁=${f1Hz.toFixed(1)}Hz`, Math.min(w - 64, fx + 6), Math.max(padT + 10, fy - 4));
  }
}

function renderAscentBlockInspector(st: StudyWorkbenchState, f1Hz: number): string {
  const doc = ASCENT_BLOCK_DOCS[selectedAscBlock];
  const isF9 = st.vehicleId === 'veh-falcon9-b5';
  const ki = st.ascentParams.ki ?? 0.08;
  const delayMs = st.ascentParams.calcDelayMs ?? 15;
  const betaMax = st.ascentParams.betaMaxDeg || 8.0;

  let controlsHtml = '';
  if (selectedAscBlock === 'pid') {
    controlsHtml = `
      <div class="control-group"><label><span>${tr('Gain proportionnel K_p', 'Proportional gain K_p')}</span><strong>${st.ascentParams.kp.toFixed(2)}</strong></label>
        <input id="sl-kp" type="range" min="${isF9 ? 1.5 : 0.45}" max="${isF9 ? 8.0 : 2.2}" step="0.05" value="${st.ascentParams.kp}" /></div>
      <div class="control-group"><label><span>${tr('Gain dérivé K_d', 'Derivative gain K_d')}</span><strong>${st.ascentParams.kd.toFixed(2)}</strong></label>
        <input id="sl-kd" type="range" min="${isF9 ? 1.0 : 0.3}" max="${isF9 ? 6.5 : 1.6}" step="0.05" value="${st.ascentParams.kd}" /></div>
      <div class="control-group"><label><span>${tr('Gain intégral K_i', 'Integral gain K_i')}</span><strong>${ki.toFixed(2)}</strong></label>
        <input id="sl-ki" type="range" min="0" max="0.5" step="0.01" value="${ki}" /></div>
      <label style="font-size:0.79rem; display:flex; gap:0.45rem; align-items:center; margin-top:0.3rem;">
        <input id="sl-sched-on" type="checkbox" ${st.ascentParams.gainScheduleEnabled ? 'checked' : ''} /> ${tr('Activer la cartographie (Gain Scheduling 4 pts)', 'Enable scheduling map (4-point gain scheduling)')}
      </label>
      <label style="font-size:0.79rem; display:flex; gap:0.45rem; align-items:center; margin-top:0.28rem;">
        <input id="sl-auth-gs-on" type="checkbox" ${st.ascentParams.authorityGainScheduling !== false ? 'checked' : ''} /> ${tr('Adaptation physique par autorité μ_c(t) = T·l_g / I_yy (Pack B2)', 'Physical adaptation by authority μ_c(t) = T·l_g / I_yy (Pack B2)')}
      </label>`;
  } else if (selectedAscBlock === 'notch') {
    controlsHtml = `
      <label style="font-size:0.8rem; display:flex; gap:0.45rem; align-items:center; margin-bottom:0.45rem;">
        <input id="sl-notch-on" type="checkbox" ${st.ascentParams.useNotch ? 'checked' : ''} /> ${tr('Activer le filtre coupe-bande (Notch)', 'Enable the notch filter')}
      </label>
      <div class="control-group"><label><span>${tr(`Fréquence f₀ [Hz] (mode f₁=${f1Hz.toFixed(2)} Hz)`, `Frequency f₀ [Hz] (mode f₁=${f1Hz.toFixed(2)} Hz)`)}</span><strong>${st.ascentParams.notchF0Hz.toFixed(2)}</strong></label>
        <input id="sl-f0" type="range" min="1.2" max="5.0" step="0.05" value="${st.ascentParams.notchF0Hz}" /></div>
      <div class="control-group"><label><span>${tr('Profondeur ζ_num', 'Depth ζ_num')}</span><strong>${st.ascentParams.notchZetaNum.toFixed(3)}</strong></label>
        <input id="sl-zn" type="range" min="0.01" max="0.2" step="0.005" value="${st.ascentParams.notchZetaNum}" /></div>
      <div class="control-group"><label><span>${tr('Largeur ζ_den', 'Width ζ_den')}</span><strong>${st.ascentParams.notchZetaDen.toFixed(2)}</strong></label>
        <input id="sl-zd" type="range" min="0.1" max="1.5" step="0.05" value="${st.ascentParams.notchZetaDen}" /></div>`;
  } else if (selectedAscBlock === 'delay') {
    controlsHtml = `
      <div class="control-group"><label><span>${tr('Retard calculateur τ_calc [ms]', 'Computer delay τ_calc [ms]')}</span><strong>${delayMs} ms</strong></label>
        <input id="sl-delay" type="range" min="0" max="60" step="5" value="${delayMs}" /></div>`;
  } else if (selectedAscBlock === 'sat') {
    controlsHtml = `
      <div class="control-group"><label><span>${tr('Butée cardan β_max [°]', 'Gimbal limit β_max [°]')}</span><strong>±${betaMax.toFixed(1)}°</strong></label>
        <input id="sl-bmax" type="range" min="3.0" max="12.0" step="0.5" value="${betaMax}" /></div>`;
  } else if (selectedAscBlock === 'ref') {
    controlsHtml = `
      <div class="control-group"><label><span>${tr('Bascule pitchover [°]', 'Pitchover kick [°]')}</span><strong>${st.ascentParams.kickDeg.toFixed(1)}°</strong></label>
        <input id="sl-kick" type="range" min="1.5" max="10.0" step="0.5" value="${st.ascentParams.kickDeg}" /></div>
      <div class="control-group"><label><span>${tr('Creux poussée Max-Q [%]', 'Max-Q thrust bucket [%]')}</span><strong>${Math.round(st.ascentParams.throttleMin * 100)} %</strong></label>
        <input id="sl-thr" type="range" min="55" max="100" step="1" value="${Math.round(st.ascentParams.throttleMin * 100)}" /></div>`;
  } else if (selectedAscBlock === 'ema') {
    controlsHtml = `
      <label style="font-size:0.8rem; display:flex; gap:0.45rem; align-items:center;">
        <input id="sl-flag-ema" type="checkbox" ${st.physicsFlags.emaActuator5thOrder ? 'checked' : ''} /> ${tr('Modèle EMA complet ordre 5 (lié à 2b)', 'Full 5th-order EMA model (linked to 2b)')}
      </label>
      <p class="muted" style="font-size:0.74rem; margin-top:0.35rem;">${tr('Décocher pour comparer avec un vérin idéal sans limite 95 A ni compliance mécanique.', 'Uncheck to compare with an ideal actuator with no 95 A limit or mechanical compliance.')}</p>`;
  } else if (selectedAscBlock === 'imu') {
    controlsHtml = `
      <label style="font-size:0.8rem; display:flex; gap:0.45rem; align-items:center;">
        <input id="sl-flag-imu" type="checkbox" ${st.physicsFlags.imuModalSlope ? 'checked' : ''} /> ${tr('Couplage pente modale IMU ψ·η (lié à 2b)', 'IMU modal slope coupling ψ·η (linked to 2b)')}
      </label>
      <p class="muted" style="font-size:0.74rem; margin-top:0.35rem;">${tr('Lorsque coché, l’IMU mesure la flexion structurale : le filtre Notch devient indispensable.', 'When checked, the IMU measures structural bending: the notch filter becomes essential.')}</p>`;
  } else {
    controlsHtml = `
      <div style="display:flex; flex-direction:column; gap:0.32rem; font-size:0.78rem;">
        <label style="display:flex; gap:0.4rem; align-items:center;"><input id="sl-flag-flex" type="checkbox" ${st.physicsFlags.flexBending3D ? 'checked' : ''} /> ${tr('Flexion structurale 2 modes (2b)', 'Structural bending, 2 modes (2b)')}</label>
        <label style="display:flex; gap:0.4rem; align-items:center;"><input id="sl-flag-slosh" type="checkbox" ${st.physicsFlags.slosh3D ? 'checked' : ''} /> ${tr('Ballottement ergols (2b)', 'Propellant slosh (2b)')}</label>
        <label style="display:flex; gap:0.4rem; align-items:center;"><input id="sl-flag-d1" type="checkbox" ${st.physicsFlags.distributedAeroFlex ? 'checked' : ''} /> ${tr('Portance répartie D1 sur flexion (2b)', 'Distributed lift D1 on bending (2b)')}</label>
        <label style="display:flex; gap:0.4rem; align-items:center;"><input id="sl-flag-wind" type="checkbox" ${st.physicsFlags.windAndDryden ? 'checked' : ''} /> ${tr('Vent &amp; rafales actives (2b)', 'Wind &amp; gusts active (2b)')}</label>
      </div>`;
  }

  return `
    <div class="panel" style="padding:0.78rem;">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:0.4rem; margin-bottom:0.35rem;">
        <strong style="font-size:0.88rem; color:var(--accent);">${doc.title}</strong>
        <span class="badge ${st.ascentDirty ? 'warn' : 'ok'}">${st.ascentDirty ? tr('MODIFIÉ', 'MODIFIED') : tr('SYNCHRO', 'SYNCED')}</span>
      </div>
      <div class="muted" style="font-size:0.74rem; margin-bottom:0.45rem;">${doc.subtitle}</div>
      ${
        showEquationsMode
          ? `<div class="eq-box" style="padding:0.42rem 0.55rem; margin-bottom:0.5rem;"><div class="eq-math" style="font-size:0.76rem;">${renderLatex(doc.formulaLatex)}</div></div>`
          : ''
      }
      <p class="muted" style="font-size:0.75rem; margin:0 0 0.55rem 0; line-height:1.42;">${doc.description}</p>
      ${controlsHtml}
    </div>
  `;
}

function renderLandingBlockInspector(st: StudyWorkbenchState): string {
  const doc = LANDING_BLOCK_DOCS[selectedLandBlock];
  let controlsHtml = '';
  if (selectedLandBlock === 'guidance') {
    controlsHtml = `
      <div class="control-group"><label><span>${tr('Loi de guidage', 'Guidance law')}</span></label>
        <select id="c-land-law">
          <option value="convex-free-tf" ${st.landingParams.guidanceLaw === 'convex-free-tf' ? 'selected' : ''}>${tr('Convexe, temps final libre t_f*', 'Convex, free final time t_f*')}</option>
          <option value="closed-form-spring" ${st.landingParams.guidanceLaw === 'closed-form-spring' ? 'selected' : ''}>${tr('Forme fermée (ZEM/ZEV + ressort)', 'Closed form (ZEM/ZEV + spring)')}</option>
          <option value="hoverslam-1d-vertical" ${st.landingParams.guidanceLaw === 'hoverslam-1d-vertical' ? 'selected' : ''}>${tr('Hoverslam 1D vertical seul', 'Vertical-only 1D hoverslam')}</option>
          <option value="neural-mlp" ${st.landingParams.guidanceLaw === 'neural-mlp' ? 'selected' : ''}>🧠 ${tr(`Réseau de neurones (MLP ${LANDING_MLP_ARCH})`, `Neural network (MLP ${LANDING_MLP_ARCH})`)}</option>
        </select></div>
      <div class="control-group"><label><span>${tr('Couloir d’allumage', 'Ignition corridor')}</span><strong>${st.landingParams.corridorFrac.toFixed(2)}</strong></label>
        <input id="c-land-corr" type="range" min="0.2" max="0.8" step="0.02" value="${st.landingParams.corridorFrac}" /></div>
      <div class="control-group"><label><span>${tr('Inclinaison max [°]', 'Max tilt [°]')}</span><strong>${st.landingParams.maxTiltDeg}°</strong></label>
        <input id="c-land-tilt" type="range" min="6" max="36" step="1" value="${st.landingParams.maxTiltDeg}" /></div>
      <div class="control-group"><label><span>${tr('Avance latérale t_lead [s]', 'Lateral lead t_lead [s]')}</span><strong>${st.landingParams.lateralLeadS.toFixed(1)}</strong></label>
        <input id="c-land-lead" type="range" min="0.5" max="4.5" step="0.1" value="${st.landingParams.lateralLeadS}" /></div>
      <div class="control-group"><label><span>${tr('Pulsation ressort ω_lat', 'Spring natural frequency ω_lat')}</span><strong>${st.landingParams.wLat.toFixed(2)}</strong></label>
        <input id="c-land-wlat" type="range" min="0.25" max="0.85" step="0.02" value="${st.landingParams.wLat}" /></div>`;
  } else if (selectedLandBlock === 'target') {
    controlsHtml = `
      <div class="control-group"><label><span>${tr('Porte verticale [m]', 'Vertical gate [m]')}</span><strong>${st.landingParams.gateAltM} m</strong></label>
        <input id="c-land-gate" type="range" min="20" max="140" step="5" value="${st.landingParams.gateAltM}" /></div>`;
  } else if (selectedLandBlock === 'mass_est') {
    controlsHtml = `
      <label style="font-size:0.8rem; display:flex; gap:0.45rem; align-items:center;">
        <input id="sl-rflag-mass" type="checkbox" ${st.returnPhysicsFlags.enableMassEstimator ? 'checked' : ''} /> ${tr('Activer l’estimateur de masse (2b)', 'Enable the mass estimator (2b)')}
      </label>
      <p class="muted" style="font-size:0.74rem; margin-top:0.35rem;">${tr('Observez l’impact immédiat sur le scénario « Incertitude masse +10 % » ci-dessous.', 'Observe the immediate impact on the “Mass uncertainty +10%” scenario below.')}</p>`;
  } else if (selectedLandBlock === 'actuators') {
    controlsHtml = `
      <label style="font-size:0.8rem; display:flex; gap:0.45rem; align-items:center;">
        <input id="sl-rflag-gf" type="checkbox" ${st.returnPhysicsFlags.enableGridFinTransonicLoss ? 'checked' : ''} /> ${tr('Perte transsonique grid fins (2b)', 'Grid fin transonic loss (2b)')}
      </label>`;
  } else {
    controlsHtml = `
      <label style="font-size:0.8rem; display:flex; gap:0.45rem; align-items:center;">
        <input id="sl-rflag-retro" type="checkbox" ${st.returnPhysicsFlags.enableRetroScreening ? 'checked' : ''} /> ${tr('Écrantage rétropropulsif supersonique (2b)', 'Supersonic retropropulsion screening (2b)')}
      </label>`;
  }

  return `
    <div class="panel" style="padding:0.78rem;">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:0.4rem; margin-bottom:0.35rem;">
        <strong style="font-size:0.88rem; color:var(--ok);">${doc.title}</strong>
        <span class="badge ${st.landingDirty ? 'warn' : 'ok'}">${st.landingDirty ? tr('MODIFIÉ', 'MODIFIED') : tr('SYNCHRO', 'SYNCED')}</span>
      </div>
      <div class="muted" style="font-size:0.74rem; margin-bottom:0.45rem;">${doc.subtitle}</div>
      ${
        showEquationsMode
          ? `<div class="eq-box" style="padding:0.42rem 0.55rem; margin-bottom:0.5rem;"><div class="eq-math" style="font-size:0.76rem;">${renderLatex(doc.formulaLatex)}</div></div>`
          : ''
      }
      <p class="muted" style="font-size:0.75rem; margin:0 0 0.55rem 0; line-height:1.42;">${doc.description}</p>
      ${controlsHtml}
    </div>
  `;
}

export function renderStepRegulators(
  root: HTMLElement,
  st: StudyWorkbenchState,
  onChange: () => void,
  onGoToSim?: () => void,
): () => void {
  if (activeMixerDispose) {
    activeMixerDispose();
    activeMixerDispose = null;
  }

  const veh = getVehicleEntry(st);
  const isF9 = st.vehicleId === 'veh-falcon9-b5';
  if (!veh.supportsReturn && regTab === 'landing') regTab = 'ascent';
  const propTable = isF9 ? propF9Spec : propGenSpec;

  const ascSets = getParamSetsForStudy(st, 'ascent');
  const landSets = getParamSetsForStudy(st, 'landing');
  const schedule = ensureGainSchedule(st);

  // Évaluations headless réellement couplées à 2a (véhicule) et 2b (physiques) (calculées pour étapes 3, 4, 5)
  const needsEval = pedStep >= 3;
  const ascSummary =
    needsEval && regTab === 'ascent'
      ? evaluateSelectedAscentScenarios(
          veh.spec,
          propTable,
          st.physicsFlags,
          st.ascentParams,
          Array.from(selectedAscScenarios),
        )
      : null;

  const retSpec = veh.spec.firstStageReturn;
  const landEvals =
    needsEval && regTab === 'landing' && retSpec
      ? evaluateSelectedLandingScenarios(
          retSpec,
          st.returnPhysicsFlags,
          st.landingParams,
          Array.from(selectedLandScenarios),
        )
      : [];

  const activePhysicsSummary = [
    st.physicsFlags.flexBending3D ? tr('Flex 3D', '3D flex') : null,
    st.physicsFlags.slosh3D ? tr('Ballottement', 'Slosh') : null,
    st.physicsFlags.distributedAeroFlex ? tr('Aéro D1', 'Aero D1') : null,
    st.physicsFlags.cgCpMigration ? 'CG/CP(M)' : null,
    st.physicsFlags.emaActuator5thOrder ? tr('EMA 5e', 'EMA 5th') : null,
    st.physicsFlags.imuModalSlope ? tr('IMU modal', 'Modal IMU') : null,
    st.physicsFlags.windAndDryden ? tr('Vent & Jet-Stream', 'Wind & Jet stream') : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const subStepperHtml = `
    <div style="display:flex; gap:0.35rem; flex-wrap:wrap; margin-top:0.75rem; padding-top:0.65rem; border-top:1px solid var(--border);">
      ${PED_STEPS.map(
        (ps) => `
          <button data-ped-step="${ps.id}" class="${pedStep === ps.id ? 'primary' : ''}" title="${ps.title}"
            style="font-size:0.77rem; padding:0.36rem 0.68rem; ${pedStep > ps.id ? 'border-color:rgba(52,211,153,0.45); color:#a7f3d0;' : ''}">
            ${ps.short}
          </button>`,
      ).join('')}
    </div>
  `;

  let bodyHtml = '';
  if (pedStep === 1) {
    bodyHtml = renderStep1ActuatorsHtml({
      vehicle: veh.spec,
      shortName: veh.shortName,
      isF9,
      regTab,
    });
  } else if (pedStep === 2) {
    bodyHtml = `<div id="ped-step2-mixer-host"></div>`;
  } else if (pedStep === 3) {
    bodyHtml = renderStep3PilotageHtml(st, veh.shortName, ascSummary, landEvals);
  } else if (pedStep === 4) {
    const f1Hz = ascSummary ? ascSummary.flexParams.freqModesHz[0] : isF9 ? 2.15 : 3.6;
    bodyHtml = `
      ${renderTuningMethodsHtml(regTab)}
      ${renderStep4TuningGuideHtml({
        regTab,
        ascSummary,
        delayBaseMs: st.ascentParams.calcDelayMs ?? 15,
        f1Hz,
        shortName: veh.shortName,
      })}
      ${
        regTab === 'ascent' && ascSummary
          ? `
        <details class="panel" open style="margin-bottom:0.9rem;">
          <summary style="cursor:pointer; font-weight:700; font-size:0.84rem; color:#7dd3fc;">
            📈 ${tr('Analyse fréquentielle avancée (Nichols ±6 dB/±30°, Bode &amp; Pôles 17 états — niveau physicien)', 'Advanced frequency analysis (Nichols ±6 dB/±30°, Bode &amp; 17-state poles — physicist level)')}
          </summary>
          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(290px, 1fr)); gap:0.7rem; margin-top:0.75rem;">
            <div class="card" style="padding:0.65rem;">
              <h4 style="margin:0 0 0.3rem 0; font-size:0.8rem;">${tr('Black-Nichols · Gabarit lanceur ±6 dB / ±30°', 'Black-Nichols · Launcher template ±6 dB / ±30°')}</h4>
              <div class="muted" style="font-size:0.7rem; margin-bottom:0.35rem;">${tr('La courbe cyan L(jω) doit contourner la zone rouge autour de (−180°, 0 dB).', 'The cyan curve L(jω) must stay clear of the red zone around (−180°, 0 dB).')}</div>
              <canvas id="c-nichols" class="plot" width="420" height="215"></canvas>
            </div>
            <div class="card" style="padding:0.65rem;">
              <h4 style="margin:0 0 0.3rem 0; font-size:0.8rem;">${tr(`Plan complexe (pôles 17 états · f₁=${f1Hz.toFixed(2)} Hz)`, `Complex plane (17-state poles · f₁=${f1Hz.toFixed(2)} Hz)`)}</h4>
              <div class="muted" style="font-size:0.7rem; margin-bottom:0.35rem;">${tr('Tous les pôles doivent rester à gauche (Re &lt; 0) pour garantir l’amortissement.', 'All poles must stay in the left half-plane (Re &lt; 0) to guarantee damping.')}</div>
              <canvas id="c-poles" class="plot" width="420" height="215"></canvas>
            </div>
            <div class="card" style="padding:0.65rem;">
              <h4 style="margin:0 0 0.3rem 0; font-size:0.8rem;">${tr(`Bode boucle ouverte (D1=${st.physicsFlags.distributedAeroFlex ? 'ON' : 'OFF'})`, `Open-loop Bode (D1=${st.physicsFlags.distributedAeroFlex ? 'ON' : 'OFF'})`)}</h4>
              <div class="muted" style="font-size:0.7rem; margin-bottom:0.35rem;">${tr(`Ligne dorée : fréquence du filtre Notch f₀ = ${st.ascentParams.notchF0Hz.toFixed(2)} Hz.`, `Gold line: notch filter frequency f₀ = ${st.ascentParams.notchF0Hz.toFixed(2)} Hz.`)}</div>
              <canvas id="c-bode" class="plot" width="420" height="215"></canvas>
            </div>
          </div>
        </details>
      `
          : ''
      }
    `;
  } else if (pedStep === 5) {
    bodyHtml =
      regTab === 'ascent' && ascSummary
        ? renderAscentTabHtml(st, veh.shortName, ascSets, schedule, ascSummary)
        : renderLandingTabHtml(st, landSets, landEvals);
  } else {
    bodyHtml = renderStep6ChoiceHtml(st, veh.shortName, regTab, ascSummary, landEvals);
  }

  const prevPed = PED_STEPS.find((p) => p.id === pedStep - 1);
  const nextPed = PED_STEPS.find((p) => p.id === pedStep + 1);
  const pedNavFooterHtml = `
    <div class="panel" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.5rem; margin-top:0.85rem;">
      <div>
        ${
          prevPed
            ? `<button id="ped-btn-prev">← ${prevPed.short}</button>`
            : `<span class="muted" style="font-size:0.76rem;">${tr('Étape ①/⑥ — Comprendre avant de régler', 'Step ①/⑥ — Understand before tuning')}</span>`
        }
      </div>
      <div style="display:flex; gap:0.5rem; align-items:center;">
        ${
          nextPed
            ? `<button id="ped-btn-next" class="primary">${tr(`Suivant : ${nextPed.short} →`, `Next: ${nextPed.short} →`)}</button>`
            : `<button id="ped-btn-goto-sim" class="primary" style="background:rgba(52,211,153,0.22); border-color:#34d399; color:#a7f3d0;">🚀 ${tr('Tester ce réglage en simulation 3D (2d) →', 'Test this setting in 3D simulation (2d) →')}</button>`
        }
      </div>
    </div>
  `;

  root.innerHTML = `
    <div class="panel" style="margin-bottom: 0.9rem;">
      ${
        st.transposedNotice
          ? `<div style="margin-bottom:0.6rem; padding:0.48rem 0.7rem; border-radius:6px; border:1px solid rgba(251,191,36,0.45); background:rgba(251,191,36,0.1); color:#fde68a; font-size:0.79rem;">↪ ${st.transposedNotice}</div>`
          : ''
      }
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.6rem;">
        <div>
          <h2 style="margin:0;">${tr('2c. Pilotage, Régulateurs &amp; Batch — Parcours didactique ① → ⑥', '2c. Guidance, Regulators &amp; Batch — Teaching path ① → ⑥')}</h2>
          <div class="muted" style="font-size:0.79rem;">
            ${tr('Véhicule 2a :', 'Vehicle 2a:')} <strong style="color:var(--text);">${veh.shortName}</strong> · ${tr('Physiques 2b actives :', 'Active 2b physics:')} <span style="color:var(--accent);">${activePhysicsSummary || tr('Corps rigide pur', 'Pure rigid body')}</span>
          </div>
        </div>
        <div style="display:flex; gap:0.4rem; align-items:center; flex-wrap:wrap;">
          <button id="tab-reg-ascent" class="${regTab === 'ascent' ? 'primary' : ''}">${tr(`Décollage / Ascension (${ascSets.length})`, `Liftoff / Ascent (${ascSets.length})`)}</button>
          <button id="tab-reg-landing" class="${regTab === 'landing' ? 'primary' : ''}" ${!veh.supportsReturn ? 'disabled' : ''}>
            ${tr(`Retour sur Terre (${landSets.length})`, `Return to Earth (${landSets.length})`)}${!veh.supportsReturn ? ' — N/A' : ''}
          </button>
        </div>
      </div>
      ${subStepperHtml}
      ${
        lastBatchBanner
          ? `<div style="margin-top:0.6rem; padding:0.45rem 0.65rem; border-radius:6px; border:1px solid rgba(52,211,153,0.45); background:rgba(52,211,153,0.12); color:#a7f3d0; font-size:0.78rem;">${lastBatchBanner}</div>`
          : ''
      }
    </div>

    ${bodyHtml}
    ${pedNavFooterHtml}
  `;

  // Montage du sélecteur multi-vues Étape ① ou de l'animateur Mixeur 60 fps Étape ②
  if (pedStep === 1) {
    mountStep1ViewSwitcher(root);
  } else if (pedStep === 2) {
    const mixerHost = root.querySelector<HTMLElement>('#ped-step2-mixer-host');
    if (mixerHost) {
      activeMixerDispose = mountStep2MixerAnimator(mixerHost, {
        vehicle: veh.spec,
        shortName: veh.shortName,
        isF9,
      });
    }
  }

  if (regTab === 'ascent' && ascSummary) {
    const pCanvas = root.querySelector<HTMLCanvasElement>('#c-poles');
    const bCanvas = root.querySelector<HTMLCanvasElement>('#c-bode');
    const nCanvas = root.querySelector<HTMLCanvasElement>('#c-nichols');
    if (pCanvas) drawPoles(pCanvas, ascSummary.spectrum);
    if (bCanvas) drawBode(bCanvas, ascSummary.spectrum, st.ascentParams.notchF0Hz);
    if (nCanvas) drawNichols(nCanvas, ascSummary.spectrum, ascSummary.flexParams.freqModesHz[0]);
  }

  // Navigation stepper pédagogique ① → ⑥
  root.querySelectorAll<HTMLButtonElement>('button[data-ped-step]').forEach((b) => {
    b.addEventListener('click', () => {
      pedStep = Number(b.dataset.pedStep) as PedSubStep;
      onChange();
    });
  });
  root.querySelector('#ped-btn-prev')?.addEventListener('click', () => {
    if (pedStep > 1) {
      pedStep = (pedStep - 1) as PedSubStep;
      onChange();
    }
  });
  root.querySelector('#ped-btn-next')?.addEventListener('click', () => {
    if (pedStep < 6) {
      pedStep = (pedStep + 1) as PedSubStep;
      onChange();
    }
  });
  root.querySelector('#ped-btn-goto-sim')?.addEventListener('click', () => {
    onGoToSim?.();
  });
  root.querySelector('#btn-toggle-eq-mode')?.addEventListener('click', () => {
    showEquationsMode = !showEquationsMode;
    onChange();
  });

  // Onglets Décollage / Retour
  root.querySelector('#tab-reg-ascent')?.addEventListener('click', () => {
    regTab = 'ascent';
    onChange();
  });
  root.querySelector('#tab-reg-landing')?.addEventListener('click', () => {
    regTab = 'landing';
    onChange();
  });

  // Clics sur les blocs Simulink SVG & états Stateflow SVG
  root.querySelectorAll<SVGGElement>('[data-simulink-block]').forEach((el) => {
    el.addEventListener('click', () => {
      const id = el.dataset.simulinkBlock!;
      if (regTab === 'ascent') selectedAscBlock = id as AscentSimulinkBlockId;
      else selectedLandBlock = id as LandingSimulinkBlockId;
      onChange();
    });
  });
  root.querySelectorAll<SVGGElement>('[data-sf-state]').forEach((el) => {
    el.addEventListener('click', () => {
      selectedStateflow = el.dataset.sfState as FlightStateflowId;
      onChange();
    });
  });

  // Bascule d'architecture PID Classique <-> Réseau de Neurones (MLP)
  root.querySelector('#btn-arch-pid')?.addEventListener('click', () => {
    st.ascentParams = {
      ...st.ascentParams,
      controlArchitecture: st.ascentParams.gainScheduleEnabled ? 'pid_scheduled_notch' : 'pd_notch',
    };
    st.ascentDirty = true;
    onChange();
  });
  root.querySelector('#btn-arch-mlp')?.addEventListener('click', () => {
    const mlp = resolveAscentMlpSpec(st.ascentParams.neuralMlp, {
      kp: st.ascentParams.kp,
      kd: st.ascentParams.kd,
      ki: st.ascentParams.ki ?? 0.08,
      betaMaxDeg: st.ascentParams.betaMaxDeg,
      notchF0Hz: st.ascentParams.notchF0Hz,
      notchZetaNum: st.ascentParams.notchZetaNum,
      notchZetaDen: st.ascentParams.notchZetaDen,
      throttleMin: st.ascentParams.throttleMin,
      qBucketStartPa: st.ascentParams.qBucketStartPa,
      qLimitPa: st.ascentParams.qLimitPa,
    });
    st.ascentParams = {
      ...st.ascentParams,
      controlArchitecture: 'neural_mlp',
      stateflowEnabled: true,
      neuralMlp: mlp,
    };
    st.ascentDirty = true;
    onChange();
  });
  root.querySelector<HTMLInputElement>('#sl-stateflow-on')?.addEventListener('change', (ev) => {
    st.ascentParams = {
      ...st.ascentParams,
      stateflowEnabled: (ev.target as HTMLInputElement).checked,
    };
    st.ascentDirty = true;
    onChange();
  });

  // Persister l'état ouvert/fermé des accordéons de scénarios
  root.querySelectorAll<HTMLDetailsElement>('details.scen-acc').forEach((det) => {
    det.addEventListener('toggle', () => {
      const id = det.dataset.scenId;
      if (!id) return;
      if (det.open) openAccordions.add(id);
      else openAccordions.delete(id);
    });
  });

  // Cases à cocher de sélection de scénarios (sans replier l'accordéon)
  root.querySelectorAll<HTMLInputElement>('input[data-scen-check]').forEach((cb) => {
    cb.addEventListener('click', (ev) => ev.stopPropagation());
    cb.addEventListener('change', () => {
      const id = cb.dataset.scenCheck!;
      const set = regTab === 'ascent' ? selectedAscScenarios : selectedLandScenarios;
      if (cb.checked) set.add(id);
      else if (set.size > 1) set.delete(id);
      else cb.checked = true; // au moins 1 scénario actif
      onChange();
    });
  });

  root.querySelector('#btn-scen-all')?.addEventListener('click', () => {
    const list = regTab === 'ascent' ? ASCENT_CALIBRATION_SCENARIOS : LANDING_CALIBRATION_SCENARIOS;
    const set = regTab === 'ascent' ? selectedAscScenarios : selectedLandScenarios;
    list.forEach((s) => set.add(s.id));
    onChange();
  });
  root.querySelector('#btn-scen-def')?.addEventListener('click', () => {
    const list = regTab === 'ascent' ? ASCENT_CALIBRATION_SCENARIOS : LANDING_CALIBRATION_SCENARIOS;
    const set = regTab === 'ascent' ? selectedAscScenarios : selectedLandScenarios;
    set.clear();
    list.filter((s) => s.defaultSelected).forEach((s) => set.add(s.id));
    onChange();
  });

  // Chargement d'un jeu de paramètres sauvegardé
  root.querySelectorAll<HTMLButtonElement>('button[data-load-asc]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const n = st.artifacts.find((a) => a.id === btn.dataset.loadAsc);
      if (n?.params?.domain === 'ascent') {
        st.activeAscentParamId = n.id;
        st.ascentParams = { ...n.params, distributedAeroFlex: st.physicsFlags.distributedAeroFlex };
        st.ascentDirty = false;
        onChange();
      }
    });
  });
  root.querySelectorAll<HTMLButtonElement>('button[data-load-land]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const n = st.artifacts.find((a) => a.id === btn.dataset.loadLand);
      if (n?.params?.domain === 'landing') {
        st.activeLandingParamId = n.id;
        st.landingParams = { ...n.params };
        st.landingDirty = false;
        onChange();
      }
    });
  });

  // Sliders inspecteur Décollage
  const bindAscSlider = (sel: string, apply: (el: HTMLInputElement) => void) => {
    const el = root.querySelector<HTMLInputElement>(sel);
    if (!el) return;
    el.addEventListener('input', () => {
      apply(el);
      st.ascentDirty = true;
      onChange();
    });
  };
  bindAscSlider('#sl-kp', (el) => {
    st.ascentParams = { ...st.ascentParams, kp: Number(el.value) };
  });
  bindAscSlider('#sl-kd', (el) => {
    st.ascentParams = { ...st.ascentParams, kd: Number(el.value) };
  });
  bindAscSlider('#sl-ki', (el) => {
    st.ascentParams = { ...st.ascentParams, ki: Number(el.value) };
  });
  bindAscSlider('#sl-f0', (el) => {
    st.ascentParams = { ...st.ascentParams, notchF0Hz: Number(el.value) };
  });
  bindAscSlider('#sl-zn', (el) => {
    st.ascentParams = { ...st.ascentParams, notchZetaNum: Number(el.value) };
  });
  bindAscSlider('#sl-zd', (el) => {
    st.ascentParams = { ...st.ascentParams, notchZetaDen: Number(el.value) };
  });
  bindAscSlider('#sl-delay', (el) => {
    st.ascentParams = { ...st.ascentParams, calcDelayMs: Number(el.value) };
  });
  bindAscSlider('#sl-bmax', (el) => {
    st.ascentParams = { ...st.ascentParams, betaMaxDeg: Number(el.value) };
  });
  bindAscSlider('#sl-kick', (el) => {
    st.ascentParams = { ...st.ascentParams, kickDeg: Number(el.value) };
  });
  bindAscSlider('#sl-thr', (el) => {
    st.ascentParams = { ...st.ascentParams, throttleMin: Number(el.value) / 100 };
  });

  const computeAscentDirty = () => {
    const saved = st.artifacts.find((a) => a.id === st.activeAscentParamId)?.params;
    if (!saved || saved.domain !== 'ascent') return true;
    return (
      Math.abs(st.ascentParams.kp - saved.kp) > 1e-3 ||
      Math.abs(st.ascentParams.kd - saved.kd) > 1e-3 ||
      Math.abs((st.ascentParams.ki ?? 0) - (saved.ki ?? 0)) > 1e-3 ||
      Math.abs(st.ascentParams.notchF0Hz - saved.notchF0Hz) > 1e-3 ||
      st.ascentParams.useNotch !== saved.useNotch ||
      Boolean(st.ascentParams.gainScheduleEnabled) !== Boolean(saved.gainScheduleEnabled)
    );
  };

  root.querySelector<HTMLInputElement>('#sl-notch-on')?.addEventListener('change', (ev) => {
    st.ascentParams = { ...st.ascentParams, useNotch: (ev.target as HTMLInputElement).checked };
    st.ascentDirty = computeAscentDirty();
    onChange();
  });
  root.querySelector<HTMLInputElement>('#sl-sched-on')?.addEventListener('change', (ev) => {
    const on = (ev.target as HTMLInputElement).checked;
    st.ascentParams = {
      ...st.ascentParams,
      gainScheduleEnabled: on,
      controlArchitecture:
        st.ascentParams.controlArchitecture === 'neural_mlp' ? 'neural_mlp' : on ? 'pid_scheduled_notch' : 'pd_notch',
    };
    st.ascentDirty = computeAscentDirty();
    onChange();
  });
  root.querySelector<HTMLInputElement>('#sl-auth-gs-on')?.addEventListener('change', (ev) => {
    st.ascentParams = {
      ...st.ascentParams,
      authorityGainScheduling: (ev.target as HTMLInputElement).checked,
    };
    st.ascentDirty = true;
    onChange();
  });
  root.querySelector<HTMLInputElement>('#carto-enable-top')?.addEventListener('change', (ev) => {
    const on = (ev.target as HTMLInputElement).checked;
    st.ascentParams = {
      ...st.ascentParams,
      gainScheduleEnabled: on,
      controlArchitecture:
        st.ascentParams.controlArchitecture === 'neural_mlp' ? 'neural_mlp' : on ? 'pid_scheduled_notch' : 'pd_notch',
    };
    st.ascentDirty = computeAscentDirty();
    onChange();
  });

  // Bascules rapides des drapeaux physiques 2b depuis l'inspecteur Simulink
  const bindFlag = (sel: string, key: keyof typeof st.physicsFlags) => {
    root.querySelector<HTMLInputElement>(sel)?.addEventListener('change', (ev) => {
      st.physicsFlags = { ...st.physicsFlags, [key]: (ev.target as HTMLInputElement).checked };
      st.ascentParams = { ...st.ascentParams, distributedAeroFlex: st.physicsFlags.distributedAeroFlex };
      onChange();
    });
  };
  bindFlag('#sl-flag-ema', 'emaActuator5thOrder');
  bindFlag('#sl-flag-imu', 'imuModalSlope');
  bindFlag('#sl-flag-flex', 'flexBending3D');
  bindFlag('#sl-flag-slosh', 'slosh3D');
  bindFlag('#sl-flag-d1', 'distributedAeroFlex');
  bindFlag('#sl-flag-wind', 'windAndDryden');

  // Édition de la table de cartographie (Gain Scheduling)
  root.querySelectorAll<HTMLInputElement>('input[data-sched-idx]').forEach((inp) => {
    inp.addEventListener('change', () => {
      const idx = Number(inp.dataset.schedIdx);
      const field = inp.dataset.schedField as 'kp' | 'kd' | 'ki' | 'notchF0Hz';
      const next = ensureGainSchedule(st);
      const val = Number(inp.value);
      if (Number.isFinite(val) && next[idx]) {
        next[idx] = { ...next[idx]!, [field]: val };
        st.ascentParams = { ...st.ascentParams, gainSchedule: next };
        st.ascentDirty = true;
        onChange();
      }
    });
  });

  root.querySelector('#btn-reset-carto')?.addEventListener('click', () => {
    const built = buildDefaultGainSchedule(
      st.vehicleId,
      st.ascentParams.kp,
      st.ascentParams.kd,
      st.ascentParams.ki ?? 0.08,
      st.ascentParams.notchF0Hz,
    );
    st.ascentParams = { ...st.ascentParams, gainSchedule: built };
    st.ascentDirty = true;
    onChange();
  });

  // Clic sur une cellule de la heatmap kp × kd
  root.querySelectorAll<HTMLElement>('[data-hm-kp]').forEach((cell) => {
    cell.addEventListener('click', () => {
      const kp = Number(cell.dataset.hmKp);
      const kd = Number(cell.dataset.hmKd);
      const sched = buildDefaultGainSchedule(st.vehicleId, kp, kd, st.ascentParams.ki ?? 0.08, st.ascentParams.notchF0Hz);
      st.ascentParams = { ...st.ascentParams, kp, kd, gainSchedule: sched };
      st.ascentDirty = true;
      onChange();
    });
  });

  // Sliders inspecteur Retour
  ['#c-land-law', '#c-land-corr', '#c-land-tilt', '#c-land-gate', '#c-land-lead', '#c-land-wlat'].forEach((sel) => {
    root.querySelector(sel)?.addEventListener('input', () => {
      const lawEl = root.querySelector<HTMLSelectElement>('#c-land-law');
      const corrEl = root.querySelector<HTMLInputElement>('#c-land-corr');
      const tiltEl = root.querySelector<HTMLInputElement>('#c-land-tilt');
      const gateEl = root.querySelector<HTMLInputElement>('#c-land-gate');
      const leadEl = root.querySelector<HTMLInputElement>('#c-land-lead');
      const wlatEl = root.querySelector<HTMLInputElement>('#c-land-wlat');
      st.landingParams = {
        ...st.landingParams,
        guidanceLaw: (lawEl?.value as typeof st.landingParams.guidanceLaw) ?? st.landingParams.guidanceLaw,
        corridorFrac: corrEl ? Number(corrEl.value) : st.landingParams.corridorFrac,
        maxTiltDeg: tiltEl ? Number(tiltEl.value) : st.landingParams.maxTiltDeg,
        gateAltM: gateEl ? Number(gateEl.value) : st.landingParams.gateAltM,
        lateralLeadS: leadEl ? Number(leadEl.value) : st.landingParams.lateralLeadS,
        wLat: wlatEl ? Number(wlatEl.value) : st.landingParams.wLat,
      };
      st.landingDirty = true;
      onChange();
    });
  });
  const bindRetFlag = (sel: string, key: keyof typeof st.returnPhysicsFlags) => {
    root.querySelector<HTMLInputElement>(sel)?.addEventListener('change', (ev) => {
      st.returnPhysicsFlags = { ...st.returnPhysicsFlags, [key]: (ev.target as HTMLInputElement).checked };
      onChange();
    });
  };
  bindRetFlag('#sl-rflag-mass', 'enableMassEstimator');
  bindRetFlag('#sl-rflag-gf', 'enableGridFinTransonicLoss');
  bindRetFlag('#sl-rflag-retro', 'enableRetroScreening');

  // Batch calibration Décollage multi-scénarios (PID Classique)
  root.querySelector('#btn-batch-asc')?.addEventListener('click', async () => {
    const studyNode = st.studyId ? null : await persistStudyCase(st);
    const parentId = st.studyId ?? studyNode?.id ?? st.vehicleId;
    const res = runAscentCalibrationBatch(
      veh.spec,
      st.vehicleId,
      propTable,
      st.physicsFlags,
      st.ascentParams,
      Array.from(selectedAscScenarios),
      parentId,
    );
    lastAscBatch = res;
    await saveArtifacts([res.batchNode, res.paramNode]);
    await reloadArtifactsIntoState(st);
    st.activeAscentParamId = res.paramNode.id;
    if (res.paramNode.params?.domain === 'ascent') st.ascentParams = { ...res.paramNode.params };
    st.ascentDirty = false;
    lastBatchBanner = tr(`Batch PID Décollage (${selectedAscScenarios.size} scénarios) sauvegardé : <strong>${res.batchNode.id}</strong> → <strong>${res.paramNode.id}</strong> (optimal kp=${res.bestKp}, kd=${res.bestKd} + Stateflow) · <a href="../tracabilite/index.html?focus=${encodeURIComponent(res.paramNode.id)}&lineageOnly=1">Traçabilité DAG ↗</a>`, `Liftoff PID batch (${selectedAscScenarios.size} scenarios) saved: <strong>${res.batchNode.id}</strong> → <strong>${res.paramNode.id}</strong> (optimal kp=${res.bestKp}, kd=${res.bestKd} + Stateflow) · <a href="../tracabilite/index.html?focus=${encodeURIComponent(res.paramNode.id)}&lineageOnly=1">DAG traceability ↗</a>`);
    onChange();
  });

  // Batch entraînement Réseau de Neurones MLP sur les MÊMES scénarios Décollage cochés
  root.querySelector('#btn-batch-nn-asc')?.addEventListener('click', async () => {
    lastBatchBanner = tr('🧠 Entraînement du réseau Décollage en cours (ES avec garde de vol 6-DOF, 10 à 25 s)…', '🧠 Training the Liftoff network (ES with 6-DOF flight guard, 10 to 25 s)…');
    onChange();
    await new Promise((resolve) => setTimeout(resolve, 60));
    const studyNode = st.studyId ? null : await persistStudyCase(st);
    const parentId = st.studyId ?? studyNode?.id ?? st.vehicleId;
    const res = trainAscentNeuralBatch(
      veh.spec,
      propTable,
      st.physicsFlags,
      st.ascentParams,
      Array.from(selectedAscScenarios),
      parentId,
      st.vehicleId,
    );
    lastAscNeuralBatch = res;
    await saveArtifacts([res.batchNode, res.paramNode]);
    await reloadArtifactsIntoState(st);
    st.activeAscentParamId = res.paramNode.id;
    if (res.paramNode.params?.domain === 'ascent') st.ascentParams = { ...res.paramNode.params };
    st.ascentDirty = false;
    lastBatchBanner = tr(`🧠 Batch Réseau de Neurones MLP (${selectedAscScenarios.size} scénarios) sauvegardé : <strong>${res.batchNode.id}</strong> → <strong>${res.paramNode.id}</strong> (${res.neuralSummary.passCount}/${res.neuralSummary.totalCount}, Kp_eq=${res.comparison.neural.eqKpMaxQ}, Kd_eq=${res.comparison.neural.eqKdMaxQ}) · <a href="../tracabilite/index.html?focus=${encodeURIComponent(res.paramNode.id)}&lineageOnly=1">Traçabilité DAG ↗</a>`, `🧠 MLP Neural Network batch (${selectedAscScenarios.size} scenarios) saved: <strong>${res.batchNode.id}</strong> → <strong>${res.paramNode.id}</strong> (${res.neuralSummary.passCount}/${res.neuralSummary.totalCount}, Kp_eq=${res.comparison.neural.eqKpMaxQ}, Kd_eq=${res.comparison.neural.eqKdMaxQ}) · <a href="../tracabilite/index.html?focus=${encodeURIComponent(res.paramNode.id)}&lineageOnly=1">DAG traceability ↗</a>`);
    onChange();
  });

  // Batch entraînement Réseau de Neurones MLP sur les MÊMES scénarios Retour Barge cochés
  root.querySelector('#btn-batch-nn-land')?.addEventListener('click', async () => {
    if (!retSpec) return;
    // l'entraînement (ES 30×8 avec garde de validation) bloque l'onglet 13 à 17 s : on l'annonce et on laisse l'écran se rafraîchir avant
    lastBatchBanner = tr('🧠 Entraînement du réseau Retour Barge en cours (ES 30 générations × 8, garde de validation, 13 à 17 s)…', '🧠 Training the Drone-ship Return network (ES 30 generations × 8, validation guard, 13 to 17 s)…');
    onChange();
    await new Promise((resolve) => setTimeout(resolve, 60));
    const studyNode = st.studyId ? null : await persistStudyCase(st);
    const parentId = st.studyId ?? studyNode?.id ?? st.vehicleId;
    const res = trainLandingNeuralBatch(
      retSpec,
      st.returnPhysicsFlags,
      st.landingParams,
      Array.from(selectedLandScenarios),
      parentId,
    );
    lastLandNeuralBatch = res;
    await saveArtifacts([res.batchNode, res.paramNode]);
    await reloadArtifactsIntoState(st);
    st.activeLandingParamId = res.paramNode.id;
    if (res.paramNode.params?.domain === 'landing') st.landingParams = { ...res.paramNode.params };
    st.landingDirty = false;
    const okCount = res.neuralResults.filter((r) => r.status === 'pass').length;
    lastBatchBanner = tr(`🧠 Batch Réseau de Neurones Retour Barge (${selectedLandScenarios.size} scénarios) sauvegardé : <strong>${res.paramNode.id}</strong> (${okCount}/${res.neuralResults.length} posés) · <a href="../tracabilite/index.html?focus=${encodeURIComponent(res.paramNode.id)}&lineageOnly=1">Traçabilité DAG ↗</a>`, `🧠 Drone-ship Return Neural Network batch (${selectedLandScenarios.size} scenarios) saved: <strong>${res.paramNode.id}</strong> (${okCount}/${res.neuralResults.length} landed) · <a href="../tracabilite/index.html?focus=${encodeURIComponent(res.paramNode.id)}&lineageOnly=1">DAG traceability ↗</a>`);
    onChange();
  });

  // Sauvegarde manuelle Décollage
  root.querySelector('#btn-save-asc')?.addEventListener('click', async () => {
    if (!ascSummary) return;
    const m = ascSummary.spectrum.margins;
    const parentId = st.activeAscentParamId ?? st.studyId ?? st.vehicleId;
    const node = createLiveParamSetArtifact(
      parentId,
      st.vehicleId,
      tr(`Décollage ${veh.shortName} (kp=${st.ascentParams.kp.toFixed(2)}, kd=${st.ascentParams.kd.toFixed(2)}${st.ascentParams.gainScheduleEnabled ? ', Carto' : ''})`, `Liftoff ${veh.shortName} (kp=${st.ascentParams.kp.toFixed(2)}, kd=${st.ascentParams.kd.toFixed(2)}${st.ascentParams.gainScheduleEnabled ? ', Map' : ''})`),
      { ...st.ascentParams },
      {
        lfgmDb: Number(m.lfgmDb.toFixed(2)),
        hfgmDb: Number(m.hfgmDb.toFixed(2)),
        pmDeg: Number(m.phaseMarginDeg.toFixed(1)),
        dmMs: Number(m.delayMarginMs.toFixed(0)),
        scenariosPassed: `${ascSummary.passCount}/${ascSummary.totalCount}`,
      },
      ascSummary.passCount === ascSummary.totalCount ? 'pass' : 'warn',
    );
    await saveArtifacts([node]);
    await reloadArtifactsIntoState(st);
    st.activeAscentParamId = node.id;
    st.ascentDirty = false;
    lastBatchBanner = tr(`Réglage sauvegardé : <strong>${node.id}</strong> · <a href="../tracabilite/index.html?focus=${encodeURIComponent(node.id)}&lineageOnly=1">Traçabilité ↗</a>`, `Setting saved: <strong>${node.id}</strong> · <a href="../tracabilite/index.html?focus=${encodeURIComponent(node.id)}&lineageOnly=1">Traceability ↗</a>`);
    onChange();
  });

  // Batch calibration Retour multi-scénarios
  root.querySelector('#btn-batch-land')?.addEventListener('click', async () => {
    if (!retSpec) return;
    const studyNode = st.studyId ? null : await persistStudyCase(st);
    const parentId = st.studyId ?? studyNode?.id ?? st.vehicleId;
    const res = runLandingCalibrationBatch(
      retSpec,
      st.returnPhysicsFlags,
      st.landingParams,
      Array.from(selectedLandScenarios),
      parentId,
    );
    lastLandBatch = res;
    await saveArtifacts([res.batchNode, res.paramNode]);
    await reloadArtifactsIntoState(st);
    st.activeLandingParamId = res.paramNode.id;
    if (res.paramNode.params?.domain === 'landing') st.landingParams = { ...res.paramNode.params };
    st.landingDirty = false;
    lastBatchBanner = tr(`Batch Retour (${selectedLandScenarios.size} scénarios) sauvegardé : <strong>${res.batchNode.id}</strong> → <strong>${res.paramNode.id}</strong> (meilleure loi : ${res.bestLaw}) · <a href="../tracabilite/index.html?focus=${encodeURIComponent(res.paramNode.id)}&lineageOnly=1">Traçabilité DAG ↗</a>`, `Return batch (${selectedLandScenarios.size} scenarios) saved: <strong>${res.batchNode.id}</strong> → <strong>${res.paramNode.id}</strong> (best law: ${res.bestLaw}) · <a href="../tracabilite/index.html?focus=${encodeURIComponent(res.paramNode.id)}&lineageOnly=1">DAG traceability ↗</a>`);
    onChange();
  });

  // Sauvegarde manuelle Retour
  root.querySelector('#btn-save-land')?.addEventListener('click', async () => {
    const parentId = st.activeLandingParamId ?? st.studyId ?? st.vehicleId;
    const passCount = landEvals.filter((r) => r.status === 'pass').length;
    const node = createLiveParamSetArtifact(
      parentId,
      st.vehicleId,
      tr(`Retour ${st.landingParams.guidanceLaw} (corr=${st.landingParams.corridorFrac.toFixed(2)}, tilt=${st.landingParams.maxTiltDeg}°)`, `Return ${st.landingParams.guidanceLaw} (corr=${st.landingParams.corridorFrac.toFixed(2)}, tilt=${st.landingParams.maxTiltDeg}°)`),
      { ...st.landingParams },
      {
        guidanceLaw: st.landingParams.guidanceLaw,
        corridorFrac: st.landingParams.corridorFrac,
        maxTiltDeg: st.landingParams.maxTiltDeg,
        scenariosPassed: `${passCount}/${landEvals.length}`,
      },
      passCount === landEvals.length ? 'pass' : 'warn',
    );
    await saveArtifacts([node]);
    await reloadArtifactsIntoState(st);
    st.activeLandingParamId = node.id;
    st.landingDirty = false;
    lastBatchBanner = tr(`Réglage Retour sauvegardé : <strong>${node.id}</strong> · <a href="../tracabilite/index.html?focus=${encodeURIComponent(node.id)}&lineageOnly=1">Traçabilité ↗</a>`, `Return setting saved: <strong>${node.id}</strong> · <a href="../tracabilite/index.html?focus=${encodeURIComponent(node.id)}&lineageOnly=1">Traceability ↗</a>`);
    onChange();
  });

  return () => {
    if (activeMixerDispose) {
      activeMixerDispose();
      activeMixerDispose = null;
    }
  };
}

/** Étape ③ — Le pilotage en boucle fermée (analogie du balai, 3 pièges réels & schéma-blocs Simulink interactif). */
function renderStep3PilotageHtml(
  st: StudyWorkbenchState,
  vehicleName: string,
  ascSummary: ReturnType<typeof evaluateSelectedAscentScenarios> | null,
  landEvals: readonly ReturnType<typeof evaluateSelectedLandingScenarios>[number][],
): string {
  const isAsc = regTab === 'ascent' && ascSummary !== null;
  const f1Hz = ascSummary ? ascSummary.flexParams.freqModesHz[0] : st.vehicleId === 'veh-falcon9-b5' ? 2.15 : 3.6;

  return `
    <div class="panel" style="margin-bottom:0.9rem; border-color:rgba(56,189,248,0.35);">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:0.5rem; margin-bottom:0.65rem;">
        <div>
          <h3 style="margin:0 0 0.25rem 0;">${tr('③ Le pilotage en boucle fermée — Comment le pilote automatique garde l’équilibre', '③ Closed-loop control — How the autopilot keeps its balance')}</h3>
          <p class="muted" style="margin:0; font-size:0.81rem; max-width:820px;">
            ${tr(`Tenir une fusée droite, c’est tenir un <strong>manche à balai sur la paume de la main</strong> :
            <strong>tes yeux</strong> (capteur IMU) mesurent l’inclinaison, <strong>ton cerveau</strong> (PID) décide de la correction,
            et <strong>tes muscles</strong> (Mixeur + vérins) déplacent la poussée <strong>50 à 100 fois par seconde</strong>.`, `Keeping a rocket upright is like balancing a <strong>broomstick on the palm of your hand</strong>:
            <strong>your eyes</strong> (IMU sensor) measure the tilt, <strong>your brain</strong> (PID) decides the correction,
            and <strong>your muscles</strong> (Mixer + actuators) shift the thrust <strong>50 to 100 times per second</strong>.`)}
          </p>
        </div>
        <button id="btn-toggle-eq-mode" style="font-size:0.76rem; padding:0.32rem 0.62rem;">
          ${showEquationsMode ? tr('🎓 Passer en Vue vulgarisée', '🎓 Switch to simplified view') : tr('📐 Afficher les équations KaTeX', '📐 Show KaTeX equations')}
        </button>
      </div>

      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:0.6rem; margin-bottom:0.8rem; font-size:0.76rem;">
        <div class="card" style="padding:0.6rem; border-left:3px solid #f472b6;">
          <strong>${tr('Piège n°1 : Le balai est MOU (Flexion)', 'Trap #1: The broomstick is FLOPPY (Bending)')}</strong>
          <div class="muted" style="margin-top:0.2rem; line-height:1.38;">${tr(`La fusée vibre comme une règle en plastique (<code>f₁=${f1Hz.toFixed(2)} Hz</code>). Sans <strong>filtre Notch</strong>, le pilote pousse la vibration en rythme !`, `The rocket vibrates like a plastic ruler (<code>f₁=${f1Hz.toFixed(2)} Hz</code>). Without a <strong>notch filter</strong>, the autopilot pushes the vibration in rhythm!`)}</div>
        </div>
        <div class="card" style="padding:0.6rem; border-left:3px solid #fbbf24;">
          <strong>${tr('Piège n°2 : Les retards s’additionnent', 'Trap #2: Delays add up')}</strong>
          <div class="muted" style="margin-top:0.2rem; line-height:1.38;">${tr('Calculateur (~15 ms) + vérin électrique (<code>95 A</code> max) : réagir trop fort trop tard fait pousser à contretemps.', 'Computer (~15 ms) + electric actuator (<code>95 A</code> max): reacting too hard too late makes the thrust push out of phase.')}</div>
        </div>
        <div class="card" style="padding:0.6rem; border-left:3px solid #38bdf8;">
          <strong>${isAsc ? tr('Piège n°3 : Carburant qui ballotte', 'Trap #3: Sloshing propellant') : tr('2 boucles imbriquées au Retour !', '2 nested loops on the Return!')}</strong>
          <div class="muted" style="margin-top:0.2rem; line-height:1.38;">
            ${
              isAsc
                ? tr('Des centaines de tonnes de liquide oscillent dans les réservoirs (~0,5–1 Hz) et déplacent le centre de gravité.', 'Hundreds of tonnes of liquid oscillate in the tanks (~0.5–1 Hz) and shift the center of gravity.')
                : tr('<strong>Boucle externe (Guidage)</strong> : calcule l’angle et la poussée pour viser la barge. <strong>Boucle interne (Pilotage)</strong> : réalise cet angle via le Mixeur.', '<strong>Outer loop (Guidance)</strong>: computes the angle and thrust to target the drone ship. <strong>Inner loop (Control)</strong>: achieves this angle through the Mixer.')
            }
          </div>
        </div>
      </div>

      <div class="card" style="padding:0.7rem; margin-bottom:0.75rem; border:1px solid rgba(56,189,248,0.32); background:rgba(10,18,34,0.65);">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.4rem; margin-bottom:0.45rem;">
          <strong style="font-size:0.84rem; color:#7dd3fc;">🔀 ${tr('Automate physique Stateflow — Le régulateur dépend de l’état physique, jamais du temps t', 'Physical Stateflow automaton — The regulator depends on the physical state, never on time t')}</strong>
          <span class="badge ok">${tr('Valable en Vol Auto &amp; Vol Libre', 'Valid in Auto Flight &amp; Free Flight')}</span>
        </div>
        ${renderFlightStateflowSvg(selectedStateflow, st.vehicleId === 'veh-falcon9-b5')}
        <div style="margin-top:0.45rem; padding:0.45rem 0.65rem; border-radius:6px; background:rgba(15,23,42,0.85); border-left:3px solid ${FLIGHT_STATEFLOW_META[selectedStateflow].color}; font-size:0.76rem; display:grid; grid-template-columns:repeat(auto-fit, minmax(210px, 1fr)); gap:0.45rem;">
          <div><strong style="color:${FLIGHT_STATEFLOW_META[selectedStateflow].color};">${FLIGHT_STATEFLOW_META[selectedStateflow].shortLabel}</strong> — ${FLIGHT_STATEFLOW_META[selectedStateflow].title}</div>
          <div><span class="muted">${tr('Condition physique :', 'Physical condition:')}</span> <code>${FLIGHT_STATEFLOW_META[selectedStateflow].guardSummary}</code></div>
          <div><span class="muted">${tr('Actionneurs :', 'Actuators:')}</span> ${FLIGHT_STATEFLOW_META[selectedStateflow].activeActuators}</div>
          <div><span class="muted">${tr('Rôle régulateur :', 'Regulator role:')}</span> ${FLIGHT_STATEFLOW_META[selectedStateflow].regulatorRole}</div>
        </div>
      </div>

      <div class="muted" style="font-size:0.75rem; margin-bottom:0.45rem;">
        👇 ${tr('<strong>Clique sur n’importe quel bloc</strong> du schéma ci-dessous pour découvrir son rôle et tester son effet en direct :', '<strong>Click on any block</strong> of the diagram below to discover its role and test its effect live:')}
      </div>

      ${
        isAsc && ascSummary
          ? `
        <div class="simulink-layout">
          <div>
            ${renderAscentSimulinkSvg(st.ascentParams, st.physicsFlags, ascSummary, vehicleName, selectedAscBlock)}
            <div class="kpi-row" style="margin-top:0.7rem;">
              <div class="kpi"><div class="label">${tr('Scénarios conformes', 'Compliant scenarios')}</div><div class="val" style="color:${ascSummary.passCount === ascSummary.totalCount ? 'var(--ok)' : 'var(--warn)'}">${ascSummary.passCount} / ${ascSummary.totalCount}</div></div>
              <div class="kpi"><div class="label">${tr('Anti-décrochage (LFGM)', 'Anti-stall (LFGM)')}</div><div class="val">${ascSummary.spectrum.margins.lfgmDb.toFixed(1)} dB</div></div>
              <div class="kpi"><div class="label">${tr('Anti-vibration (HFGM)', 'Anti-vibration (HFGM)')}</div><div class="val">${ascSummary.spectrum.margins.hfgmDb.toFixed(1)} dB</div></div>
              <div class="kpi"><div class="label">${tr('Amort. / Retard', 'Damping / Delay')}</div><div class="val">${ascSummary.spectrum.margins.phaseMarginDeg.toFixed(0)}° / ${ascSummary.spectrum.margins.delayMarginMs.toFixed(0)} ms</div></div>
            </div>
          </div>
          ${renderAscentBlockInspector(st, f1Hz)}
        </div>
      `
          : `
        <div class="simulink-layout">
          <div>
            ${renderLandingSimulinkSvg(st.landingParams, st.returnPhysicsFlags, landEvals, selectedLandBlock)}
            <div class="kpi-row" style="margin-top:0.7rem;">
              <div class="kpi"><div class="label">${tr('Posés sur barge', 'Landed on drone ship')}</div><div class="val">${landEvals.filter((e) => e.status === 'pass').length} / ${landEvals.length}</div></div>
              <div class="kpi"><div class="label">${tr('Loi active', 'Active law')}</div><div class="val" style="font-size:0.84rem;">${st.landingParams.guidanceLaw}</div></div>
              <div class="kpi"><div class="label">${tr('Estimateur masse', 'Mass estimator')}</div><div class="val" style="color:${st.returnPhysicsFlags.enableMassEstimator ? 'var(--ok)' : 'var(--warn)'}">${st.returnPhysicsFlags.enableMassEstimator ? tr('ACTIF', 'ACTIVE') : 'OFF'}</div></div>
            </div>
          </div>
          ${renderLandingBlockInspector(st)}
        </div>
      `
      }
    </div>
  `;
}

function renderAscentTabHtml(
  st: StudyWorkbenchState,
  vehicleName: string,
  ascSets: ReturnType<typeof getParamSetsForStudy>,
  schedule: GainSchedulePoint[],
  summary: ReturnType<typeof evaluateSelectedAscentScenarios>,
): string {
  const m = summary.spectrum.margins;
  const f1Hz = summary.flexParams.freqModesHz[0];
  const mOk = m.stable && m.lfgmDb >= 6 && m.hfgmDb >= 6 && m.phaseMarginDeg >= 30 && m.delayMarginMs >= 100;
  const evalById = new Map(summary.results.map((r) => [r.scenarioId, r]));

  const heatmapHtml = lastAscBatch
    ? `
      <div class="panel" style="margin-top:0.9rem;">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.4rem; margin-bottom:0.5rem;">
          <h3 style="margin:0;">${tr('Cartographie de robustesse batch (kp × kd sur les scénarios cochés)', 'Batch robustness map (kp × kd over the checked scenarios)')}</h3>
          <span class="muted" style="font-size:0.75rem;">${tr('Cliquez une cellule pour appliquer ce couple (kp, kd) en direct', 'Click a cell to apply this (kp, kd) pair live')}</span>
        </div>
        <table class="heatmap-table">
          <thead>
            <tr>
              <th>kp \\ kd</th>
              ${lastAscBatch.kdGrid.map((kd) => `<th>kd = ${kd.toFixed(2)}</th>`).join('')}
            </tr>
          </thead>
          <tbody>
            ${lastAscBatch.kpGrid
              .map(
                (kp) => `
              <tr>
                <th>kp = ${kp.toFixed(2)}</th>
                ${lastAscBatch!.kdGrid
                  .map((kd) => {
                    const c = lastAscBatch!.cells.find((x) => x.kp === kp && x.kd === kd)!;
                    const bg = !c.stable
                      ? 'rgba(248, 113, 113, 0.25)'
                      : c.compliant
                        ? 'rgba(52, 211, 153, 0.24)'
                        : 'rgba(251, 191, 36, 0.22)';
                    const isBest = kp === lastAscBatch!.bestKp && kd === lastAscBatch!.bestKd;
                    return `<td class="heatmap-cell" data-hm-kp="${kp}" data-hm-kd="${kd}" style="background:${bg}; ${isBest ? 'outline:2px solid #38bdf8;' : ''}">
                      <div style="font-weight:700;">${!c.stable ? tr('INSTABLE', 'UNSTABLE') : c.compliant ? tr('CONFORME', 'COMPLIANT') : tr('HORS GAB.', 'OUT OF TEMPLATE')}</div>
                      <div style="font-size:0.68rem; color:var(--muted);">r=${c.minRatio.toFixed(2)} · PM=${c.pmDeg.toFixed(0)}°</div>
                    </td>`;
                  })
                  .join('')}
              </tr>`,
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `
    : '';

  const isNeural = st.ascentParams.controlArchitecture === 'neural_mlp';
  const neuralCompareHtml = lastAscNeuralBatch
    ? `
      <div class="panel" style="margin-top:0.9rem; border-color:rgba(192,132,252,0.45);">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.4rem; margin-bottom:0.55rem;">
          <h3 style="margin:0; color:#e9d5ff;">🧠 ${tr(`Comparatif face-à-face : PID classique vs réseau de neurones (MLP ${ASCENT_MLP_ARCH})`, `Head-to-head comparison: classic PID vs neural network (MLP ${ASCENT_MLP_ARCH})`)}</h3>
          <span class="badge ok">${tr(`${lastAscNeuralBatch.trainedMlp.weights.length} poids · graine ${lastAscNeuralBatch.trainedMlp.trainedSeed}`, `${lastAscNeuralBatch.trainedMlp.weights.length} weights · seed ${lastAscNeuralBatch.trainedMlp.trainedSeed}`)}</span>
        </div>
        <div class="grid-2" style="align-items:start;">
          <div>${renderNeuralLearningSvg(lastAscNeuralBatch.history, tr(`Apprentissage MLP — ${vehicleName} (${lastAscNeuralBatch.neuralSummary.totalCount} scénarios)`, `MLP learning — ${vehicleName} (${lastAscNeuralBatch.neuralSummary.totalCount} scenarios)`))}</div>
          <table class="heatmap-table" style="font-size:0.74rem;">
            <thead>
              <tr><th>${tr('Critère (mêmes scénarios)', 'Criterion (same scenarios)')}</th><th>⚙️ ${tr('PID Classique', 'Classic PID')}</th><th>🧠 ${tr('Réseau MLP', 'MLP network')}</th></tr>
            </thead>
            <tbody>
              <tr><td><strong>${tr('Scénarios conformes', 'Compliant scenarios')}</strong></td><td>${lastAscNeuralBatch.comparison.pid.passCount} / ${lastAscNeuralBatch.comparison.pid.totalCount}</td><td style="color:#c084fc; font-weight:700;">${lastAscNeuralBatch.comparison.neural.passCount} / ${lastAscNeuralBatch.comparison.neural.totalCount}</td></tr>
              <tr><td><strong>${tr('Score Minimax r', 'Minimax score r')}</strong></td><td>${lastAscNeuralBatch.comparison.pid.worstRatio.toFixed(2)}</td><td style="color:#34d399; font-weight:700;">${lastAscNeuralBatch.comparison.neural.worstRatio.toFixed(2)}</td></tr>
              <tr><td><strong>LFGM / HFGM [dB]</strong></td><td>${lastAscNeuralBatch.comparison.pid.lfgmDb.toFixed(1)} / ${lastAscNeuralBatch.comparison.pid.hfgmDb.toFixed(1)}</td><td>${lastAscNeuralBatch.comparison.neural.lfgmDb.toFixed(1)} / ${lastAscNeuralBatch.comparison.neural.hfgmDb.toFixed(1)}</td></tr>
              <tr><td><strong>PM [°] / DM [ms]</strong></td><td>${lastAscNeuralBatch.comparison.pid.pmDeg.toFixed(0)}° / ${lastAscNeuralBatch.comparison.pid.dmMs.toFixed(0)} ms</td><td>${lastAscNeuralBatch.comparison.neural.pmDeg.toFixed(0)}° / ${lastAscNeuralBatch.comparison.neural.dmMs.toFixed(0)} ms</td></tr>
              <tr><td><strong>${tr('Gains équiv. Max-Q', 'Max-Q equiv. gains')}</strong></td><td>Kp=${st.ascentParams.kp.toFixed(2)} · Kd=${st.ascentParams.kd.toFixed(2)}</td><td>Kp_eq=${lastAscNeuralBatch.comparison.neural.eqKpMaxQ} · Kd_eq=${lastAscNeuralBatch.comparison.neural.eqKdMaxQ}</td></tr>
            </tbody>
          </table>
        </div>
        <p class="muted" style="margin:0.55rem 0 0 0; font-size:0.74rem; line-height:1.42;">${tr('⚠️ Le réseau est évalué ici sur les scénarios mêmes qui ont servi à l’entraîner (pas de jeu de test séparé) : un score égal ou meilleur ne montre pas qu’il généralise à d’autres conditions de vol.', '⚠️ The network is evaluated here on the very scenarios used to train it (no separate test set): an equal or better score does not show that it generalises to other flight conditions.')}</p>
      </div>
    `
    : '';

  return `
    <!-- 1. En-tête Atelier Tuning + Sélecteur PID vs Réseau de Neurones + Sliders rapides -->
    <div class="panel" style="margin-bottom:0.9rem; border-color:${isNeural ? 'rgba(192,132,252,0.5)' : 'rgba(52,211,153,0.38)'};">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:0.5rem; margin-bottom:0.65rem;">
        <div>
          <h3 style="margin:0 0 0.2rem 0;">${tr(`⑤ Atelier Tuning &amp; Campagne Batch — ${vehicleName} (Décollage)`, `⑤ Tuning Workshop &amp; Batch Campaign — ${vehicleName} (Liftoff)`)}</h3>
          <p class="muted" style="margin:0; font-size:0.79rem;">
            ${tr('Choisis ton architecture (<strong>PID Classique</strong> ou <strong>Réseau de Neurones MLP</strong>) couplée au <strong>Stateflow physique</strong>, puis calibre sur <strong>les mêmes scénarios cochés</strong>.', 'Choose your architecture (<strong>Classic PID</strong> or <strong>MLP Neural Network</strong>) coupled with the <strong>physical Stateflow</strong>, then calibrate on <strong>the same checked scenarios</strong>.')}
          </p>
        </div>
        <div class="kpi-row" style="margin:0;">
          <div class="kpi" style="padding:0.35rem 0.65rem;"><div class="label">${tr('Architecture', 'Architecture')}</div><div class="val" style="font-size:0.9rem; color:${isNeural ? '#c084fc' : '#38bdf8'}">${isNeural ? `🧠 MLP ${ASCENT_MLP_ARCH}` : '⚙️ PID Stateflow'}</div></div>
          <div class="kpi" style="padding:0.35rem 0.65rem;"><div class="label">${tr('Scénarios OK', 'Scenarios OK')}</div><div class="val" style="font-size:1rem; color:${summary.passCount === summary.totalCount ? 'var(--ok)' : 'var(--warn)'}">${summary.passCount} / ${summary.totalCount}</div></div>
          <div class="kpi" style="padding:0.35rem 0.65rem;"><div class="label">${tr('Stabilité', 'Stability')}</div><div class="val" style="font-size:1rem; color:${!m.stable ? 'var(--err)' : mOk ? 'var(--ok)' : 'var(--warn)'}">${!m.stable ? tr('INSTABLE', 'UNSTABLE') : mOk ? tr('4 FEUX VERTS', '4 GREEN LIGHTS') : tr('À AJUSTER', 'TO ADJUST')}</div></div>
        </div>
      </div>

      <div style="display:flex; gap:0.45rem; flex-wrap:wrap; align-items:center; margin-bottom:0.65rem; padding:0.48rem 0.65rem; border-radius:8px; background:rgba(15,23,42,0.72); border:1px solid var(--border);">
        <span class="muted" style="font-size:0.75rem; font-weight:700;">${tr('Type de régulateur :', 'Regulator type:')}</span>
        <button id="btn-arch-pid" class="${!isNeural ? 'primary' : ''}" style="font-size:0.77rem;">⚙️ ${tr('PID Classique + Stateflow', 'Classic PID + Stateflow')}</button>
        <button id="btn-arch-mlp" class="${isNeural ? 'primary' : ''}" style="font-size:0.77rem; ${isNeural ? 'background:rgba(192,132,252,0.22); border-color:#c084fc; color:#f3e8ff;' : ''}">🧠 ${tr('Réseau de Neurones (MLP) + Stateflow', 'Neural Network (MLP) + Stateflow')}</button>
        ${
          isNeural
            ? `<span class="muted" style="font-size:0.73rem;">${tr(`Entrées : <code>[e, ω, ∫e, e₋₁, e₋₂, ω₋₁, ω₋₂, u₋₁, u₋₂, q, M, ln μ_c, État Stateflow]</code> · sorties <code>[β tuyère, poussée]</code> · ${st.ascentParams.neuralMlp?.weights.length ?? ASCENT_MLP_WEIGHTS} poids · remplace PID + Notch + cartographie + μ_c + creux Max-Q · zéro temps <code>t</code>`, `Inputs: <code>[e, ω, ∫e, e₋₁, e₋₂, ω₋₁, ω₋₂, u₋₁, u₋₂, q, M, ln μ_c, Stateflow state]</code> · outputs <code>[nozzle β, thrust]</code> · ${st.ascentParams.neuralMlp?.weights.length ?? ASCENT_MLP_WEIGHTS} weights · replaces PID + Notch + scheduling map + μ_c + Max-Q bucket · zero time <code>t</code>`)}</span>`
            : `<span class="muted" style="font-size:0.73rem;">${tr('Gains pilotés par l’état Stateflow + autorité physique <code>μ_c(t)</code>', 'Gains driven by the Stateflow state + physical authority <code>μ_c(t)</code>')}</span>`
        }
      </div>

      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(185px, 1fr)); gap:0.65rem;">
        <div class="control-group"><label><span>${tr(`K_p (raideur ressort${isNeural ? ' / init MLP' : ''})`, `K_p (spring stiffness${isNeural ? ' / MLP init' : ''})`)}</span><strong>${st.ascentParams.kp.toFixed(2)}</strong></label>
          <input id="sl-kp" type="range" min="${st.vehicleId === 'veh-falcon9-b5' ? 1.5 : 0.45}" max="${st.vehicleId === 'veh-falcon9-b5' ? 8.0 : 2.2}" step="0.05" value="${st.ascentParams.kp}" /></div>
        <div class="control-group"><label><span>${tr(`K_d (amortisseur${isNeural ? ' / init MLP' : ''})`, `K_d (damper${isNeural ? ' / MLP init' : ''})`)}</span><strong>${st.ascentParams.kd.toFixed(2)}</strong></label>
          <input id="sl-kd" type="range" min="${st.vehicleId === 'veh-falcon9-b5' ? 1.0 : 0.3}" max="${st.vehicleId === 'veh-falcon9-b5' ? 6.5 : 1.6}" step="0.05" value="${st.ascentParams.kd}" /></div>
        <div class="control-group"><label><span>${tr('K_i (anti-dérive tour)', 'K_i (tower anti-drift)')}</span><strong>${(st.ascentParams.ki ?? 0.08).toFixed(2)}</strong></label>
          <input id="sl-ki" type="range" min="0" max="0.5" step="0.01" value="${st.ascentParams.ki ?? 0.08}" /></div>
        <div class="control-group"><label><span>Notch f₀ (f₁=${f1Hz.toFixed(2)} Hz)</span><strong>${st.ascentParams.notchF0Hz.toFixed(2)} Hz</strong></label>
          <input id="sl-f0" type="range" min="1.2" max="5.0" step="0.05" value="${st.ascentParams.notchF0Hz}" /></div>
      </div>
      <div style="display:flex; gap:1rem; flex-wrap:wrap; margin-top:0.35rem; font-size:0.78rem;">
        <label style="display:flex; gap:0.35rem; align-items:center;"><input id="sl-notch-on" type="checkbox" ${st.ascentParams.useNotch ? 'checked' : ''} /> ${tr('Filtre anti-vibration (Notch)', 'Anti-vibration filter (Notch)')}</label>
        <label style="display:flex; gap:0.35rem; align-items:center;"><input id="sl-stateflow-on" type="checkbox" ${st.ascentParams.stateflowEnabled !== false ? 'checked' : ''} /> ${tr('Automate physique Stateflow (zéro t)', 'Physical Stateflow automaton (zero t)')}</label>
        <label style="display:flex; gap:0.35rem; align-items:center;"><input id="sl-sched-on" type="checkbox" ${st.ascentParams.gainScheduleEnabled ? 'checked' : ''} /> ${tr('Cartographie 4 états Stateflow', '4-state Stateflow scheduling map')}</label>
        <label style="display:flex; gap:0.35rem; align-items:center;"><input id="sl-auth-gs-on" type="checkbox" ${st.ascentParams.authorityGainScheduling !== false ? 'checked' : ''} /> ${tr('Adaptation physique par autorité μ_c(t)', 'Physical adaptation by authority μ_c(t)')}</label>
      </div>
    </div>

    <!-- 2. Cartographie (Gain Scheduling) -->
    <div class="panel" style="margin-bottom:0.9rem;">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.5rem; margin-bottom:0.65rem;">
        <div>
          <h3 style="margin:0;">${tr('Cartographie des gains (Gain Scheduling — 4 points de vol)', 'Gain map (Gain Scheduling — 4 flight points)')}</h3>
          <div class="muted" style="font-size:0.76rem;">${tr('Fait évoluer Kp, Kd, Ki et la fréquence du filtre Notch du pas de tir jusqu’à la fin de combustion.', 'Varies Kp, Kd, Ki and the notch filter frequency from the launch pad to burnout.')}</div>
        </div>
        <div style="display:flex; gap:0.5rem; align-items:center;">
          <label style="font-size:0.79rem; display:flex; gap:0.35rem; align-items:center;">
            <input id="carto-enable-top" type="checkbox" ${st.ascentParams.gainScheduleEnabled ? 'checked' : ''} /> ${tr('Activer cartographie', 'Enable scheduling map')}
          </label>
          <button id="btn-reset-carto" style="font-size:0.75rem; padding:0.25rem 0.55rem;">${tr('Recalculer depuis Kp/Kd', 'Recompute from Kp/Kd')}</button>
        </div>
      </div>
      <div class="carto-layout">
        <div>${renderGainScheduleSvg(schedule, Boolean(st.ascentParams.gainScheduleEnabled))}</div>
        <table class="carto-table">
          <thead>
            <tr><th>${tr('Phase de vol', 'Flight phase')}</th><th>q_dyn</th><th>Kp</th><th>Kd</th><th>Ki</th><th>f₀ [Hz]</th></tr>
          </thead>
          <tbody>
            ${schedule
              .map(
                (pt, i) => `
              <tr>
                <td><strong>${pt.phase}</strong></td>
                <td class="muted">${pt.qDynKpa} kPa</td>
                <td><input type="number" step="0.05" value="${pt.kp}" data-sched-idx="${i}" data-sched-field="kp" /></td>
                <td><input type="number" step="0.05" value="${pt.kd}" data-sched-idx="${i}" data-sched-field="kd" /></td>
                <td><input type="number" step="0.01" value="${pt.ki}" data-sched-idx="${i}" data-sched-field="ki" /></td>
                <td><input type="number" step="0.05" value="${pt.notchF0Hz}" data-sched-idx="${i}" data-sched-field="notchF0Hz" /></td>
              </tr>`,
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>

    <!-- 3. Scénarios de calibration en accordéons + Chronogrammes -->
    <div class="panel" style="margin-bottom:0.9rem;">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.5rem; margin-bottom:0.65rem;">
        <div>
          <h3 style="margin:0;">${tr(`Scénarios de calibration Décollage (${selectedAscScenarios.size}/${ASCENT_CALIBRATION_SCENARIOS.length} cochés)`, `Liftoff calibration scenarios (${selectedAscScenarios.size}/${ASCENT_CALIBRATION_SCENARIOS.length} checked)`)}</h3>
          <div class="muted" style="font-size:0.76rem;">${tr('Cochez les scénarios à inclure dans la calibration batch et dépliez chaque accordéon pour inspecter le chronogramme et le verdict.', 'Check the scenarios to include in the batch calibration and expand each accordion to inspect the timeline and the verdict.')}</div>
        </div>
        <div style="display:flex; gap:0.4rem; flex-wrap:wrap;">
          <button id="btn-scen-all" style="font-size:0.75rem; padding:0.25rem 0.55rem;">${tr('Tout cocher', 'Check all')}</button>
          <button id="btn-scen-def" style="font-size:0.75rem; padding:0.25rem 0.55rem;">${tr('Sélection nominale', 'Nominal selection')}</button>
          <button id="btn-batch-asc" class="primary">${tr(`⚙️ Calibrer batch PID (${selectedAscScenarios.size})`, `⚙️ Calibrate PID batch (${selectedAscScenarios.size})`)}</button>
          <button id="btn-batch-nn-asc" style="border-color:#c084fc; background:rgba(192,132,252,0.18); color:#f3e8ff; font-weight:600;">${tr(`🧠 Entraîner batch MLP (${selectedAscScenarios.size})`, `🧠 Train MLP batch (${selectedAscScenarios.size})`)}</button>
          <button id="btn-save-asc">${tr('Sauver ce réglage', 'Save this setting')}</button>
        </div>
      </div>
      <div class="card" style="padding:0.55rem 0.7rem; margin-bottom:0.65rem; border:1px solid rgba(56,189,248,0.3); background:rgba(56,189,248,0.06); font-size:0.75rem; line-height:1.4;">
        <strong style="color:#7dd3fc;">🤖 ${tr('Comment le Batch choisit le meilleur réglage (critère Minimax <code>r</code>) :', 'How the Batch picks the best setting (Minimax criterion <code>r</code>):')}</strong>
        <span class="muted">${tr('il teste automatiquement une grille <code>(Kp × Kd)</code> sur <strong>tous</strong> les scénarios cochés, calcule le pire ratio de marge <code>r = min(LFGM/6, HFGM/6, PM/30, DM/100)</code> et retient la case <strong>verte (<code>r ≥ 1,0</code>)</strong> qui maximise cette marge de sécurité (ex. <code>r = 1,56</code> = +56 % au-dessus du minimum sur le pire critère).', 'it automatically tests a <code>(Kp × Kd)</code> grid over <strong>all</strong> checked scenarios, computes the worst margin ratio <code>r = min(LFGM/6, HFGM/6, PM/30, DM/100)</code> and keeps the <strong>green</strong> cell (<code>r ≥ 1.0</code>) that maximizes this safety margin (e.g. <code>r = 1.56</code> = +56% above the minimum on the worst criterion).')}</span>
      </div>

      ${ASCENT_CALIBRATION_SCENARIOS.map((sc) => {
        const checked = selectedAscScenarios.has(sc.id);
        const ev = evalById.get(sc.id);
        const isOpen = openAccordions.has(sc.id);
        const badgeCls = !ev ? 'muted' : ev.status === 'pass' ? 'ok' : ev.status === 'warn' ? 'warn' : 'err';
        const badgeTxt = !ev ? tr('NON COCHÉ', 'UNCHECKED') : ev.status === 'pass' ? tr('CONFORME', 'COMPLIANT') : ev.status === 'warn' ? tr('HORS GAB.', 'OUT OF TEMPLATE') : tr('INSTABLE', 'UNSTABLE');
        return `
          <details class="scen-acc" data-scen-id="${sc.id}" ${isOpen ? 'open' : ''}>
            <summary>
              <div style="display:flex; align-items:center; gap:0.55rem; min-width:0;">
                <input type="checkbox" data-scen-check="${sc.id}" ${checked ? 'checked' : ''} title="${tr('Inclure dans la calibration', 'Include in calibration')}" />
                <span class="badge" style="font-size:0.66rem;">${sc.badge}</span>
                <strong style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${sc.title}</strong>
              </div>
              <div style="display:flex; align-items:center; gap:0.55rem; flex-shrink:0; font-family:var(--mono); font-size:0.74rem;">
                ${
                  ev
                    ? `<span class="muted">${ev.towerClearanceM !== undefined ? `${tr('Tour', 'Tower')}=${ev.towerClearanceM.toFixed(1)}m · ` : ''}|θ|=${ev.maxThetaDeg.toFixed(2)}° · |β|=${ev.maxBetaDeg.toFixed(2)}° · DM=${ev.dmMs.toFixed(0)}ms</span>`
                    : `<span class="muted">${tr('Dépliez pour voir le stimulus', 'Expand to see the stimulus')}</span>`
                }
                <span class="badge ${badgeCls}">${badgeTxt}</span>
              </div>
            </summary>
            <div class="scen-acc-body">
              <div>${renderChronogramSvg(sc)}</div>
              <div style="font-size:0.78rem;">
                <p class="muted" style="margin:0 0 0.45rem 0; line-height:1.4;">${sc.description}</p>
                ${
                  ev
                    ? `<div style="display:grid; grid-template-columns:repeat(${ev.towerClearanceM !== undefined ? 4 : 3},1fr); gap:0.35rem; font-family:var(--mono); font-size:0.72rem;">
                        ${
                          ev.towerClearanceM !== undefined
                            ? `<div class="kpi" style="padding:0.3rem 0.45rem;"><div class="label">${tr('Dégagement tour', 'Tower clearance')}</div><div style="color:${ev.towerClearanceM >= 3.0 ? 'var(--ok)' : ev.towerClearanceM >= 1.5 ? 'var(--warn)' : 'var(--err)'}">${ev.towerClearanceM.toFixed(2)} m</div></div>`
                            : ''
                        }
                        <div class="kpi" style="padding:0.3rem 0.45rem;"><div class="label">LFGM / HFGM</div><div>${ev.lfgmDb.toFixed(1)} / ${ev.hfgmDb.toFixed(1)} dB</div></div>
                        <div class="kpi" style="padding:0.3rem 0.45rem;"><div class="label">${tr('PM / DM eff.', 'PM / DM eff.')}</div><div>${ev.pmDeg.toFixed(1)}° / ${ev.dmMs.toFixed(0)} ms</div></div>
                        <div class="kpi" style="padding:0.3rem 0.45rem;"><div class="label">${tr('Pic |β| / |i_q|', 'Peak |β| / |i_q|')}</div><div style="color:${ev.saturatedGimbal || ev.saturatedCurrent ? 'var(--err)' : 'inherit'}">${ev.maxBetaDeg.toFixed(2)}° / ${ev.maxCurrentA.toFixed(0)} A</div></div>
                      </div>`
                    : `<div class="muted" style="font-size:0.75rem;">${tr('Cochez ce scénario pour l’évaluer en direct et l’inclure dans le prochain batch.', 'Check this scenario to evaluate it live and include it in the next batch.')}</div>`
                }
              </div>
            </div>
          </details>`;
      }).join('')}
      ${neuralCompareHtml}
      ${heatmapHtml}
    </div>

    <!-- 4. Réglages sauvegardés & traçabilité -->
    <div class="panel">
      <h3>${tr('Réglages Décollage sauvegardés (cliquez pour charger)', 'Saved Liftoff settings (click to load)')}</h3>
      <div style="display:grid; grid-template-columns:repeat(auto-fill, minmax(290px, 1fr)); gap:0.45rem;">
        ${ascSets
          .map(
            (p) => `
          <div style="display:flex; justify-content:space-between; align-items:center; gap:0.4rem; padding:0.42rem 0.55rem; border-radius:6px; border:1px solid ${p.id === st.activeAscentParamId ? 'var(--accent)' : 'var(--border)'}; background:var(--surface-2); font-size:0.76rem;">
            <button data-load-asc="${p.id}" style="background:none; border:none; padding:0; text-align:left; color:var(--text); flex:1;">${p.label}</button>
            <a class="trace-mini" href="../tracabilite/index.html?focus=${encodeURIComponent(p.id)}&lineageOnly=1">DAG ↗</a>
          </div>`,
          )
          .join('')}
      </div>
    </div>
  `;
}

function renderLandingTabHtml(
  st: StudyWorkbenchState,
  landSets: ReturnType<typeof getParamSetsForStudy>,
  evals: readonly ReturnType<typeof evaluateSelectedLandingScenarios>[number][],
): string {
  const passCount = evals.filter((e) => e.status === 'pass').length;
  const worstX = Math.max(0, ...evals.map((e) => Math.abs(e.xContactM)));
  const worstG = Math.max(0, ...evals.map((e) => e.maxGimbalDeg));
  const evalById = new Map(evals.map((e) => [e.scenarioId, e]));

  const batchMatrixHtml = lastLandBatch
    ? `
      <div class="panel" style="margin-top:0.9rem;">
        <h3 style="margin-top:0;">${tr(`Comparatif batch des ${lastLandBatch.byLaw.length} lois sur les scénarios cochés (gagnant : ${lastLandBatch.bestLaw})`, `Batch comparison of the ${lastLandBatch.byLaw.length} laws over the checked scenarios (winner: ${lastLandBatch.bestLaw})`)}</h3>
        <table class="heatmap-table">
          <thead>
            <tr>
              <th>${tr('Loi de guidage', 'Guidance law')}</th>
              <th>${tr('Réussite', 'Success')}</th>
              <th>${tr('Pire |x|', 'Worst |x|')}</th>
              <th>${tr('Ergols moy.', 'Avg. propellant')}</th>
            </tr>
          </thead>
          <tbody>
            ${lastLandBatch.byLaw
              .map(
                (row) => `
              <tr style="${row.law === lastLandBatch!.bestLaw ? 'background:rgba(52,211,153,0.12);' : ''}">
                <td style="text-align:left;"><strong>${row.law}</strong></td>
                <td><span class="badge ${row.passCount === row.totalCount ? 'ok' : row.passCount > 0 ? 'warn' : 'err'}">${row.passCount} / ${row.totalCount}</span></td>
                <td>${row.worstXErrM.toFixed(1)} m</td>
                <td>${(row.meanPropKg / 1000).toFixed(2)} t</td>
              </tr>`,
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `
    : '';

  return `
    <!-- 1. En-tête Atelier Tuning Retour + Sliders rapides -->
    <div class="panel" style="margin-bottom:0.9rem; border-color:rgba(52,211,153,0.38);">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:0.5rem; margin-bottom:0.65rem;">
        <div>
          <h3 style="margin:0 0 0.2rem 0;">${tr('⑤ Atelier Tuning &amp; Campagne Batch — Retour sur Terre (Barge ASDS)', '⑤ Tuning Workshop &amp; Batch Campaign — Return to Earth (ASDS drone ship)')}</h3>
          <p class="muted" style="margin:0; font-size:0.79rem;">
            ${tr('Ajuste la loi de guidage et les gardes ci-dessous <strong>ou</strong> lance le <strong>batch 4 lois</strong> qui compare automatiquement 1D vertical, ressort, convexe et réseau de neurones sur les scénarios cochés.', 'Adjust the guidance law and the guards below <strong>or</strong> run the <strong>4-law batch</strong> that automatically compares 1D vertical, spring, convex and neural network over the checked scenarios.')}
          </p>
        </div>
        <div class="kpi-row" style="margin:0;">
          <div class="kpi" style="padding:0.35rem 0.65rem;"><div class="label">${tr('Posés sur barge', 'Landed on drone ship')}</div><div class="val" style="font-size:1rem; color:${passCount === evals.length ? 'var(--ok)' : 'var(--err)'}">${passCount} / ${evals.length}</div></div>
          <div class="kpi" style="padding:0.35rem 0.65rem;"><div class="label">${tr('Pire écart |x|', 'Worst offset |x|')}</div><div class="val" style="font-size:1rem;">${worstX.toFixed(1)} m</div></div>
          <div class="kpi" style="padding:0.35rem 0.65rem;"><div class="label">${tr('Cardan pic', 'Peak gimbal')}</div><div class="val" style="font-size:1rem;">${worstG.toFixed(1)}°</div></div>
        </div>
      </div>

      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(185px, 1fr)); gap:0.65rem;">
        <div class="control-group"><label><span>${tr('Loi de guidage', 'Guidance law')}</span></label>
          <select id="c-land-law">
            <option value="convex-free-tf" ${st.landingParams.guidanceLaw === 'convex-free-tf' ? 'selected' : ''}>${tr('Convexe, temps final libre t_f*', 'Convex, free final time t_f*')}</option>
            <option value="closed-form-spring" ${st.landingParams.guidanceLaw === 'closed-form-spring' ? 'selected' : ''}>${tr('Forme fermée (ZEM/ZEV)', 'Closed form (ZEM/ZEV)')}</option>
            <option value="hoverslam-1d-vertical" ${st.landingParams.guidanceLaw === 'hoverslam-1d-vertical' ? 'selected' : ''}>${tr('Hoverslam 1D vertical', 'Vertical 1D hoverslam')}</option>
            <option value="neural-mlp" ${st.landingParams.guidanceLaw === 'neural-mlp' ? 'selected' : ''}>🧠 ${tr(`Réseau de neurones (MLP ${LANDING_MLP_ARCH})`, `Neural network (MLP ${LANDING_MLP_ARCH})`)}</option>
          </select></div>
        <div class="control-group"><label><span>${tr('Couloir d’allumage', 'Ignition corridor')}</span><strong>${st.landingParams.corridorFrac.toFixed(2)}</strong></label>
          <input id="c-land-corr" type="range" min="0.2" max="0.8" step="0.02" value="${st.landingParams.corridorFrac}" /></div>
        <div class="control-group"><label><span>${tr('Inclinaison max [°]', 'Max tilt [°]')}</span><strong>${st.landingParams.maxTiltDeg}°</strong></label>
          <input id="c-land-tilt" type="range" min="6" max="36" step="1" value="${st.landingParams.maxTiltDeg}" /></div>
        <div class="control-group"><label><span>${tr('Porte verticale [m]', 'Vertical gate [m]')}</span><strong>${st.landingParams.gateAltM} m</strong></label>
          <input id="c-land-gate" type="range" min="20" max="140" step="5" value="${st.landingParams.gateAltM}" /></div>
      </div>
    </div>

    <!-- 2. Scénarios Retour en accordéons + Chronogrammes -->
    <div class="panel" style="margin-bottom:0.9rem;">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.5rem; margin-bottom:0.65rem;">
        <div>
          <h3 style="margin:0;">${tr(`Scénarios de validation Retour sur Terre (${selectedLandScenarios.size}/${LANDING_CALIBRATION_SCENARIOS.length} cochés)`, `Return-to-Earth validation scenarios (${selectedLandScenarios.size}/${LANDING_CALIBRATION_SCENARIOS.length} checked)`)}</h3>
          <div class="muted" style="font-size:0.76rem;">${tr('Cochez les profils de retour (dont incertitude masse +10 % et retour complet 180°) pour comparer et calibrer les lois de guidage.', 'Check the return profiles (including +10% mass uncertainty and the full 180° return) to compare and calibrate the guidance laws.')}</div>
        </div>
        <div style="display:flex; gap:0.4rem; flex-wrap:wrap;">
          <button id="btn-scen-all" style="font-size:0.75rem; padding:0.25rem 0.55rem;">${tr('Tout cocher', 'Check all')}</button>
          <button id="btn-scen-def" style="font-size:0.75rem; padding:0.25rem 0.55rem;">${tr('Sélection nominale', 'Nominal selection')}</button>
          <button id="btn-batch-land" class="primary">${tr(`⚙️ Calibrer batch 4 lois (${selectedLandScenarios.size})`, `⚙️ Calibrate 4-law batch (${selectedLandScenarios.size})`)}</button>
          <button id="btn-batch-nn-land" style="border-color:#c084fc; background:rgba(192,132,252,0.18); color:#f3e8ff; font-weight:600;">${tr(`🧠 Entraîner batch MLP Barge (${selectedLandScenarios.size})`, `🧠 Train drone-ship MLP batch (${selectedLandScenarios.size})`)}</button>
          <button id="btn-save-land">${tr('Sauver ce réglage', 'Save this setting')}</button>
        </div>
      </div>

      ${LANDING_CALIBRATION_SCENARIOS.map((sc) => {
        const checked = selectedLandScenarios.has(sc.id);
        const ev = evalById.get(sc.id);
        const isOpen = openAccordions.has(sc.id);
        const badgeCls = !ev ? 'muted' : ev.status === 'pass' ? 'ok' : 'err';
        const badgeTxt = !ev ? tr('NON COCHÉ', 'UNCHECKED') : outcomeLabel(ev.outcome);
        return `
          <details class="scen-acc" data-scen-id="${sc.id}" ${isOpen ? 'open' : ''}>
            <summary>
              <div style="display:flex; align-items:center; gap:0.55rem; min-width:0;">
                <input type="checkbox" data-scen-check="${sc.id}" ${checked ? 'checked' : ''} title="${tr('Inclure dans la calibration', 'Include in calibration')}" />
                <span class="badge" style="font-size:0.66rem;">${sc.badge}</span>
                <strong style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${sc.title}</strong>
              </div>
              <div style="display:flex; align-items:center; gap:0.55rem; flex-shrink:0; font-family:var(--mono); font-size:0.74rem;">
                ${
                  ev
                    ? `<span class="muted">x=${ev.xContactM.toFixed(1)}m · v=${ev.vContactMS.toFixed(1)}m/s · δ=${ev.maxGimbalDeg.toFixed(1)}°</span>`
                    : `<span class="muted">${tr('Dépliez pour voir le profil', 'Expand to see the profile')}</span>`
                }
                <span class="badge ${badgeCls}">${badgeTxt}</span>
              </div>
            </summary>
            <div class="scen-acc-body">
              <div>${renderChronogramSvg(sc)}</div>
              <div style="font-size:0.78rem;">
                <p class="muted" style="margin:0 0 0.45rem 0; line-height:1.4;">${sc.description}</p>
                ${
                  ev
                    ? `<div style="display:grid; grid-template-columns:repeat(3,1fr); gap:0.35rem; font-family:var(--mono); font-size:0.72rem;">
                        <div class="kpi" style="padding:0.3rem 0.45rem;"><div class="label">${tr('Contact x / v', 'Contact x / v')}</div><div>${ev.xContactM.toFixed(1)}m / ${ev.vContactMS.toFixed(1)}m/s</div></div>
                        <div class="kpi" style="padding:0.3rem 0.45rem;"><div class="label">${tr('Tilt / Cardan', 'Tilt / Gimbal')}</div><div>${ev.maxTiltDeg.toFixed(1)}° / ${ev.maxGimbalDeg.toFixed(1)}°</div></div>
                        <div class="kpi" style="padding:0.3rem 0.45rem;"><div class="label">${tr('Ergols', 'Propellant')}</div><div>${(ev.propellantUsedKg / 1000).toFixed(2)} t</div></div>
                      </div>`
                    : `<div class="muted" style="font-size:0.75rem;">${tr('Cochez ce scénario pour l’évaluer en direct avec la loi courante.', 'Check this scenario to evaluate it live with the current law.')}</div>`
                }
              </div>
            </div>
          </details>`;
      }).join('')}
      ${
        lastLandNeuralBatch
          ? `<div class="panel" style="margin-top:0.9rem; border-color:rgba(192,132,252,0.45);">${renderNeuralLearningSvg(lastLandNeuralBatch.history, tr(`Apprentissage MLP Retour Barge (${lastLandNeuralBatch.neuralResults.filter((r) => r.status === 'pass').length}/${lastLandNeuralBatch.neuralResults.length} posés)`, `MLP learning Drone-ship Return (${lastLandNeuralBatch.neuralResults.filter((r) => r.status === 'pass').length}/${lastLandNeuralBatch.neuralResults.length} landed)`))}</div>`
          : ''
      }
      ${batchMatrixHtml}
    </div>

    <!-- 3. Réglages Retour sauvegardés -->
    <div class="panel">
      <h3>${tr('Réglages Retour sur Terre sauvegardés', 'Saved Return-to-Earth settings')}</h3>
      <div style="display:grid; grid-template-columns:repeat(auto-fill, minmax(290px, 1fr)); gap:0.45rem;">
        ${landSets
          .map(
            (p) => `
          <div style="display:flex; justify-content:space-between; align-items:center; gap:0.4rem; padding:0.45rem 0.55rem; border-radius:6px; border:1px solid ${p.id === st.activeLandingParamId ? 'var(--accent)' : 'var(--border)'}; background:var(--surface-2); font-size:0.77rem;">
            <button data-load-land="${p.id}" style="background:none; border:none; padding:0; text-align:left; color:var(--text); flex:1;">${p.label}</button>
            <a class="trace-mini" href="../tracabilite/index.html?focus=${encodeURIComponent(p.id)}&lineageOnly=1">DAG ↗</a>
          </div>`,
          )
          .join('')}
      </div>
    </div>
  `;
}
