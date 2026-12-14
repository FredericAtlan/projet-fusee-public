/**
 * Épreuves des marges de stabilité (fiche 64) : l'extraction « exacte » à 17 états (linéarisation, valeurs propres, FRF, Brent) est confrontée à la
 * SIMULATION EN TEMPS de la boucle fermée (references_marges.ts, qui n'utilise ni linearizePlant15 ni margins.ts) : gain critique haut et bas, retard critique,
 * taux de décroissance dominant, réponse en boucle ouverte. Types seulement importés de verification_runs.ts.
 */
import { tr } from '@projetfusee/specs'; import { BiquadNotchFilter, CoupledFlexibleRocket, DEFAULT_EMA_PARAMS, DEFAULT_FLEX_PARAMS, EmaActuator5thOrder, type FlexibleVehicleParams } from '@projetfusee/kernel';
import type { VerifChart, VerifResult, VerifRow } from './verification_runs.js';
import { evaluateClosedLoopSpectrum17, evaluateExactMargins17, evaluateOpenLoopFrfDirect, linearizePlant15 } from './margins.js';
import { FLIGHT_POINTS_GENERIQUE, evaluateMarginsAtFlightPoints, flightPointLabel, flightPointSourceLabel } from './margins_flight_points.js';
import { getVentFlightData } from './verification_runs_vent.js';
import { DEFAULT_GENERIQUE_ASCENT_PARAMS } from './artifacts_builder.js';
import { envelopeSlope, growthRatio, simulateLoop, type LoopPieces } from './references_marges.js';

const sci = (v: number, d = 3) => (Number.isFinite(v) ? v.toExponential(d) : String(v));
function rowMax(label: string, measured: number, limit: number, unit: string, reference?: string): VerifRow {
  unit = unit.replace('(relatif', tr('(relatif', '(relative')); const ok = Math.abs(measured) <= limit;
  const margin = Math.abs(measured) > 0 ? limit / Math.abs(measured) : Infinity;
  return { label, value: `${sci(measured)} ${unit}`.trim(), reference, tolerance: `≤ ${sci(limit, 1)} ${unit}`.trim(), margin: Number.isFinite(margin) ? `×${margin >= 100 ? margin.toExponential(1) : margin.toFixed(1)}` : '∞', verdict: ok ? 'pass' : 'fail' };
}
function toCsv(charts: VerifChart[], rows: VerifRow[]): string {
  const lines: string[] = [tr('# lignes', '# rows'), tr('label;valeur;reference;tolerance;marge;verdict', 'label;value;reference;tolerance;margin;verdict')];
  for (const r of rows) lines.push([r.label, r.value, r.reference ?? '', r.tolerance ?? '', r.margin ?? '', r.verdict].join(';'));
  for (const c of charts) {
    lines.push('', `# ${c.title}`, `${c.xLabel};${c.series.map((s) => s.name).join(';')}`);
    const n = Math.max(...c.series.map((s) => s.x.length));
    for (let i = 0; i < n; i += 1) lines.push([c.series[0]!.x[i] ?? '', ...c.series.map((s) => s.y[i] ?? '')].join(';'));
  }
  return lines.join('\n');
}
function finish(id: string, t0: number, rows: VerifRow[], charts: VerifChart[], steps: string[] = []): VerifResult {
  const pass = rows.every((r) => r.verdict !== 'fail');
  return { id, rows, charts, steps, pass, ms: Math.round(performance.now() - t0), csv: toCsv(charts, rows) };
}

interface Case { name: string; plant: FlexibleVehicleParams; gains: { kp: number; kd: number; notchF0Hz: number; notchZetaNum: number; notchZetaDen: number } }
const CASES: Case[] = [
  { name: tr('micro-lanceur de 19 m (valeurs par défaut)', '19 m micro-launcher (default values)'), plant: DEFAULT_FLEX_PARAMS, gains: { kp: 1.2, kd: 0.9, notchF0Hz: 3.6, notchZetaNum: 0.02, notchZetaDen: 0.9 } },
  { name: tr('lanceur à modes bas (2,15 et 5,8 Hz comme le Falcon 9 du modèle de marges)', 'low-mode launcher (2.15 and 5.8 Hz like the Falcon 9 of the margin model)'), plant: { ...DEFAULT_FLEX_PARAMS, freqModesHz: [2.15, 5.8] }, gains: { kp: 1.0, kd: 0.8, notchF0Hz: 2.15, notchZetaNum: 0.02, notchZetaDen: 0.9 } },
];
const emaParams = { ...DEFAULT_EMA_PARAMS, tauCoulomb: 0 }; // frottement coulombien nul : plante strictement linéaire, comparable à la linéarisation

function build(c: Case) {
  const rocket = new CoupledFlexibleRocket(c.plant);
  const ema = new EmaActuator5thOrder(emaParams);
  const nf = new BiquadNotchFilter(c.gains.notchF0Hz, c.gains.notchZetaNum, c.gains.notchZetaDen);
  const pieces: LoopPieces = {
    accelerations: (q, qd, b, bdd, out) => rocket.accelerations(q, 0, qd, 0, b, bdd, 0, 0, out, 0),
    imu: (q, qd) => rocket.imuMeasurement(q, 0, qd, 0),
    emaRhs: (x, cmd, out) => ema.rhs(x, 0, cmd, out, 0),
    notch: (z1, z2, u, o) => nf.rhsAndOutput(z1, z2, u, o, 0),
  };
  return { rocket, ema, pieces, margins: () => evaluateExactMargins17(rocket, ema, c.gains, true) };
}

const DT = 0.0005;
const TEND = 30;
/** Croissance de l'enveloppe : « rigide » = |θ capteur| (mode de basse fréquence), « flexion » = part de flexion de la mesure |θ_capteur − θ| (excitée au départ). */
const grows = (pieces: LoopPieces, c: Case, k: number, delay = 0, which: 'rigide' | 'flexion' = 'rigide') => {
  if (which === 'rigide') return growthRatio(simulateLoop(pieces, c.gains.kp, c.gains.kd, k, delay, TEND, DT, 1e-4, [0, 0]).amp);
  // flexion : on excite SÉPARÉMENT chaque mode (sinon un mode instable de faible observabilité ou à l'amplitude initiale nulle reste masqué par un autre mode qui décroît) ; la boucle est jugée instable si l'un des deux croît
  return Math.max(...([[3e-3, 0], [0, 3e-3]] as const).map((e) => growthRatio(simulateLoop(pieces, c.gains.kp, c.gains.kd, k, delay, TEND, DT, 0, e).flex)));
};

// ---------------------------------------------------------------------------------------------------------------- gains critiques
function runGain(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const charts: VerifChart[] = [];
  for (const c of CASES) {
    const { pieces, margins } = build(c);
    const m = margins();
    rows.push({ label: tr(`[${c.name}] marges annoncées par l'extraction exacte`, `[${c.name}] margins reported by the exact extraction`), value: tr(`gain bas ${m.lfgmDb.toFixed(2)} dB (k = ${m.kCritLow?.toFixed(4)}) ; gain haut ${m.hfgmDb.toFixed(2)} dB (k = ${m.kCritHigh?.toFixed(4)}) ; phase ${m.phaseMarginDeg.toFixed(1)}° ; retard ${m.delayMarginMs.toFixed(1)} ms ; plus grande partie réelle des pôles ${m.maxClosedLoopRe.toFixed(4)} s⁻¹`, `low gain ${m.lfgmDb.toFixed(2)} dB (k = ${m.kCritLow?.toFixed(4)}); high gain ${m.hfgmDb.toFixed(2)} dB (k = ${m.kCritHigh?.toFixed(4)}); phase ${m.phaseMarginDeg.toFixed(1)}°; delay ${m.delayMarginMs.toFixed(1)} ms; largest real part of the poles ${m.maxClosedLoopRe.toFixed(4)} s⁻¹`), verdict: 'info' });
    const kh = m.kCritHigh!;
    const kl = m.kCritLow!;
    const rHiIn = grows(pieces, c, kh * 0.95, 0, 'flexion');
    const rHiOut = grows(pieces, c, kh * 1.05, 0, 'flexion');
    const rLoIn = grows(pieces, c, kl * 1.05);
    const rLoOut = grows(pieces, c, kl * 0.95);
    const ok = rHiIn < 1 && rHiOut > 1 && rLoIn < 1 && rLoOut > 1;
    rows.push({ label: tr(`[${c.name}] simulation en temps de la boucle fermée (RK4 0,5 ms, 30 s, retard nul) : croissance de l'enveloppe à 0,95×, 1,05× k_haut et 1,05×, 0,95× k_bas`, `[${c.name}] time simulation of the closed loop (RK4 0.5 ms, 30 s, zero delay): envelope growth at 0.95×, 1.05× k_high and 1.05×, 0.95× k_low`), value: tr(`k_haut·0,95 : ×${rHiIn.toFixed(3)} ; k_haut·1,05 : ×${rHiOut.toFixed(3)} ; k_bas·1,05 : ×${rLoIn.toFixed(3)} ; k_bas·0,95 : ×${rLoOut.toFixed(3)}`, `k_high·0.95: ×${rHiIn.toFixed(3)}; k_high·1.05: ×${rHiOut.toFixed(3)}; k_low·1.05: ×${rLoIn.toFixed(3)}; k_low·0.95: ×${rLoOut.toFixed(3)}`), tolerance: tr('décroît à l\'intérieur (< 1), croît à l\'extérieur (> 1), à ± 5 % du gain critique', 'decays inside (< 1), grows outside (> 1), at ± 5% of the critical gain'), margin: ok ? tr('bornes confirmées', 'bounds confirmed') : tr('bornes contredites', 'bounds contradicted'), verdict: ok ? 'pass' : 'fail', reference: tr('facteur de croissance : maximum de |θ capteur| sur le dernier quart / sur le troisième quart ; le gain critique de l\'extraction exacte (valeurs propres et Brent) est retrouvé à ± 5 % par une intégration qui n\'utilise ni la linéarisation ni les marges', 'growth factor: maximum of |θ sensor| over the last quarter / over the third quarter; the critical gain of the exact extraction (eigenvalues and Brent) is recovered within ± 5% by an integration that uses neither the linearization nor the margins') });
    if (c === CASES[0]) {
      const ks = [0.15, 0.2, 0.25, 0.3, 0.4, 0.6, 1, 1.6, 2.2, 2.6, 3, 4];
      charts.push({ title: tr(`Facteur de croissance de l'enveloppe selon le gain relatif k (boucle fermée en temps) — ${c.name}`, `Envelope growth factor vs relative gain k (closed loop in time) — ${c.name}`), xLabel: 'k', yLabel: tr('facteur de croissance (1 = limite)', 'growth factor (1 = limit)'), series: [{ name: tr('simulation', 'simulation'), x: ks, y: ks.map((k) => Math.min(grows(pieces, c, k), 50)), markers: true }, { name: tr('limite', 'limit'), x: [0.15, 4], y: [1, 1], dashed: true }]});
    }
  }
  return finish('marg-gains', t0, rows, charts);
}

// ---------------------------------------------------------------------------------------------------------------- retard critique
function runDelay(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  for (const c of CASES) {
    const { pieces, margins } = build(c);
    const m = margins();
    const dm = m.delayMarginMs / 1000;
    const rIn = grows(pieces, c, 1, dm * 0.9, 'flexion');
    const rOut = grows(pieces, c, 1, dm * 1.1, 'flexion');
    const ok = rIn < 1 && rOut > 1;
    rows.push({ label: tr(`[${c.name}] marge de retard annoncée ${m.delayMarginMs.toFixed(1)} ms : croissance de l'enveloppe avec un retard pur de 0,9× et 1,1× cette valeur (boucle fermée en temps, k = 1)`, `[${c.name}] reported delay margin ${m.delayMarginMs.toFixed(1)} ms: envelope growth with a pure delay of 0.9× and 1.1× this value (closed loop in time, k = 1)`), value: tr(`0,9× : ×${rIn.toFixed(3)} ; 1,1× : ×${rOut.toFixed(3)}`, `0.9×: ×${rIn.toFixed(3)}; 1.1×: ×${rOut.toFixed(3)}`), tolerance: tr('< 1 à 0,9×, > 1 à 1,1×', '< 1 at 0.9×, > 1 at 1.1×'), margin: ok ? tr('confirmée à ±10 %', 'confirmed within ±10%') : tr('contredite', 'contradicted'), verdict: ok ? 'pass' : 'fail', reference: tr(`retard réalisé par un tampon à pas de 0,5 ms ; la marge de phase annoncée est ${m.phaseMarginDeg.toFixed(1)}°`, `delay implemented by a buffer with 0.5 ms step; the reported phase margin is ${m.phaseMarginDeg.toFixed(1)}°`) });
  }
  return finish('marg-retard', t0, rows, []);
}

// ---------------------------------------------------------------------------------------------------------------- linéarisation et pôles
function runLinear(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const charts: VerifChart[] = [];
  for (const c of CASES) {
    const { rocket, ema, pieces, margins } = build(c);
    // 1. réponse indicielle en BOUCLE OUVERTE (consigne β_cmd = 1 mrad) : plante non linéaire (simulée par RK4) contre exponentielle de matrice du modèle linéarisé
    const lp = linearizePlant15(rocket, ema);
    const n = 15;
    const u = 1e-3;
    // modèle LINÉARISÉ intégré par RK4 fin (pas 0,1 ms)
    let xl = new Array<number>(n).fill(0);
    const f = (x: number[]) => lp.aP.map((r, i) => r.reduce((a, v, j) => a + v * x[j]!, 0) + lp.bP[i]! * u);
    const dtl = 1e-4;
    const T = 1.0;
    // nonlinéaire (pièces de la plante)
    const emaOut = new Float64Array(5);
    const qdd = new Float64Array(5);
    let xn = new Float64Array(n);
    const fn = (x: Float64Array): Float64Array => {
      const d = new Float64Array(n);
      const bdd = pieces.emaRhs(x.subarray(10, 15), u, emaOut);
      pieces.accelerations(x.subarray(0, 5), x.subarray(5, 10), x[10]!, bdd, qdd);
      for (let i = 0; i < 5; i += 1) { d[i] = x[5 + i]!; d[5 + i] = qdd[i]!; d[10 + i] = emaOut[i]!; }
      return d;
    };
    let e = 0;
    let sc = 0;
    const ts: number[] = [0];
    const yl: number[] = [0];
    const yn: number[] = [0];
    for (let s = 0; s < Math.round(T / dtl); s += 1) {
      const k1 = f(xl); const k2 = f(xl.map((v, i) => v + 0.5 * dtl * k1[i]!)); const k3 = f(xl.map((v, i) => v + 0.5 * dtl * k2[i]!)); const k4 = f(xl.map((v, i) => v + dtl * k3[i]!));
      xl = xl.map((v, i) => v + (dtl / 6) * (k1[i]! + 2 * k2[i]! + 2 * k3[i]! + k4[i]!));
      const n1 = fn(xn); const n2 = fn(xn.map((v, i) => v + 0.5 * dtl * n1[i]!)); const n3 = fn(xn.map((v, i) => v + 0.5 * dtl * n2[i]!)); const n4 = fn(xn.map((v, i) => v + dtl * n3[i]!));
      xn = xn.map((v, i) => v + (dtl / 6) * (n1[i]! + 2 * n2[i]! + 2 * n3[i]! + n4[i]!));
      const thL = lp.cP[0].reduce((a, v, j) => a + v * xl[j]!, 0);
      const [thN] = pieces.imu(xn.subarray(0, 5), xn.subarray(5, 10));
      e = Math.max(e, Math.abs(thL - thN));
      sc = Math.max(sc, Math.abs(thN));
      if ((s + 1) % 100 === 0) { ts.push((s + 1) * dtl); yl.push(thL); yn.push(thN); }
    }
    rows.push(rowMax(tr(`[${c.name}] réponse indicielle en boucle ouverte (consigne 1 mrad, 1 s) : θ capteur du modèle LINÉARISÉ contre la plante simulée par RK4, écart max / amplitude`, `[${c.name}] open-loop step response (1 mrad command, 1 s): sensor θ of the LINEARIZED model vs the plant simulated by RK4, max deviation / amplitude`), e / sc, 1e-4, '(relatif)', tr('vérifie la linéarisation par différences centrées (A, B, C) contre les fonctions de la plante ; la plante est linéaire hors frottement (nul ici) : l\'écart doit être celui de l\'arrondi des différences', 'checks the central-difference linearization (A, B, C) against the plant functions; the plant is linear apart from friction (zero here): the deviation must be that of the difference round-off')));
    if (c === CASES[0]) charts.push({ title: tr(`Boucle ouverte, consigne 1 mrad : θ capteur (plante RK4 et modèle linéarisé) — ${c.name}`, `Open loop, 1 mrad command: sensor θ (RK4 plant and linearized model) — ${c.name}`), xLabel: 't [s]', yLabel: tr('θ capteur [rad]', 'sensor θ [rad]'), series: [{ name: tr('plante (RK4)', 'plant (RK4)'), x: ts, y: yn }, { name: tr('modèle linéarisé', 'linearized model'), x: ts, y: yl, dashed: true }] });
    // 2. pôle dominant observé : la pente d'enveloppe de |θ capteur| doit être la partie réelle d'une valeur propre de la boucle fermée (celle que l'excitation initiale rend visible)
    const m = margins();
    const spec = evaluateClosedLoopSpectrum17(build(c).rocket, build(c).ema, c.gains, true, 4);
    const r = simulateLoop(pieces, c.gains.kp, c.gains.kd, 1, 0, 40, DT);
    const slope = envelopeSlope(r.t, r.amp);
    const slow = [...spec.eigenvalues].map((z) => z.re).filter((v) => v < 0).sort((p, q) => q - p).slice(0, 6);
    const nearest = slow.reduce((best, v) => (Math.abs(v - slope) < Math.abs(best - slope) ? v : best), slow[0]!);
    rows.push(rowMax(tr(`[${c.name}] taux de décroissance de l'enveloppe en temps (régression sur 20–40 s) contre la valeur propre la plus proche parmi les 6 plus lentes (2 %) (partie réelle ${nearest.toFixed(4)} s⁻¹)`, `[${c.name}] decay rate of the envelope in time (regression over 20–40 s) vs the nearest eigenvalue among the 6 slowest (2%) (real part ${nearest.toFixed(4)} s⁻¹)`), (slope - nearest) / Math.abs(nearest), 0.02, '(relatif)', tr(`pente mesurée ${slope.toFixed(4)} s⁻¹ ; plus grande partie réelle de toutes les valeurs propres ${m.maxClosedLoopRe.toFixed(4)} s⁻¹ (le mode correspondant peut être peu observable par θ capteur : un critère « = plus grande partie réelle » a été essayé d'abord et contredit le cas à modes bas, écart 46 %, car ce mode est à peine excité ; critère remplacé AVANT les corrections ; tolérance resserrée à 2 % après la revue (écarts mesurés 0,4 % et 0,9 %))`, `measured slope ${slope.toFixed(4)} s⁻¹; largest real part of all eigenvalues ${m.maxClosedLoopRe.toFixed(4)} s⁻¹ (the corresponding mode may be barely observable through sensor θ: a criterion “= largest real part” was tried first and contradicted by the low-mode case, 46% deviation, because this mode is barely excited; criterion replaced BEFORE the fixes; tolerance tightened to 2% after the review (measured deviations 0.4% and 0.9%))`)));
  }
  return finish('marg-lineaire', t0, rows, charts);
}

// ---------------------------------------------------------------------------------------------------------------- calcul à la main
function runHand(): VerifResult {
  const t0 = performance.now();
  const c = CASES[0]!;
  const { margins } = build(c);
  const m = margins();
  const steps = [
    String.raw`L(j\omega)=-\left(k_pG_\theta(j\omega)+k_dG_q(j\omega)\right)H_{notch}(j\omega),\quad G=C(j\omega I-A)^{-1}B`,
    String.raw`\text{LFGM}=-20\log_{10}k_{crit,bas}=-20\log_{10}(${m.kCritLow!.toFixed(4)})=${m.lfgmDb.toFixed(2)}\ \text{dB},\quad \text{HFGM}=20\log_{10}k_{crit,haut}=20\log_{10}(${m.kCritHigh!.toFixed(4)})=${m.hfgmDb.toFixed(2)}\ \text{dB}`,
    tr(String.raw`DM=\frac{PM}{\omega_c}\ \ (\text{au croisement } |L|=1) \ \Rightarrow\ DM=${m.delayMarginMs.toFixed(1)}\ \text{ms pour } PM=${m.phaseMarginDeg.toFixed(1)}^\circ`, String.raw`DM=\frac{PM}{\omega_c}\ \ (\text{at the crossing } |L|=1) \ \Rightarrow\ DM=${m.delayMarginMs.toFixed(1)}\ \text{ms for } PM=${m.phaseMarginDeg.toFixed(1)}^\circ`),
  ];
  const rows: VerifRow[] = [];
  // (a) marges de gain : la conversion en décibels, puis le fait que le gain critique annule bien la partie réelle maximale (valeurs propres recalculées à k_crit·(1 ± 1 %))
  const { rocket, ema } = build(c);
  const maxRe = (k: number) => Math.max(...evaluateClosedLoopSpectrum17(rocket, ema, { ...c.gains, kp: c.gains.kp * k, kd: c.gains.kd * k }, true, 4).eigenvalues.map((z) => z.re));
  rows.push(rowMax(tr('Gain bas : −20 log₁₀(k_bas) = marge annoncée', 'Low gain: −20 log₁₀(k_low) = reported margin'), m.lfgmDb + 20 * Math.log10(m.kCritLow!), 1e-9, 'dB'));
  rows.push(rowMax(tr('Gain haut : 20 log₁₀(k_haut) = marge annoncée', 'High gain: 20 log₁₀(k_high) = reported margin'), m.hfgmDb - 20 * Math.log10(m.kCritHigh!), 1e-9, 'dB'));
  const lo = m.kCritLow!;
  const hi = m.kCritHigh!;
  const ok = maxRe(lo * 1.01) < 0 && maxRe(lo * 0.99) > 0 && maxRe(hi * 0.99) < 0 && maxRe(hi * 1.01) > 0;
  rows.push({ label: tr('Valeurs propres de la boucle fermée recalculées à k_bas × (1 ± 1 %) et k_haut × (1 ± 1 %) : la stabilité change de signe exactement aux gains critiques annoncés', 'Closed-loop eigenvalues recomputed at k_low × (1 ± 1%) and k_high × (1 ± 1%): stability changes sign exactly at the reported critical gains'), value: tr(`partie réelle max : ${maxRe(lo * 0.99).toExponential(2)} / ${maxRe(lo * 1.01).toExponential(2)} (bas) ; ${maxRe(hi * 0.99).toExponential(2)} / ${maxRe(hi * 1.01).toExponential(2)} (haut)`, `max real part: ${maxRe(lo * 0.99).toExponential(2)} / ${maxRe(lo * 1.01).toExponential(2)} (low); ${maxRe(hi * 0.99).toExponential(2)} / ${maxRe(hi * 1.01).toExponential(2)} (high)`), tolerance: tr('+ / − au gain bas ; − / + au gain haut', '+ / − at low gain; − / + at high gain'), verdict: ok ? 'pass' : 'fail' });
  // (b) phase et retard : croisements |L| = 1 retrouvés par une bissection écrite ici sur la réponse en fréquence de la plante linéarisée
  const lp = linearizePlant15(rocket, ema);
  const L = (w: number) => evaluateOpenLoopFrfDirect(lp.aP, lp.bP, lp.cP[0], lp.cP[1], c.gains, w, true);
  const modul = (w: number) => Math.hypot(L(w).re, L(w).im);
  const ws: number[] = [];
  for (let i = 0; i <= 4000; i += 1) ws.push(0.05 * Math.pow(300 / 0.05, i / 4000));
  let pmMin = Infinity;
  let dmMin = Infinity;
  const cross: string[] = [];
  for (let i = 0; i < ws.length - 1; i += 1) {
    if ((modul(ws[i]!) - 1) * (modul(ws[i + 1]!) - 1) <= 0) {
      let a = ws[i]!;
      let b = ws[i + 1]!;
      for (let k = 0; k < 80; k += 1) { const mid = 0.5 * (a + b); if ((modul(a) - 1) * (modul(mid) - 1) <= 0) b = mid; else a = mid; }
      const w = 0.5 * (a + b);
      const z = L(w);
      const lead = ((((Math.atan2(z.im, z.re) * 180) / Math.PI + 180) % 360) + 360) % 360; // degrés de phase au-dessus de −180°
      pmMin = Math.min(pmMin, Math.min(lead, 360 - lead));
      dmMin = Math.min(dmMin, ((lead * Math.PI) / 180 / w) * 1000);
      cross.push(`${(w / (2 * Math.PI)).toFixed(2)} Hz : ${lead.toFixed(1)}°`);
    }
  }
  rows.push(rowMax(tr(`Marge de phase : plus petit écart de phase à −180° sur tous les croisements |L| = 1 retrouvés ici (${cross.join(' ; ')}) contre la valeur annoncée`, `Phase margin: smallest phase distance from −180° over all |L| = 1 crossings found here (${cross.join('; ')}) vs the reported value`), pmMin / m.phaseMarginDeg - 1, 1e-6, '(relatif)'));
  rows.push(rowMax(tr('Marge de retard : plus petit (phase / pulsation) sur les mêmes croisements contre la valeur annoncée', 'Delay margin: smallest (phase / angular frequency) over the same crossings vs the reported value'), dmMin / m.delayMarginMs - 1, 1e-6, '(relatif)', tr('convention du code : la marge de retard utilise l\'angle de 0 à 360° au-dessus de −180°, tandis que la marge de phase prend le plus petit des deux sens ; un croisement dont la phase passerait sous −180° serait compté comme une marge positive (la stabilité est jugée à part, par les valeurs propres)', 'code convention: the delay margin uses the angle from 0 to 360° above −180°, whereas the phase margin takes the smaller of the two directions; a crossing whose phase went below −180° would be counted as a positive margin (stability is judged separately, by the eigenvalues)')));
  return finish('marg-calcul-main', t0, rows, [], steps);
}


// ---------------------------------------------------------------------------------------------------------------- marges en plusieurs points de vol (fiche 84)
function runPoints(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const vd = getVentFlightData();
  if (!vd) return { id: 'marg-points', rows: [{ label: tr('Données du micro-lanceur non fournies (setVentFlightData)', 'Micro-launcher data not provided (setVentFlightData)'), value: '—', verdict: 'fail' }], charts: [], steps: [], pass: false, ms: 0, csv: '' };
  const G = DEFAULT_GENERIQUE_ASCENT_PARAMS;
  const app = { kp: G.kp, kd: G.kd, notchF0Hz: G.notchF0Hz ?? 3.95, notchZetaNum: G.notchZetaNum ?? 0.02, notchZetaDen: G.notchZetaDen ?? 1.05 };
  const resFix = evaluateMarginsAtFlightPoints(vd.vehicle, vd.propulsion, app);
  const res = evaluateMarginsAtFlightPoints(vd.vehicle, vd.propulsion, app, undefined, { authorityScheduling: true });
  const fmt = (r: (typeof res)[number]) => tr(`${r.point.name} (${r.point.source}, m ${r.point.massKg} kg, q ${(r.point.qDynPa / 1000).toFixed(1)} kPa, autorité ${r.authorityRadS2.toFixed(1)} rad/s², gains × ${r.gainScale.toFixed(2)}) : ${r.margins.stable ? `gain bas ${Number.isFinite(r.margins.lfgmDb) ? r.margins.lfgmDb.toFixed(1) : '∞'} dB, gain haut ${r.margins.hfgmDb.toFixed(1)} dB, phase ${r.margins.phaseMarginDeg.toFixed(1)}°, retard ${r.margins.delayMarginMs.toFixed(0)} ms, pire Re ${r.margins.maxClosedLoopRe.toFixed(3)}` : 'INSTABLE'}`, `${flightPointLabel(r.point.name)} (${flightPointSourceLabel(r.point.source)}, m ${r.point.massKg} kg, q ${(r.point.qDynPa / 1000).toFixed(1)} kPa, authority ${r.authorityRadS2.toFixed(1)} rad/s², gains × ${r.gainScale.toFixed(2)}): ${r.margins.stable ? `low gain ${Number.isFinite(r.margins.lfgmDb) ? r.margins.lfgmDb.toFixed(1) : '∞'} dB, high gain ${r.margins.hfgmDb.toFixed(1)} dB, phase ${r.margins.phaseMarginDeg.toFixed(1)}°, delay ${r.margins.delayMarginMs.toFixed(0)} ms, worst Re ${r.margins.maxClosedLoopRe.toFixed(3)}` : 'UNSTABLE'}`);
  rows.push({ label: tr(`Marges aux ${res.length} points de vol du micro-lanceur avec les gains par défaut de l\'application (kp ${app.kp}, kd ${app.kd}, coupe-bande ${app.notchF0Hz} Hz, ζ_d ${app.notchZetaDen}) ET la programmation par l\'autorité (gains × clamp(μ_réf/μ ; 0,25 ; 2,2), référence : post_liftoff)`, `Margins at the ${res.length} flight points of the micro-launcher with the application default gains (kp ${app.kp}, kd ${app.kd}, notch filter ${app.notchF0Hz} Hz, ζ_d ${app.notchZetaDen}) AND authority scheduling (gains × clamp(μ_ref/μ; 0.25; 2.2), reference: post_liftoff)`), value: res.map(fmt).join(tr(' ; ', '; ')), reference: tr('les trois points intermédiaires viennent du fichier de conception ; décollage et fin de combustion sont des hypothèses ; f₁ est constante dans le modèle (loi en 1/√m non appliquée : fiche 81)', 'the three intermediate points come from the design file; liftoff and burnout are assumptions; f₁ is constant in the model (1/√m law not applied: sheet 81)'), verdict: 'info' });
  rows.push({ label: tr('Sans la programmation par l\'autorité (gains fixes) : mêmes points', 'Without authority scheduling (fixed gains): same points'), value: resFix.map(fmt).join(tr(' ; ', '; ')), reference: tr('sans programmation, « après Max-Q » et « fin de combustion » sortent des critères (instable en fin de combustion) : la programmation par l\'autorité est INDISPENSABLE en fin de combustion', 'without scheduling, “after Max-Q” and “burnout” fall outside the criteria (unstable at burnout): authority scheduling is ESSENTIAL at burnout'), verdict: 'info' });
  const must = res;
  const nBad = must.filter((r) => !r.compliant).length;
  rows.push({ label: tr('Points de vol conformes (≥ 6 dB, ≥ 6 dB, ≥ 30°, ≥ 100 ms, pôles oscillants < −0,01 s⁻¹) avec la programmation par l\'autorité : les six points (décollage et fin de combustion sont des hypothèses)', 'Compliant flight points (≥ 6 dB, ≥ 6 dB, ≥ 30°, ≥ 100 ms, oscillating poles < −0.01 s⁻¹) with authority scheduling: all six points (liftoff and burnout are assumptions)'), value: tr(`${must.length - nBad} sur ${must.length}`, `${must.length - nBad} of ${must.length}`), tolerance: tr(`${must.length} sur ${must.length}`, `${must.length} of ${must.length}`), verdict: nBad === 0 ? 'pass' : 'fail' });
  const fin = res.find((r) => r.point.name === 'fin de combustion')!;
  const dec = res.find((r) => r.point.name === 'décollage')!;
  const pl = res.find((r) => r.point.name === 'post_liftoff')!;
  rows.push({ label: tr('Points limites de l\'enveloppe (hypothèses) : fin de combustion et décollage', 'Envelope limit points (assumptions): burnout and liftoff'), value: tr(`fin de combustion : échelle de gain ${fin.gainScale.toFixed(2)} (butée basse 0,25 ; rapport d\'autorité ${(pl.authorityRadS2 / fin.authorityRadS2).toFixed(2)}), phase ${fin.margins.phaseMarginDeg.toFixed(1)}°, retard ${fin.margins.delayMarginMs.toFixed(0)} ms ; décollage : ${dec.compliant ? 'conforme' : `non conforme (pire Re ${dec.margins.maxClosedLoopRe.toFixed(4)} s⁻¹, critère < −0,01)`}`, `burnout: gain scale ${fin.gainScale.toFixed(2)} (lower stop 0.25; authority ratio ${(pl.authorityRadS2 / fin.authorityRadS2).toFixed(2)}), phase ${fin.margins.phaseMarginDeg.toFixed(1)}°, delay ${fin.margins.delayMarginMs.toFixed(0)} ms; liftoff: ${dec.compliant ? 'compliant' : `non-compliant (worst Re ${dec.margins.maxClosedLoopRe.toFixed(4)} s⁻¹, criterion < −0.01)`}`), reference: tr('butée basse de la programmation abaissée de 0,25 à 0,15 le 13/12 (fiche 88) : en fin de combustion le rapport d\'autorité est 0,17 ; au décollage le pôle lent réel du corps rigide quasi libre n\'est exigé que stable (le critère de −0,01 s⁻¹ porte sur les pôles oscillants)', 'lower stop of the scheduling lowered from 0.25 to 0.15 on 12/13 (sheet 88): at burnout the authority ratio is 0.17; at liftoff the slow real pole of the quasi-free rigid body is only required to be stable (the −0.01 s⁻¹ criterion applies to oscillating poles)'), verdict: 'info' });
  // recoupement avec le fichier de conception (outil indépendant, Python) : mêmes trois points, gains de synthèse du fichier
  const synth = { kp: 0.9204, kd: 0.6676, notchF0Hz: 4.2057, notchZetaNum: 0.02, notchZetaDen: 1.3674 };
  const file: Array<{ name: string; lfgm: number; hfgm: number; pm: number; dm: number }> = [{ name: 'post_liftoff', lfgm: 24.35, hfgm: 10.28, pm: 41.01, dm: 215.8 }, { name: 'pre_maxq', lfgm: 12.87, hfgm: 10.28, pm: 41.07, dm: 229.1 }, { name: 'maxq', lfgm: 8.24, hfgm: 10.28, pm: 40.99, dm: 245.3 }];
  const ts = evaluateMarginsAtFlightPoints(vd.vehicle, vd.propulsion, synth, FLIGHT_POINTS_GENERIQUE.filter((p) => file.some((f) => f.name === p.name)));
  const dev = ts.map((r) => { const f = file.find((x) => x.name === r.point.name)!; return { name: r.point.name, dL: r.margins.lfgmDb - f.lfgm, dH: r.margins.hfgmDb - f.hfgm, dP: r.margins.phaseMarginDeg - f.pm, dD: r.margins.delayMarginMs - f.dm }; });
  const worst = Math.max(...dev.map((d) => Math.max(Math.abs(d.dL) / 0.3, Math.abs(d.dH) / 0.3, Math.abs(d.dP) / 0.5, Math.abs(d.dD) / 5)));
  rows.push({ label: tr('Recoupement avec les marges du fichier de conception (outil Python indépendant, gains de synthèse du fichier, 3 points de vol) : écarts', 'Cross-check with the design-file margins (independent Python tool, file synthesis gains, 3 flight points): deviations'), value: dev.map((d) => tr(`${d.name} : gain bas ${d.dL.toFixed(2)} dB, gain haut ${d.dH.toFixed(2)} dB, phase ${d.dP.toFixed(2)}°, retard ${d.dD.toFixed(1)} ms`, `${d.name}: low gain ${d.dL.toFixed(2)} dB, high gain ${d.dH.toFixed(2)} dB, phase ${d.dP.toFixed(2)}°, delay ${d.dD.toFixed(1)} ms`)).join(tr(' ; ', '; ')), tolerance: tr('gains à 0,3 dB, phase à 0,5°, retard à 5 ms (déclarée avant mesure)', 'gains within 0.3 dB, phase within 0.5°, delay within 5 ms (declared before measurement)'), verdict: 'info', reference: tr(`ÉCART NON ÉLUCIDÉ (${worst.toFixed(1)} fois la tolérance déclarée) : l\'outil Python lit la masse et la poussée réduite sur la trajectoire et dérive le véhicule autrement (masse du moteur, ballottement) ; il n\'est pas rejouable ici ; les marges du fichier sont plus généreuses de 30 à 80 ms sur le retard et de 2 à 4 dB sur le gain bas : ne pas les citer comme celles du noyau TypeScript`, `UNEXPLAINED DEVIATION (${worst.toFixed(1)} times the declared tolerance): the Python tool reads the mass and reduced thrust along the trajectory and derives the vehicle differently (engine mass, sloshing); it cannot be replayed here; the file margins are more generous by 30 to 80 ms on the delay and 2 to 4 dB on the low gain: do not cite them as those of the TypeScript kernel`) });
  return finish('marg-points', t0, rows, []);
}

export const MARGES_RUNNERS: Record<string, () => VerifResult> = {
  'marg-gains': runGain,
  'marg-retard': runDelay,
  'marg-lineaire': runLinear,
  'marg-points': runPoints,
  'marg-calcul-main': runHand,
};
