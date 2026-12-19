import {
  parsePropulsionTableSpec,
  parseVehicleSpec,
  tr,
} from '@projetfusee/specs';
import { mountHeaderMusicPlayer } from '../../shared/music_player.js';

mountHeaderMusicPlayer();
import {
  CoupledFlexibleRocket,
  DEFAULT_EMA_PARAMS,
  EmaActuator5thOrder,
  deriveFlexParamsFromVehicle,
  simulateClosedLoopGust,
  type ClosedLoopGustGains,
  type ClosedLoopGustResult,
} from '@projetfusee/kernel';
import {
  evaluateClosedLoopSpectrum17,
  runGainSweepBatch,
  type ClosedLoopSpectrum17,
} from '@projetfusee/analysis';

import vehRaw from '@data/vehicles/generique.json';
import propRaw from '@data/tables/propulsion_0d_generique.json';
import gainsRaw from '@data/gnc/tvc_gains_generique.json';

const veh = parseVehicleSpec(vehRaw);
const propSpec = parsePropulsionTableSpec(propRaw);
const fn2 = gainsRaw.phases.vol_n2;
const ptMaxQ = fn2.points_de_vol.find((p: { nom: string }) => p.nom === 'maxq')!;
const baseFlex = deriveFlexParamsFromVehicle(veh, propSpec, {
  massKg: ptMaxQ.masse_kg,
  pAmbPa: ptMaxQ.p_amb_pa,
  qDynPa: ptMaxQ.q_pa,
  vAirMS: ptMaxQ.v_m_s,
  throttle: ptMaxQ.poussee_frac,
});
const ema = new EmaActuator5thOrder(DEFAULT_EMA_PARAMS);

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const inKp = el<HTMLInputElement>('in-kp');
const inKd = el<HTMLInputElement>('in-kd');
const inF0 = el<HTMLInputElement>('in-f0');
const inF1Scale = el<HTMLInputElement>('in-f1scale');
const inGust = el<HTMLInputElement>('in-gust');
const inNotch = el<HTMLInputElement>('in-notch');
const inD1 = el<HTMLInputElement>('in-d1');

// Accessibilité : chaque libellé de réglage est relié à son curseur (clic sur le libellé, lecteurs d'écran).
document.querySelectorAll<HTMLElement>('.control-group').forEach((g) => {
  const label = g.querySelector<HTMLLabelElement>('label');
  const input = g.querySelector<HTMLInputElement | HTMLSelectElement>('input, select');
  if (label && input?.id && !label.htmlFor) label.htmlFor = input.id;
});

function drawPoles(canvas: HTMLCanvasElement, spec: ClosedLoopSpectrum17): void {
  const ctx = canvas.getContext('2d')!;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const reMin = -25;
  const reMax = 5;
  const imMax = 55;
  const toX = (re: number) => 36 + ((re - reMin) / (reMax - reMin)) * (w - 52);
  const toY = (im: number) => h / 2 - (im / imMax) * (h / 2 - 18);

  // Zone instable Re > 0
  const xZero = toX(0);
  ctx.fillStyle = 'rgba(248, 113, 113, 0.12)';
  ctx.fillRect(xZero, 0, w - xZero, h);

  // Axes
  ctx.strokeStyle = '#2a3c5c';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(xZero, 0);
  ctx.lineTo(xZero, h);
  ctx.moveTo(0, h / 2);
  ctx.lineTo(w, h / 2);
  ctx.stroke();

  // Étiquettes
  ctx.fillStyle = '#8ea1be';
  ctx.font = '11px monospace';
  ctx.fillText('Re(λ) = 0', xZero + 4, 14);
  ctx.fillText('Im [rad/s]', 6, 14);

  // Pôles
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
  const toX = (f: number) => 42 + ((Math.log10(f) - Math.log10(fMin)) / (Math.log10(fMax) - Math.log10(fMin))) * (w - 58);
  const toY = (db: number) => 16 + ((dbMax - db) / (dbMax - dbMin)) * (h - 36);

  // 0 dB line
  const y0 = toY(0);
  ctx.strokeStyle = '#3b4f73';
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(42, y0);
  ctx.lineTo(w - 16, y0);
  ctx.stroke();
  ctx.setLineDash([]);

  // Notch vertical marker
  const xNotch = toX(f0Hz);
  ctx.strokeStyle = 'rgba(251, 191, 36, 0.5)';
  ctx.beginPath();
  ctx.moveTo(xNotch, 16);
  ctx.lineTo(xNotch, h - 20);
  ctx.stroke();

  // Magnitude curve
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

  ctx.fillStyle = '#8ea1be';
  ctx.font = '11px monospace';
  ctx.fillText('0 dB', 6, y0 + 4);
  ctx.fillText(`f0=${f0Hz.toFixed(2)}Hz`, xNotch + 4, 28);
  ctx.fillText('0.1 Hz', toX(0.1) - 10, h - 5);
  ctx.fillText('1 Hz', toX(1.0) - 8, h - 5);
  ctx.fillText('10 Hz', toX(10.0) - 12, h - 5);
}

function drawTime(canvas: HTMLCanvasElement, sim: ClosedLoopGustResult): void {
  const ctx = canvas.getContext('2d')!;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const tMax = sim.t[sim.t.length - 1] ?? 6.0;
  let peak = 1.0;
  for (let i = 0; i < sim.thetaDeg.length; i += 1) {
    peak = Math.max(peak, Math.abs(sim.thetaDeg[i]!), Math.abs(sim.betaDeg[i]!));
  }
  const yLim = Math.min(Math.max(peak * 1.15, 2.0), 30.0);
  const toX = (t: number) => 46 + (t / Math.max(tMax, 1e-3)) * (w - 64);
  const toY = (v: number) => h / 2 - (v / yLim) * (h / 2 - 20);

  ctx.strokeStyle = '#25344f';
  ctx.beginPath();
  ctx.moveTo(46, h / 2);
  ctx.lineTo(w - 18, h / 2);
  ctx.stroke();

  const plot = (arr: readonly number[], color: string) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i < sim.t.length; i += 1) {
      const x = toX(sim.t[i]!);
      const y = toY(Math.max(-yLim, Math.min(yLim, arr[i]!)));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  };

  plot(sim.thetaDeg, '#38bdf8');
  plot(sim.betaDeg, '#34d399');

  ctx.font = '11px monospace';
  ctx.fillStyle = '#38bdf8';
  ctx.fillText('— θ(t) [deg]', 56, 16);
  ctx.fillStyle = '#34d399';
  ctx.fillText('— β_TVC(t) [deg]', 155, 16);
  ctx.fillStyle = '#8ea1be';
  ctx.fillText(`±${yLim.toFixed(1)}°`, 6, 18);
  ctx.fillText(`0..${tMax.toFixed(1)} s`, w - 76, h - 6);
}

function update(): void {
  const kp = Number(inKp.value);
  const kd = Number(inKd.value);
  const notchF0Hz = Number(inF0.value);
  const f1Scale = Number(inF1Scale.value);
  const windGustMS = Number(inGust.value);
  const useNotch = inNotch.checked;
  const distributedAeroFlex = inD1.checked;

  el('val-kp').textContent = kp.toFixed(2);
  el('val-kd').textContent = kd.toFixed(2);
  el('val-f0').textContent = notchF0Hz.toFixed(2);
  el('val-f1scale').textContent = f1Scale.toFixed(2);
  el('val-gust').textContent = windGustMS.toFixed(0);

  const flexParams = {
    ...baseFlex,
    freqModesHz: [baseFlex.freqModesHz[0] * f1Scale, baseFlex.freqModesHz[1]] as readonly [number, number],
  };
  const rocket = new CoupledFlexibleRocket(flexParams, { distributedAeroFlex });
  const gains: ClosedLoopGustGains = {
    kp,
    kd,
    notchF0Hz,
    notchZetaNum: fn2.notch.zeta_num,
    notchZetaDen: fn2.notch.zeta_den,
  };

  const spectrum = evaluateClosedLoopSpectrum17(rocket, ema, gains, useNotch);
  const sim = simulateClosedLoopGust(rocket, gains, {
    useNotch,
    windGustMS,
    tEndS: 6.0,
    dtOutS: 0.01,
    dtInternalS: 0.0005,
  });

  const m = spectrum.margins;
  const compliant = m.stable && m.lfgmDb >= 6 && m.hfgmDb >= 6 && m.phaseMarginDeg >= 30 && m.delayMarginMs >= 100;
  const badge = el('status-badge');
  badge.className = `badge ${!m.stable ? 'err' : compliant ? 'ok' : 'warn'}`;
  badge.textContent = !m.stable ? tr('INSTABLE', 'UNSTABLE') : compliant ? tr('CONFORME (4 MARGES)', 'COMPLIANT (4 MARGINS)') : tr('STABLE HORS GABARIT', 'STABLE, OUT OF TEMPLATE');

  el('kpi-lfgm').textContent = `${m.lfgmDb.toFixed(2)} dB`;
  el('kpi-hfgm').textContent = `${m.hfgmDb.toFixed(2)} dB`;
  el('kpi-pm').textContent = `${m.phaseMarginDeg.toFixed(1)}°`;
  el('kpi-dm').textContent = `${m.delayMarginMs.toFixed(1)} ms`;
  el('kpi-re').textContent = m.maxClosedLoopRe.toFixed(4);
  const peakTh = Math.max(...sim.thetaDeg.map((v) => Math.abs(v)));
  el('kpi-peak').textContent = `${peakTh.toFixed(2)}°`;

  drawPoles(el<HTMLCanvasElement>('canvas-poles'), spectrum);
  drawBode(el<HTMLCanvasElement>('canvas-bode'), spectrum, notchF0Hz);
  drawTime(el<HTMLCanvasElement>('canvas-time'), sim);
}

[inKp, inKd, inF0, inF1Scale, inGust, inNotch, inD1].forEach((input) => {
  input.addEventListener('input', update);
});

el('btn-reset').addEventListener('click', () => {
  inKp.value = String(fn2.kp);
  inKd.value = String(fn2.kd);
  inF0.value = String(fn2.notch.f0_hz);
  inF1Scale.value = '1.00';
  inGust.value = '15';
  inNotch.checked = true;
  inD1.checked = true;
  update();
});

el('btn-sweep').addEventListener('click', () => {
  const kpValues = [0.7, 0.85, 0.92, 1.05, 1.2];
  const kdValues = [0.5, 0.67, 0.85, 1.0];
  const report = runGainSweepBatch(baseFlex, {
    kind: 'gain_sweep',
    name: tr('Balayage interactif Max-Q', 'Interactive Max-Q sweep'),
    kpValues,
    kdValues,
    notchF0Hz: Number(inF0.value),
    notchZetaNum: fn2.notch.zeta_num,
    notchZetaDen: fn2.notch.zeta_den,
    useNotch: inNotch.checked,
    distributedAeroFlex: inD1.checked,
  });
  el('sweep-panel').style.display = 'block';
  el('sweep-summary').textContent =
    tr(`${report.stableCount}/${report.totalPoints} stables | ${report.compliantCount}/${report.totalPoints} conformes`, `${report.stableCount}/${report.totalPoints} stable | ${report.compliantCount}/${report.totalPoints} compliant`) +
    (report.bestPoint ? tr(` | Meilleur : kp=${report.bestPoint.kp}, kd=${report.bestPoint.kd} (LFGM ${report.bestPoint.lfgmDb.toFixed(2)} dB, HFGM ${report.bestPoint.hfgmDb.toFixed(2)} dB)`, ` | Best: kp=${report.bestPoint.kp}, kd=${report.bestPoint.kd} (LFGM ${report.bestPoint.lfgmDb.toFixed(2)} dB, HFGM ${report.bestPoint.hfgmDb.toFixed(2)} dB)`) : '') +
    tr(' | balayage à f₁ nominale (le curseur de dispersion f₁ ne s’y applique pas)', ' | sweep at nominal f₁ (the f₁ dispersion slider does not apply)');

  let html = '<table class="sweep-table"><thead><tr><th>kp \\ kd</th>';
  for (const kd of kdValues) html += `<th>kd=${kd}</th>`;
  html += '</tr></thead><tbody>';
  for (const kp of kpValues) {
    html += `<tr><th>kp=${kp}</th>`;
    for (const kd of kdValues) {
      const pt = report.points.find((p) => p.kp === kp && p.kd === kd)!;
      const cls = !pt.stable ? 'cell-err' : pt.compliant ? 'cell-ok' : 'cell-warn';
      html += `<td class="${cls}">${pt.stable ? `LF ${pt.lfgmDb.toFixed(1)} / HF ${pt.hfgmDb.toFixed(1)} dB` : tr('INSTABLE', 'UNSTABLE')}</td>`;
    }
    html += '</tr>';
  }
  html += '</tbody></table>';
  el('sweep-output').innerHTML = html;
});

inKp.value = String(fn2.kp);
inKd.value = String(fn2.kd);
inF0.value = String(fn2.notch.f0_hz);
update();
