/**
 * Épreuves du coupe-bande et du régulateur PD+I d'ascension (fiche 61). Types seulement importés de verification_runs.ts.
 * Le GravityTurnController est confronté à des références écrites ici (formule continue du filtre, loi PD+I, loi de creux de poussée) sans importer son code.
 */
import { tr } from '@projetfusee/specs';
import { AUTHORITY_SCALE_MIN, GravityTurnController } from '@projetfusee/gnc';
import { BiquadNotchFilter } from '@projetfusee/kernel';
import type { VerifChart, VerifResult, VerifRow } from './verification_runs.js';
import { bucketThrottle, dcmPitchError, dcmYawError, fitHarmonicTransfer, notchContinuous, notchDepth, pdLaw } from './references_regulateur.js';

const sci = (v: number, d = 3) => (Number.isFinite(v) ? v.toExponential(d) : String(v));
function rowMax(label: string, measured: number, limit: number, unit: string, reference?: string): VerifRow {
  const ok = Math.abs(measured) <= limit;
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

type Obs = Parameters<GravityTurnController['compute']>[0];
const mkObs = (t: number, c: Float64Array, omega: [number, number, number] = [0, 0, 0], extra: Partial<Obs> = {}): Obs =>
  ({ t, phase: 'ascent', altM: 2000, qDynPa: 0, massKg: 1e5, cBNed: c, omegaB: Float64Array.from(omega), vNed: Float64Array.from([0, 0, 0]), mach: 0.3, ...extra }) as unknown as Obs;
const mkCmd = () => ({ betaPitchRad: 0, betaYawRad: 0, throttle: 1 });

/** Appels dans l'ordre d'un pas RK4 du noyau : k1 à t₀ (sans avance), k2 à t₀ + h/2, k3 au même instant (sans avance), k4 à t₀ + h. */
function rk4Calls(t0: number, h: number): number[] {
  return [t0 + 1e-12 * h, t0 + h / 2, t0 + h / 2, t0 + h];
}

// ------------------------------------------------------------------------------------------------------------------ coupe-bande
function runNotch(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const charts: VerifChart[] = [];
  const f0 = 2.35;
  const zn = 0.018;
  const zd = 1.25;
  const amp = 0.01;
  /** Gain/phase du fondamental pour CHACUN des 4 appels d'un pas RK4 (k1..k4) ; voie tangage ou lacet. */
  const measureAll = (f: number, h: number, nSteps: number, axis: 'pitch' | 'yaw' = 'pitch') => {
    const ctrl = new GravityTurnController({ kp: 1, kd: 0, ki: 0, useNotch: true, notchF0Hz: f0, notchZetaNum: zn, notchZetaDen: zd, betaMaxDeg: 60, tKickS: 1e9, stateflowEnabled: false } as never);
    ctrl.reset();
    const w = 2 * Math.PI * f;
    const ts: number[][] = [[], [], [], []];
    const ys: number[][] = [[], [], [], []];
    const out = mkCmd();
    for (let s = 0; s < nSteps; s += 1) {
      const t0s = s * h;
      rk4Calls(t0s, h).forEach((t, idx) => {
        const e = amp * Math.sin(w * t);
        ctrl.compute(mkObs(t, axis === 'pitch' ? dcmPitchError(e) : dcmYawError(e)), out as never);
        ts[idx]!.push(t);
        ys[idx]!.push(-(axis === 'pitch' ? out.betaPitchRad : out.betaYawRad));
      });
    }
    return ts.map((t, i) => fitHarmonicTransfer(t, ys[i]!, w, amp));
  };
  const measure = (f: number, h: number, nSteps: number) => measureAll(f, h, nSteps)[3]!;
  // 1. les QUATRE appels d'un pas RK4 de 4 ms : profondeur à f₀, gain et phase de 0,5 à 8 Hz (le coupe-bande avance deux fois h/2 ; k1 et k3 réévaluent sans avancer)
  const freqs = [0.5, 1, 1.8, f0, 3.2, 5, 8];
  let eDepth = 0;
  let eGain = 0;
  let ePhase = 0;
  const gm: number[] = [];
  const gr: number[] = [];
  const perCall: number[] = [0, 0, 0, 0];
  for (const f of freqs) {
    const all = measureAll(f, 0.004, Math.round(Math.max(8 / f, 4) / 0.004));
    const r = notchContinuous(f0, zn, zd, f);
    gm.push(all[3]!.gain);
    gr.push(r.gain);
    all.forEach((m, i) => {
      const eg = Math.abs(m.gain / r.gain - 1);
      perCall[i] = Math.max(perCall[i]!, eg);
      if (Math.abs(f - f0) < 1e-9) eDepth = Math.max(eDepth, eg);
      else {
        eGain = Math.max(eGain, eg);
        ePhase = Math.max(ePhase, Math.abs(m.phaseDeg - r.phaseDeg));
      }
    });
  }
  rows.push(rowMax(tr(`Profondeur du creux à f₀ = ${f0} Hz (ζ_n = ${zn}, ζ_d = ${zd}) sur les QUATRE appels d'un pas RK4 de 4 ms : écart relatif max à ζ_n/ζ_d = ${notchDepth(zn, zd).toFixed(5)}`, `Notch depth at f₀ = ${f0} Hz (ζ_n = ${zn}, ζ_d = ${zd}) over the FOUR calls of a 4 ms RK4 step: maximum relative deviation from ζ_n/ζ_d = ${notchDepth(zn, zd).toFixed(5)}`), eDepth, 0.02, tr('(relatif)', '(relative)'), tr('prégauchissement : la transformée bilinéaire est calée sur f₀. Première version de l\'épreuve : seul k4 était mesuré ; la revue indépendante a montré que k1 et k3 utilisaient un pas de 4 ms en dur (creux 2 fois trop peu profond à h = 4 ms, 11 fois à 20 ms) : corrigé dans le régulateur', 'prewarping: the bilinear transform is tuned on f₀. First version of the test: only k4 was measured; the independent review showed that k1 and k3 used a hard-coded 4 ms step (notch 2 times too shallow at h = 4 ms, 11 times at 20 ms): fixed in the controller')));
  rows.push(rowMax(tr('Gain du coupe-bande de 0,5 à 8 Hz (hors f₀), quatre appels : régulateur contre formule continue exacte', 'Notch filter gain from 0.5 to 8 Hz (excluding f₀), four calls: controller against exact continuous formula'), eGain, 0.02, tr('(relatif)', '(relative)'), tr(`tolérance 2 % fixée avant la mesure ; écart max par appel k1..k4 : ${perCall.map((v) => (v * 100).toFixed(2) + ' %').join(', ')}`, `2 % tolerance set before the measurement; max deviation per call k1..k4: ${perCall.map((v) => (v * 100).toFixed(2) + " %").join(", ")}`)));
  rows.push(rowMax(tr('Phase du coupe-bande de 0,5 à 8 Hz (hors f₀), quatre appels : régulateur contre formule continue exacte', 'Notch filter phase from 0.5 to 8 Hz (excluding f₀), four calls: controller against exact continuous formula'), ePhase, 2, '°', tr('tolérance 2° fixée avant la mesure', '2° tolerance set before the measurement')));
  charts.push({ title: tr('Gain du coupe-bande : régulateur (pas de 4 ms, appel k4) et formule continue', 'Notch filter gain: controller (4 ms step, call k4) and continuous formula'), xLabel: 'f [Hz]', yLabel: '|H|', series: [{ name: tr('régulateur', 'controller'), x: freqs, y: gm, markers: true }, { name: tr('formule continue', 'continuous formula'), x: freqs, y: gr, dashed: true }] });
  // 1 bis. voie de lacet (état de filtre distinct)
  {
    const all = measureAll(f0, 0.004, Math.round(8 / f0 / 0.004), 'yaw');
    const e = Math.max(...all.map((m) => Math.abs(m.gain / notchDepth(zn, zd) - 1)));
    rows.push(rowMax(tr('Voie de LACET : profondeur du creux à f₀, quatre appels', 'YAW channel: notch depth at f₀, four calls'), e, 0.02, tr('(relatif)', '(relative)'), tr('le filtre de lacet a son propre état (la revue a montré qu\'un état de lacet remis à zéro n\'était pas détecté)', 'the yaw filter has its own state (the review showed that a zeroed yaw state went undetected)')));
  }
  // 2. dépendance au pas : 4, 10 et 20 ms
  const dep: string[] = [];
  let e10 = 0;
  for (const h of [0.004, 0.01, 0.02]) {
    let e = 0;
    for (const f of [1.8, f0, 3.2, 5]) {
      for (const m of measureAll(f, h, Math.round(Math.max(8 / f, 4) / h))) e = Math.max(e, Math.abs(m.gain / notchContinuous(f0, zn, zd, f).gain - 1));
    }
    if (h === 0.01) e10 = e;
    dep.push(tr(`h = ${h * 1000} ms : ${(e * 100).toFixed(1)} %`, `h = ${h * 1000} ms: ${(e * 100).toFixed(1)} %`));
  }
  rows.push(rowMax(tr('Écart de gain maximal (1,8 Hz à 5 Hz, f₀ inclus, quatre appels) au pas de 10 ms', 'Maximum gain deviation (1.8 Hz to 5 Hz, f₀ included, four calls) at the 10 ms step'), e10, 0.05, tr('(relatif)', '(relative)'), tr(`selon le pas : ${dep.join(' ; ')} ; le pas de 20 ms (noyau sans flexion) déforme sensiblement le filtre (Tustin avec dt = 10 ms) : critère de 5 % seulement jusqu'à 10 ms`, `by step: ${dep.join("; ")}; the 20 ms step (kernel without flexibility) noticeably distorts the filter (Tustin with dt = 10 ms): 5 % criterion only up to 10 ms`)));
  // 2 bis. coupe-bande CONTINU du modèle de marges (BiquadNotchFilter, forme canonique contrôlable) contre la même formule
  {
    const filt = new BiquadNotchFilter(f0, zn, zd);
    let eC = 0;
    for (const f of [0.5, 1, 1.8, f0, 3.2, 5, 8]) {
      const w = 2 * Math.PI * f;
      const dt = 1e-4;
      const T = Math.max(8 / f, 4);
      let z1 = 0, z2 = 0;
      const ts: number[] = [];
      const ys: number[] = [];
      const d = new Float64Array(2);
      const rhs = (a1: number, a2: number, u: number): [number, number, number] => { const y = filt.rhsAndOutput(a1, a2, u, d, 0); return [d[0]!, d[1]!, y]; };
      for (let k = 0; k < Math.round(T / dt); k += 1) {
        const t = k * dt;
        const u1 = Math.sin(w * t), u2 = Math.sin(w * (t + dt / 2)), u3 = Math.sin(w * (t + dt));
        const k1 = rhs(z1, z2, u1);
        const k2 = rhs(z1 + (dt / 2) * k1[0], z2 + (dt / 2) * k1[1], u2);
        const k3 = rhs(z1 + (dt / 2) * k2[0], z2 + (dt / 2) * k2[1], u2);
        const k4 = rhs(z1 + dt * k3[0], z2 + dt * k3[1], u3);
        z1 += (dt / 6) * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]);
        z2 += (dt / 6) * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]);
        if (k % 10 === 0) { ts.push(t + dt); ys.push(rhs(z1, z2, u3)[2]); }
      }
      const m = fitHarmonicTransfer(ts, ys, w, 1);
      eC = Math.max(eC, Math.abs(m.gain / notchContinuous(f0, zn, zd, f).gain - 1));
    }
    rows.push(rowMax(tr('Coupe-bande continu du modèle de marges (BiquadNotchFilter, RK4 à 0,1 ms) de 0,5 à 8 Hz contre la formule continue', 'Continuous notch filter of the margins model (BiquadNotchFilter, RK4 at 0.1 ms) from 0.5 to 8 Hz against the continuous formula'), eC, 0.01, tr('(relatif)', '(relative)'), tr('même fonction de transfert que celle du régulateur discret : les marges (fiche 64) sont calculées avec le filtre continu, le vol avec le filtre discret', 'same transfer function as the discrete controller: margins (note 64) are computed with the continuous filter, flight with the discrete filter')));
  }
  // 3. mutants : ζ permutés, f₀ décalée
  let killed = 0;
  const mutants: [string, number, number, number][] = [[tr('ζ_n et ζ_d permutés', 'ζ_n and ζ_d swapped'), f0, zd, zn], [tr('f₀ ×1,2', 'f₀ ×1.2'), 1.2 * f0, zn, zd], [tr('profondeur ×3 (ζ_n ×3)', 'depth ×3 (ζ_n ×3)'), f0, 3 * zn, zd]];
  const det: string[] = [];
  for (const [name, mf0, mzn, mzd] of mutants) {
    const m = measure(f0, 0.004, Math.round(8 / f0 / 0.004));
    const r = notchContinuous(mf0, mzn, mzd, f0);
    const dev = Math.abs(m.gain / r.gain - 1);
    if (dev > 0.02) killed += 1;
    det.push(`${name} : ${(dev * 100).toFixed(0)} %`);
  }
  rows.push({ label: tr('Mutants de la RÉFÉRENCE détectés par le critère de profondeur (2 %)', 'REFERENCE mutants detected by the depth criterion (2 %)'), value: tr(`${killed} / ${mutants.length} — ${det.join(' ; ')}`, `${killed} / ${mutants.length} — ${det.join("; ")}`), tolerance: tr('tous tués', 'all killed'), margin: killed === mutants.length ? tr('tous', 'all') : tr('survivants', 'survivors'), verdict: killed === mutants.length ? 'pass' : 'fail' });
  return finish('reg-notch', t0, rows, charts);
}

// ------------------------------------------------------------------------------------------------------------------------ loi PD+I
function runLaw(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const kp = 3.2;
  const kd = 2.1;
  const ki = 0.5;
  const betaMax = 6 * (Math.PI / 180);
  const mk = () => new GravityTurnController({ kp, kd, ki, useNotch: false, betaMaxDeg: 6, tKickS: 1e9, stateflowEnabled: false, integralLimitRad: 0.08 } as never);
  let eMax = 0;
  let n = 0;
  for (const e of [-0.04, -0.01, 0.003, 0.02, 0.05]) {
    for (const w of [-0.3, 0, 0.1, 0.5]) {
      const c = mk();
      c.reset();
      const out = mkCmd();
      // pitch : premier appel (aucune avance : intégrale nulle)
      c.compute(mkObs(1, dcmPitchError(e), [0, w, 0]), out as never);
      const refP = pdLaw(kp, kd, 0, e, w, 0, betaMax);
      // lacet
      const c2 = mk();
      c2.reset();
      const out2 = mkCmd();
      c2.compute(mkObs(1, dcmYawError(e), [0, 0, w]), out2 as never);
      const refY = pdLaw(kp, kd, 0, e, w, 0, betaMax);
      eMax = Math.max(eMax, Math.abs(out.betaPitchRad - refP), Math.abs(out2.betaYawRad - refY));
      n += 2;
    }
  }
  rows.push(rowMax(tr('Loi PD du régulateur (4 gains non nuls, 20 combinaisons erreur × vitesse angulaire, tangage ET lacet, saturation ±6° incluse) contre u = −(k_p e − k_d ω) écrit ici', 'PD law of the controller (4 non-zero gains, 20 combinations of error × angular rate, pitch AND yaw, ±6° saturation included) against u = −(k_p e − k_d ω) written here'), eMax, 1e-12, 'rad', tr(`${n} sorties ; e = angle entre l'axe du corps et la cible verticale mesuré dans le plan, ω = vitesse angulaire du corps`, `${n} outputs; e = angle between the body axis and the vertical target measured in the plane, ω = body angular rate`)));
  // signe : un écart positif (nez trop incliné) donne une commande négative ; la vitesse angulaire amortit
  const cs = mk(); cs.reset(); const o = mkCmd(); cs.compute(mkObs(1, dcmPitchError(0.02), [0, 0, 0]), o as never);
  const cd = mk(); cd.reset(); const od = mkCmd(); cd.compute(mkObs(1, dcmPitchError(0), [0, 0.1, 0]), od as never);
  rows.push({ label: tr('Signes : erreur de tangage +0,02 rad (ω = 0) puis vitesse +0,1 rad/s (erreur nulle)', 'Signs: pitch error +0.02 rad (ω = 0) then rate +0.1 rad/s (zero error)'), value: tr(`β = ${o.betaPitchRad.toExponential(3)} rad puis ${od.betaPitchRad.toExponential(3)} rad`, `β = ${o.betaPitchRad.toExponential(3)} rad then ${od.betaPitchRad.toExponential(3)} rad`), tolerance: tr('β < 0 puis β > 0', 'β < 0 then β > 0'), margin: o.betaPitchRad < 0 && od.betaPitchRad > 0 ? tr('signes conformes', 'signs correct') : tr('signes inversés', 'signs inverted'), verdict: o.betaPitchRad < 0 && od.betaPitchRad > 0 ? 'pass' : 'fail', reference: tr('la dérivée porte sur la vitesse mesurée (ė = −ω) : −k_p e + k_d ω', 'the derivative acts on the measured rate (ė = −ω): −k_p e + k_d ω') });
  // signe PHYSIQUE : avec la convention du noyau (F_z = −T sin β_p, M_y = l·F_z ; F_y = T sin β_y, M_z = −l·F_y) la commande doit produire un couple qui RAMÈNE l'axe vers la cible
  const T = 1e6;
  const lEx = 25;
  const cp = mk(); cp.reset(); const op = mkCmd(); cp.compute(mkObs(1, dcmPitchError(0.02)), op as never);
  const cy = mk(); cy.reset(); const oy = mkCmd(); cy.compute(mkObs(1, dcmYawError(0.02)), oy as never);
  const my = lEx * (-T * Math.sin(op.betaPitchRad));
  const mz = -lEx * (T * Math.sin(oy.betaYawRad));
  rows.push({ label: tr('Signe physique de la boucle : couple de tuyère produit par la commande pour une erreur de +0,02 rad (convention du noyau : M_y = l·(−T sin β_p), M_z = −l·T sin β_y)', 'Physical sign of the loop: nozzle torque produced by the command for an error of +0.02 rad (kernel convention: M_y = l·(−T sin β_p), M_z = −l·T sin β_y)'), value: tr(`tangage M_y = ${my.toExponential(2)} N·m ; lacet M_z = ${mz.toExponential(2)} N·m`, `pitch M_y = ${my.toExponential(2)} N·m; yaw M_z = ${mz.toExponential(2)} N·m`), tolerance: tr('même signe que l\'erreur (couple de rappel)', 'same sign as the error (restoring torque)'), margin: my > 0 && mz > 0 ? tr('rappel dans les deux plans', 'restoring in both planes') : tr('couple destabilisant', 'destabilizing torque'), verdict: my > 0 && mz > 0 ? 'pass' : 'fail', reference: tr('une rotation positive autour de y fait basculer x vers −z (ePitch > 0) ; une rotation positive autour de z le fait basculer vers +y (eYaw > 0)', 'a positive rotation about y tips x toward −z (ePitch > 0); a positive rotation about z tips it toward +y (eYaw > 0)') });
  // saturation
  const csat = mk(); csat.reset(); const os = mkCmd(); csat.compute(mkObs(1, dcmPitchError(0.5), [0, 0, 0]), os as never);
  rows.push(rowMax(tr('Saturation : erreur de 0,5 rad → |β| = β_max', 'Saturation: error of 0.5 rad → |β| = β_max'), Math.abs(Math.abs(os.betaPitchRad) - betaMax), 1e-12, 'rad'));
  // intégrale : accumulation e·dt et anti-emballement à ±0,08 rad·s
  const ci = mk(); ci.reset(); const oi = mkCmd();
  let t = 0;
  const dtI = 0.01;
  ci.compute(mkObs(t, dcmPitchError(0.01)), oi as never);
  for (let k = 0; k < 100; k += 1) { t += dtI; ci.compute(mkObs(t, dcmPitchError(0.01)), oi as never); }
  const intExp = 0.01 * 1.0; // ∫ e dt sur 1 s
  const refI = pdLaw(kp, kd, ki, 0.01, 0, intExp, betaMax);
  rows.push(rowMax(tr('Intégrale : e = 0,01 rad pendant 1 s (100 appels à 10 ms) : sortie contre −(k_p e + k_i ∫e dt) avec ∫e dt = 0,01 rad·s', 'Integral: e = 0.01 rad for 1 s (100 calls at 10 ms): output against −(k_p e + k_i ∫e dt) with ∫e dt = 0.01 rad·s'), Math.abs(oi.betaPitchRad - refI), 1e-9, 'rad', tr('les appels avancent à chaque pas de temps ; intégrale par rectangles à droite', 'calls advance at each time step; integral by right-hand rectangles')));
  const cw = mk(); cw.reset(); const ow = mkCmd(); t = 0;
  cw.compute(mkObs(t, dcmPitchError(0.3)), ow as never);
  for (let k = 0; k < 2000; k += 1) { t += 0.05; cw.compute(mkObs(t, dcmPitchError(0.3)), ow as never); }
  const ref0 = pdLaw(kp, kd, ki, 0.3, 0, 0.08, 1e9); // intégrale bornée à 0,08 rad·s, sans saturation de sortie pour isoler
  const uInt = -(kp * 0.3 + ki * 0.08);
  rows.push({ label: tr('Anti-emballement de l\'intégrale : erreur de 0,3 rad pendant 100 s', 'Integral anti-windup: error of 0.3 rad for 100 s'), value: tr(`${(-ow.betaPitchRad).toFixed(5)} (saturé à β_max = ${betaMax.toFixed(5)} rad) ; sans saturation la sortie serait ${(-uInt).toFixed(4)}`, `${(-ow.betaPitchRad).toFixed(5)} (saturated at β_max = ${betaMax.toFixed(5)} rad); without saturation the output would be ${(-uInt).toFixed(4)}`), reference: tr('la saturation de sortie masque l\'intégrale ; ∫e est bornée à 0,08 rad·s (integralLimitRad) : voir la ligne suivante', 'output saturation masks the integral; ∫e is bounded to 0.08 rad·s (integralLimitRad): see next row'), verdict: 'info' });
  void ref0;
  const cw2 = new GravityTurnController({ kp: 0, kd: 0, ki, useNotch: false, betaMaxDeg: 60, tKickS: 1e9, stateflowEnabled: false, integralLimitRad: 0.08 } as never);
  cw2.reset(); const ow2 = mkCmd(); t = 0;
  cw2.compute(mkObs(t, dcmPitchError(0.3)), ow2 as never);
  for (let k = 0; k < 2000; k += 1) { t += 0.05; cw2.compute(mkObs(t, dcmPitchError(0.3)), ow2 as never); }
  rows.push(rowMax(tr('Anti-emballement isolé (k_p = k_d = 0) : |β| = k_i × 0,08 rad·s', 'Isolated anti-windup (k_p = k_d = 0): |β| = k_i × 0.08 rad·s'), Math.abs(Math.abs(ow2.betaPitchRad) - ki * 0.08), 1e-12, 'rad'));
  // anti-emballement sur la voie de LACET (la revue : un mutant sur cette voie n'était pas détecté)
  {
    const cy = new GravityTurnController({ kp: 0, kd: 0, ki, useNotch: false, betaMaxDeg: 60, tKickS: 1e9, stateflowEnabled: false, integralLimitRad: 0.08 } as never);
    cy.reset(); const oy = mkCmd(); let ty = 0;
    cy.compute(mkObs(ty, dcmYawError(0.3)), oy as never);
    for (let k = 0; k < 2000; k += 1) { ty += 0.05; cy.compute(mkObs(ty, dcmYawError(0.3)), oy as never); }
    rows.push(rowMax(tr('Anti-emballement de l\'intégrale sur la voie de LACET (k_p = k_d = 0) : |β| = k_i × 0,08 rad·s', 'Integral anti-windup on the YAW channel (k_p = k_d = 0): |β| = k_i × 0.08 rad·s'), Math.abs(Math.abs(oy.betaYawRad) - ki * 0.08), 1e-12, 'rad'));
  }
  // creux de poussée
  let eT = 0;
  for (const q of [0, 10_000, 20_000, 22_000, 25_000, 28_000, 30_000, 34_000, 60_000]) {
    const c = new GravityTurnController({ kp: 1, kd: 1, qBucketStartPa: 20_000, qLimitPa: 30_000, throttleMin: 0.6, tBucketEndS: 75, tKickS: 1e9 } as never);
    c.reset();
    const o2 = mkCmd();
    c.compute(mkObs(10, dcmPitchError(0), [0, 0, 0], { qDynPa: q }), o2 as never);
    eT = Math.max(eT, Math.abs(o2.throttle - bucketThrottle(q, 20_000, 30_000, 0.6)));
  }
  rows.push(rowMax(tr('Loi de poussée en creux de Max-Q (q de 0 à 60 kPa) contre 1 − (q − q₀)/(q_lim − q₀)·(1 − γ_min), planchée à γ_min', 'Max-Q throttle bucket law (q from 0 to 60 kPa) against 1 − (q − q₀)/(q_lim − q₀)·(1 − γ_min), floored at γ_min'), eT, 1e-12, ''));
  // mutants de la référence PD
  const mutPD: [string, (e: number, w: number) => number][] = [
    [tr('signe du terme dérivé inversé', 'derivative term sign inverted'), (e, w) => Math.max(-betaMax, Math.min(betaMax, -(kp * e + kd * w)))],
    [tr('k_d permuté avec k_p', 'k_d swapped with k_p'), (e, w) => Math.max(-betaMax, Math.min(betaMax, -(kd * e - kp * w)))],
    [tr('sans saturation', 'no saturation'), (e, w) => -(kp * e - kd * w)],
  ];
  let killed = 0;
  const det: string[] = [];
  for (const [name, f] of mutPD) {
    let dev = 0;
    for (const e of [0.003, 0.02, 0.05]) for (const w of [-0.3, 0.1, 0.5]) {
      const c = mk(); c.reset(); const oo = mkCmd(); c.compute(mkObs(1, dcmPitchError(e), [0, w, 0]), oo as never);
      dev = Math.max(dev, Math.abs(oo.betaPitchRad - f(e, w)));
    }
    if (dev > 1e-6) killed += 1;
    det.push(`${name} : ${dev.toExponential(1)}`);
  }
  rows.push({ label: tr('Mutants de la RÉFÉRENCE de la loi PD détectés (écart > 10⁻⁶ rad)', 'REFERENCE mutants of the PD law detected (deviation > 10⁻⁶ rad)'), value: tr(`${killed} / ${mutPD.length} — ${det.join(' ; ')}`, `${killed} / ${mutPD.length} — ${det.join("; ")}`), tolerance: tr('tous tués', 'all killed'), margin: killed === mutPD.length ? tr('tous', 'all') : tr('survivants', 'survivors'), verdict: killed === mutPD.length ? 'pass' : 'fail' });
  return finish('reg-loi', t0, rows, []);
}

// ------------------------------------------------------------------------------------------------------ cartographie et autorité
function runSchedule(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const sched = [
    { tS: 0, kp: 2, kd: 1, ki: 0, notchF0Hz: 2 },
    { tS: 10, kp: 4, kd: 3, ki: 0, notchF0Hz: 3 },
    { tS: 20, kp: 3, kd: 2, ki: 0, notchF0Hz: 2.5 },
  ];
  const mk = (extra: object = {}) => new GravityTurnController({ kp: 1, kd: 1, ki: 0, gainScheduleEnabled: true, gainSchedule: sched, stateflowEnabled: false, useNotch: false, betaMaxDeg: 60, tKickS: 1e9, ...extra } as never);
  // interpolation linéaire en temps : sortie = −(kp(t)·e − kd(t)·ω) pour e = 0,01, ω = 0,05
  let e1 = 0;
  const kpAt = (t: number) => (t <= 0 ? 2 : t >= 20 ? 3 : t <= 10 ? 2 + (2 * t) / 10 : 4 - (t - 10) / 10);
  const kdAt = (t: number) => (t <= 0 ? 1 : t >= 20 ? 2 : t <= 10 ? 1 + (2 * t) / 10 : 3 - (t - 10) / 10);
  for (const t of [0, 2.5, 5, 9.99, 10, 14, 19.5, 25]) {
    const c = mk(); c.reset(); const o = mkCmd();
    c.compute(mkObs(t, dcmPitchError(0.01), [0, 0.05, 0]), o as never);
    e1 = Math.max(e1, Math.abs(o.betaPitchRad - -(kpAt(t) * 0.01 - kdAt(t) * 0.05)));
  }
  rows.push(rowMax(tr('Cartographie de gains (3 points à 0, 10 et 20 s, interpolation linéaire en temps) : sortie à 8 instants contre −(k_p(t) e − k_d(t) ω)', 'Gain schedule (3 points at 0, 10 and 20 s, linear interpolation in time): output at 8 instants against −(k_p(t) e − k_d(t) ω)'), e1, 1e-12, 'rad'));
  // autorité : gains ∝ μ_ref/μ, bornés à [0,15 ; 2,2] (butée basse 0,25 avant le 13/12, fiche 88), lissés (constante de temps 0,6 s)
  const ca = new GravityTurnController({ kp: 2, kd: 1, ki: 0, authorityGainScheduling: true, useNotch: false, betaMaxDeg: 60, tKickS: 1e9, stateflowEnabled: false } as never);
  ca.reset();
  const oa = mkCmd();
  ca.compute(mkObs(0, dcmPitchError(0.01), [0, 0, 0], { controlAuthorityRadS2: 4 }), oa as never); // référence μ_ref = 4
  const u0 = -oa.betaPitchRad;
  let t = 0;
  const dt = 0.005;
  const sc: number[] = [];
  const tt: number[] = [];
  for (let k = 0; k < 2000; k += 1) {
    t += dt;
    ca.compute(mkObs(t, dcmPitchError(0.01), [0, 0, 0], { controlAuthorityRadS2: 8 }), oa as never); // autorité doublée : échelle cible 0,5
    sc.push((-oa.betaPitchRad) / u0);
    tt.push(t);
  }
  const finalScale = sc[sc.length - 1]!;
  rows.push(rowMax(tr('Autorité doublée (μ de 4 à 8) : échelle des gains après 10 s contre μ_ref/μ = 0,5', 'Authority doubled (μ from 4 to 8): gain scale after 10 s against μ_ref/μ = 0.5'), finalScale / 0.5 - 1, 0.01, tr('(relatif)', '(relative)'), tr('borne [0,15 ; 2,2] ; constante de temps de lissage α = dt/(0,6 + dt)', 'bound [0.15; 2.2]; smoothing time constant α = dt/(0.6 + dt)')));
  const i63 = sc.findIndex((v) => v <= 1 - (1 - 0.5) * 0.632);
  const tau = tt[i63]!;
  rows.push(rowMax(tr('Constante de temps du lissage : temps pour parcourir 63,2 % de l\'écart contre 0,6 s (appels toutes les 5 ms)', 'Smoothing time constant: time to cover 63.2 % of the gap against 0.6 s (calls every 5 ms)'), tau / 0.6 - 1, 0.03, tr('(relatif)', '(relative)'), tr('critère de 10 % avec une grille de 50 ms dans la première version : la revue a noté qu\'il ne distinguait pas 0,6 s de 0,65 s ; resserré à 3 % avec 5 ms', '10 % criterion with a 50 ms grid in the first version: the review noted it could not tell 0.6 s from 0.65 s; tightened to 3 % with 5 ms')));
  const cb = new GravityTurnController({ kp: 2, kd: 1, ki: 0, authorityGainScheduling: true, useNotch: false, betaMaxDeg: 60, tKickS: 1e9, stateflowEnabled: false } as never);
  cb.reset();
  const ob = mkCmd();
  cb.compute(mkObs(0, dcmPitchError(0.01), [0, 0, 0], { controlAuthorityRadS2: 4 }), ob as never);
  for (let k = 0; k < 400; k += 1) cb.compute(mkObs(0.05 * (k + 1), dcmPitchError(0.01), [0, 0, 0], { controlAuthorityRadS2: 40 }), ob as never);
  rows.push(rowMax(tr('Autorité ×10 : échelle plancher 0,15 (et non 0,1) — butée abaissée de 0,25 à 0,15 le 13/12 (fiche 88)', 'Authority ×10: floor scale 0.15 (not 0.1) — floor lowered from 0.25 to 0.15 on 12/13 (note 88)'), -ob.betaPitchRad / u0 - AUTHORITY_SCALE_MIN, 1e-3, '', tr('plancher du code', 'code floor')));
  // plafond 2,2 (autorité ÷ 10)
  const cc = new GravityTurnController({ kp: 2, kd: 1, ki: 0, authorityGainScheduling: true, useNotch: false, betaMaxDeg: 60, tKickS: 1e9, stateflowEnabled: false } as never);
  cc.reset();
  const oc = mkCmd();
  cc.compute(mkObs(0, dcmPitchError(0.01), [0, 0, 0], { controlAuthorityRadS2: 40 }), oc as never);
  const uc0 = -oc.betaPitchRad;
  for (let k = 0; k < 2000; k += 1) cc.compute(mkObs(0.05 * (k + 1), dcmPitchError(0.01), [0, 0, 0], { controlAuthorityRadS2: 4 }), oc as never);
  rows.push(rowMax(tr('Autorité ÷10 : échelle plafond 2,2 (borne haute)', 'Authority ÷10: ceiling scale 2.2 (upper bound)'), -oc.betaPitchRad / uc0 - 2.2, 1e-3, '', tr('la revue avait montré que ce plafond n\'était pas exercé', 'the review had shown that this ceiling was not exercised')));
  // mutant : lissage absent
  rows.push({ label: tr('Mutant : l\'échelle ne serait pas lissée (saut immédiat à 0,5)', 'Mutant: the scale would not be smoothed (immediate jump to 0.5)'), value: tr(`échelle après 0,05 s = ${sc[0]!.toFixed(3)}`, `scale after 0.05 s = ${sc[0]!.toFixed(3)}`), tolerance: tr('entre 0,5 et 1 exclus', 'between 0.5 and 1 exclusive'), margin: sc[0]! > 0.55 ? tr('lissage présent', 'smoothing present') : tr('saut', 'jump'), verdict: sc[0]! > 0.55 ? 'pass' : 'fail' });
  const charts: VerifChart[] = [{ title: tr('Échelle des gains après un doublement de l\'autorité (cible 0,5, constante de temps 0,6 s)', 'Gain scale after a doubling of authority (target 0.5, time constant 0.6 s)'), xLabel: 't [s]', yLabel: tr('échelle', 'scale'), series: [{ name: tr('régulateur', 'controller'), x: tt, y: sc }, { name: tr('cible 0,5 + (1 − 0,5)e^(−t/0,6)', 'target 0.5 + (1 − 0.5)e^(−t/0.6)'), x: tt, y: tt.map((x) => 0.5 + 0.5 * Math.exp(-x / 0.6)), dashed: true }] }];
  return finish('reg-planification', t0, rows, charts);
}

// ------------------------------------------------------------------------------------------------------------------ pitch program
function runKick(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const kickDeg = 5;
  const tKick = 12;
  const dur = 10;
  const mk = () => new GravityTurnController({ kp: 3, kd: 2, ki: 0, useNotch: false, betaMaxDeg: 60, tKickS: tKick, kickDeg, kickDurationS: dur, azimuthDeg: 90, stateflowEnabled: false } as never);
  // le véhicule PIQUE exactement la direction cible à chaque instant : la commande doit s'annuler. Cible : tilt(t) = kick·min((t − tKick)/dur, 1) vers l'est
  let e = 0;
  for (const t of [5, 12, 14, 17, 21, 22, 40]) {
    const tilt = t <= tKick ? 0 : (kickDeg * Math.PI / 180) * Math.min((t - tKick) / dur, 1);
    // cible NED : (0, sin tilt, −cos tilt) (azimut 90° = est) ; matrice dont l'axe x du corps = cible, y = nord, z = x × y
    const dir = [0, Math.sin(tilt), -Math.cos(tilt)];
    const xb = dir;
    const yb = [1, 0, 0];
    const zb = [xb[1]! * yb[2]! - xb[2]! * yb[1]!, xb[2]! * yb[0]! - xb[0]! * yb[2]!, xb[0]! * yb[1]! - xb[1]! * yb[0]!];
    const c = Float64Array.from([...xb, ...yb, ...zb]);
    const ctrl = mk();
    ctrl.reset();
    const o = mkCmd();
    ctrl.compute(mkObs(t, c, [0, 0, 0], { vNed: Float64Array.from([0, 0, 0]) }), o as never);
    e = Math.max(e, Math.abs(o.betaPitchRad), Math.abs(o.betaYawRad));
  }
  rows.push(rowMax(tr('Programme de tangage (pitchover linéaire de 5° en 10 s à partir de 12 s, vers l\'est) : commande quand le corps est exactement sur la cible, à 7 instants', 'Pitch program (linear 5° pitchover over 10 s starting at 12 s, toward the east): command when the body is exactly on target, at 7 instants'), e, 1e-9, 'rad', tr('la cible est la direction verticale basculée de tilt(t) = kick·min((t − t_kick)/durée, 1) vers l\'azimut 90° ; vitesse nulle', 'the target is the vertical direction tilted by tilt(t) = kick·min((t − t_kick)/duration, 1) toward azimuth 90°; zero velocity')));
  // par ailleurs : une consigne décalée de 1° donne une commande de signe opposé à l'écart
  const tilt = (kickDeg * Math.PI / 180) * 0.5;
  const dir = [0, Math.sin(tilt), -Math.cos(tilt)];
  const xb = [0, 0, -1]; // corps vertical : la cible est à droite (est) de l'axe
  const yb = [1, 0, 0];
  const zb = [xb[1]! * yb[2]! - xb[2]! * yb[1]!, xb[2]! * yb[0]! - xb[0]! * yb[2]!, xb[0]! * yb[1]! - xb[1]! * yb[0]!];
  void dir;
  const ctrl = mk(); ctrl.reset(); const o = mkCmd();
  ctrl.compute(mkObs(17, Float64Array.from([...xb, ...yb, ...zb])), o as never);
  const eYawExpected = tilt; // erreur de lacet = angle de la cible par rapport à l'axe du corps (axe y du corps = nord)
  rows.push({ label: tr('Corps vertical à 17 s (cible inclinée de 2,5° vers l\'est) : erreur ressentie et commande', 'Vertical body at 17 s (target tilted 2.5° toward the east): perceived error and command'), value: tr(`β_tangage = ${o.betaPitchRad.toExponential(3)}, β_lacet = ${o.betaYawRad.toExponential(3)} (|e| attendu = ${(eYawExpected).toFixed(5)} rad, k_p = 3)`, `β_pitch = ${o.betaPitchRad.toExponential(3)}, β_yaw = ${o.betaYawRad.toExponential(3)} (expected |e| = ${(eYawExpected).toFixed(5)} rad, k_p = 3)`), reference: tr('une des deux voies porte l\'erreur (l\'est est l\'axe z ou y du corps selon la convention) ; son module doit valoir k_p·|e|', 'one of the two channels carries the error (east is the body z or y axis depending on the convention); its magnitude must equal k_p·|e|'), tolerance: '|β| = k_p·e', margin: Math.abs(Math.hypot(o.betaPitchRad, o.betaYawRad) - 3 * eYawExpected) < 1e-9 ? tr('exact', 'exact') : tr('écart', 'deviation'), verdict: Math.abs(Math.hypot(o.betaPitchRad, o.betaYawRad) - 3 * eYawExpected) < 1e-9 ? 'pass' : 'fail' });
  // suivi de la vitesse (virage gravitaire) : le basculement fini, la cible reste la direction du basculement tant que la vitesse est plus verticale qu'elle (cône), puis suit la vitesse
  {
    const bodyAligned = (tiltRad: number) => {
      const xb = [0, Math.sin(tiltRad), -Math.cos(tiltRad)];
      const yb = [1, 0, 0];
      const zb = [xb[1]! * yb[2]! - xb[2]! * yb[1]!, xb[2]! * yb[0]! - xb[0]! * yb[2]!, xb[0]! * yb[1]! - xb[1]! * yb[0]!];
      return Float64Array.from([...xb, ...yb, ...zb]);
    };
    const deg = Math.PI / 180;
    const run = (bodyTiltDeg: number, velTiltDeg: number) => {
      const c = mk();
      c.reset();
      const o = mkCmd();
      c.compute(mkObs(40, bodyAligned(bodyTiltDeg * deg), [0, 0, 0], { vNed: Float64Array.from([0, 150 * Math.sin(velTiltDeg * deg), -150 * Math.cos(velTiltDeg * deg)]) }), o as never);
      return Math.hypot(o.betaPitchRad, o.betaYawRad);
    };
    rows.push(rowMax(tr('Virage gravitaire, à 40 s (basculement de 5° fini) : vitesse inclinée de 2° (plus verticale que le basculement), corps aligné sur le basculement (5°) : commande nulle', 'Gravity turn, at 40 s (5° pitchover finished): velocity tilted by 2° (more vertical than the pitchover), body aligned with the pitchover (5°): zero command'), run(5, 2), 1e-9, 'rad', tr('tant que la vitesse est plus verticale que le basculement, la cible reste la direction du basculement', 'as long as the velocity is more vertical than the pitchover, the target stays the pitchover direction')));
    rows.push(rowMax(tr('Même instant, vitesse inclinée de 8° (au-delà du basculement), corps aligné sur la VITESSE : commande nulle', 'Same instant, velocity tilted by 8° (beyond the pitchover), body aligned with the VELOCITY: zero command'), run(8, 8), 1e-9, 'rad', tr('au-delà, la cible suit la direction de la vitesse (virage gravitaire) ; la revue avait montré que cette branche n\'était jamais exercée (vitesse nulle partout)', 'beyond that, the target follows the velocity direction (gravity turn); the review had shown that this branch was never exercised (zero velocity everywhere)')));
    const wrong = run(5, 8);
    rows.push({ label: tr('Même instant, vitesse à 8° mais corps resté sur le basculement (5°) : la commande est non nulle (écart de 3° = k_p × 0,0524 = 0,157 rad)', 'Same instant, velocity at 8° but body left on the pitchover (5°): the command is non-zero (3° deviation = k_p × 0.0524 = 0.157 rad)'), value: `|β| = ${wrong.toExponential(3)} rad`, tolerance: tr('= k_p × 3° (0,157 rad)', '= k_p × 3° (0.157 rad)'), margin: Math.abs(wrong - 3 * 3 * deg) < 1e-6 ? tr('exact', 'exact') : tr('écart', 'deviation'), verdict: Math.abs(wrong - 3 * 3 * deg) < 1e-6 ? 'pass' : 'fail' });
  }
  return finish('reg-programme', t0, rows, []);
}

// --------------------------------------------------------------------------------------------------------------------- calcul à la main
function runHand(): VerifResult {
  const t0 = performance.now();
  const f0 = 2.35, zn = 0.018, zd = 1.25;
  const steps = [
    String.raw`H(s)=\frac{s^2+2\zeta_n\omega_0 s+\omega_0^2}{s^2+2\zeta_d\omega_0 s+\omega_0^2}\ \Rightarrow\ |H(j\omega_0)|=\frac{\zeta_n}{\zeta_d}=\frac{${zn}}{${zd}}=${(zn / zd).toFixed(5)}`,
    String.raw`u=-\left(k_pe+k_i\!\int\!e\,dt-k_d\omega\right),\quad |u|\le\beta_{\max};\qquad \gamma=\max\!\left(1-\frac{q-q_0}{q_{\lim}-q_0}(1-\gamma_{\min}),\gamma_{\min}\right)`,
    tr(String.raw`\text{Exemple : } k_p=3{,}2,\ k_d=2{,}1,\ e=0{,}02,\ \omega=0{,}1\ \Rightarrow\ u=-(3{,}2\times0{,}02-2{,}1\times0{,}1)=${(-(3.2 * 0.02 - 2.1 * 0.1)).toFixed(4)}\ \text{rad}`, String.raw`\text{Example: } k_p=3.2,\ k_d=2.1,\ e=0.02,\ \omega=0.1\ \Rightarrow\ u=-(3.2\times0.02-2.1\times0.1)=${(-(3.2 * 0.02 - 2.1 * 0.1)).toFixed(4)}\ \text{rad}`),
  ];
  const ctrl = new GravityTurnController({ kp: 3.2, kd: 2.1, ki: 0, useNotch: false, betaMaxDeg: 60, tKickS: 1e9, stateflowEnabled: false } as never);
  ctrl.reset();
  const o = mkCmd();
  ctrl.compute(mkObs(1, dcmPitchError(0.02), [0, 0.1, 0]), o as never);
  const w = 2 * Math.PI * f0;
  const nf = new GravityTurnController({ kp: 1, kd: 0, ki: 0, useNotch: true, notchF0Hz: f0, notchZetaNum: zn, notchZetaDen: zd, betaMaxDeg: 60, tKickS: 1e9, stateflowEnabled: false } as never);
  nf.reset();
  const ts: number[] = [];
  const ys: number[] = [];
  const out = mkCmd();
  const h = 0.004;
  for (let s = 0; s < 3000; s += 1) {
    for (const t of rk4Calls(s * h, h)) {
      nf.compute(mkObs(t, dcmPitchError(0.01 * Math.sin(w * t))), out as never);
      if (t === s * h + h) { ts.push(t); ys.push(-out.betaPitchRad); }
    }
  }
  const m = fitHarmonicTransfer(ts, ys, w, 0.01);
  return finish('reg-calcul-main', t0, [rowMax(tr('Exemple à la main : u = −(k_p e − k_d ω) = −(3,2×0,02 − 2,1×0,1) = 0,146 rad contre le régulateur', 'Hand example: u = −(k_p e − k_d ω) = −(3.2×0.02 − 2.1×0.1) = 0.146 rad against the controller'), o.betaPitchRad - 0.146, 1e-12, 'rad'), rowMax(tr('Profondeur du creux à la main ζ_n/ζ_d = 0,0144 contre le régulateur mesuré à f₀', 'Hand notch depth ζ_n/ζ_d = 0.0144 against the controller measured at f₀'), m.gain / 0.0144 - 1, 0.02, tr('(relatif)', '(relative)'))], [], steps);
}

export const REGULATEUR_RUNNERS: Record<string, () => VerifResult> = {
  'reg-notch': runNotch,
  'reg-loi': runLaw,
  'reg-planification': runSchedule,
  'reg-programme': runKick,
  'reg-calcul-main': runHand,
};
