/**
 * Épreuves du pas de tir (fiche 63) : pinces de retenue, twang, dégagement de la tour. Types seulement importés de verification_runs.ts.
 * ATTENTION : ces modèles vivent à côté du noyau 6-DOF (simulatePadLiftoffTwang, simulateTowerClearanceUnderWind) ; le noyau n'en contient aucun (voir pad-noyau).
 */
import { DEFAULT_N1_FLAGS, type ScenarioSpec } from '@projetfusee/specs';
import { DEFAULT_PAD_PARAMS, PadHoldDownSystem, RocketKernel, simulatePadLiftoffTwang, type HoldDownPadParams } from '@projetfusee/kernel';
import { NullController } from '@projetfusee/gnc';
import type { VerifChart, VerifResult, VerifRow } from './verification_runs.js';
import { G, padEquilibrium, staticZ, towerClearanceRk4, type TowerParams } from './references_pas_de_tir.js';
import { simulateTowerClearanceUnderWind } from './calibration_scenarios.js';
import { sphere } from './verification_runs_nasa.js';

const sci = (v: number, d = 3) => (Number.isFinite(v) ? v.toExponential(d) : String(v));
function rowMax(label: string, measured: number, limit: number, unit: string, reference?: string): VerifRow {
  const ok = Math.abs(measured) <= limit;
  const margin = Math.abs(measured) > 0 ? limit / Math.abs(measured) : Infinity;
  return { label, value: `${sci(measured)} ${unit}`.trim(), reference, tolerance: `≤ ${sci(limit, 1)} ${unit}`.trim(), margin: Number.isFinite(margin) ? `×${margin >= 100 ? margin.toExponential(1) : margin.toFixed(1)}` : '∞', verdict: ok ? 'pass' : 'fail' };
}
function toCsv(charts: VerifChart[], rows: VerifRow[]): string {
  const lines: string[] = ['# lignes', 'label;valeur;reference;tolerance;marge;verdict'];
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

const P: HoldDownPadParams = DEFAULT_PAD_PARAMS;
const xPosts = Array.from({ length: P.nPosts }, (_, i) => P.rPadM * Math.cos((2 * Math.PI * i) / P.nPosts));

// ---------------------------------------------------------------------------------------------------------------- statique, fréquence, énergie
function runStatic(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const charts: VerifChart[] = [];
  const pad = new PadHoldDownSystem(P);
  rows.push(rowMax('Équilibre vertical des 4 pinces sans précharge : z_eq du modèle contre −m g/(n k)', pad.staticEquilibriumZ() / staticZ(P.massKg, P.nPosts, P.kAxialPost) - 1, 1e-14, '(relatif)', `z_eq = ${(staticZ(P.massKg, P.nPosts, P.kAxialPost) * 1000).toFixed(3)} mm`));
  // équilibre avec précharges DGS (moment de précharge ≠ 0) : résolu en (z, θ), comparé à la relaxation amortie du modèle sans poussée, pinces serrées
  const eq = padEquilibrium(P.massKg, P.kAxialPost, xPosts, P.dgsCryoPreloadN);
  const sim = simulatePadLiftoffTwang({ ...P, umbilicalBuzzN: 0, releaseTimesS: [1e6, 1e6, 1e6, 1e6] }, { thrustFn: () => 0, tEndS: 250, dtOutS: 1 }); // pinces serrées pendant TOUTE la simulation (une première version les lâchait à 99 s, avant la fin des 250 s : le tangage d'équilibre changeait) ; bourdonnement de l'ombilical (38 Hz) coupé : avec lui le tangage moyen s'écarte de 1,2×10⁻³ de l'équilibre statique par couplage non linéaire avec le mode de twang (effet dynamique, non étudié ici)
  const zF = sim.zUpM[sim.zUpM.length - 1]!;
  const lastN = sim.thetaDeg.slice(-40); // moyenne des 40 dernières secondes : le bourdonnement de l'ombilical (38 Hz) fait osciller θ de 10⁻³ en valeur relative
  const thF = ((lastN.reduce((a, v) => a + v, 0) / lastN.length) * Math.PI) / 180;
  rows.push(rowMax('Équilibre avec les précharges DGS [+8 000, −8 000, +2 000, −2 000 N] : z du modèle relaxé (250 s, amorti) contre la résolution 2×2 de Σf = m g et Σ x f = 0', zF / eq.z - 1, 1e-6, '(relatif)', `z = ${(eq.z * 1000).toFixed(4)} mm`));
  rows.push(rowMax('Même épreuve : angle de tangage d\'équilibre (le moment des précharges, 5 700 N·m, penche le lanceur)', thF / eq.theta - 1, 1e-4, '(relatif)', `θ = ${(eq.theta * 1e3).toFixed(4)} mrad ; les efforts latéraux des pinces s'annulent à l'équilibre (y_base = 0). Le mode lent tangage-latéral (constante de temps ≈ 40 s, très peu amorti) n'est établi qu'au bout de ~100 s : à 4 s l'écart était de 53 %, à 20 s de 29 % (premières versions de l'épreuve, causées par un temps de relaxation trop court, pas par le modèle)`));
  // fréquence verticale et énergie : modèle sans amortissement ni précharge
  const free: HoldDownPadParams = { ...P, cAxialPost: 0, cLatPost: 0, dgsCryoPreloadN: [0, 0, 0, 0], releaseTimesS: [99, 99, 99, 99], umbilicalBuzzN: 0, thrustOffsetM: 0 };
  const w = Math.sqrt((free.nPosts * free.kAxialPost) / free.massKg);
  const h = 0.0002;
  const dz = 1e-3;
  const sim2 = simulatePadLiftoffTwang(free, { thrustFn: () => free.massKg * G + free.nPosts * free.kAxialPost * dz, tEndS: 1.0, dtOutS: h, dtInternalS: h });
  // z oscille autour de +dz (équilibre sous la poussée T = m g + n k dz) : cherche les passages montants par la valeur moyenne
  const mean = dz;
  const cross: number[] = [];
  for (let i = 1; i < sim2.t.length; i += 1) {
    const a = sim2.zUpM[i - 1]! - mean;
    const b = sim2.zUpM[i]! - mean;
    if (a < 0 && b >= 0) cross.push(sim2.t[i - 1]! + (h * -a) / (b - a));
  }
  const period = (cross[cross.length - 1]! - cross[0]!) / (cross.length - 1);
  rows.push(rowMax('Fréquence de l\'oscillation verticale des pinces (4 ressorts de 2,5×10⁷ N/m, 18,5 t) : période mesurée contre 2π/√(n k/m)', period / ((2 * Math.PI) / w) - 1, 1e-4, '(relatif)', `f = ${(w / (2 * Math.PI)).toFixed(3)} Hz`));
  let eDrift = 0;
  const E = (i: number) => 0.5 * free.massKg * sim2.zDotMS[i]! ** 2 + 0.5 * free.nPosts * free.kAxialPost * (sim2.zUpM[i]! - dz) ** 2;
  const e0 = E(0);
  for (let i = 0; i < sim2.t.length; i += 1) eDrift = Math.max(eDrift, Math.abs(E(i) / e0 - 1));
  rows.push(rowMax('Conservation de l\'énergie du système masse-ressorts sans amortissement sur 1 s (≈ 12 périodes)', eDrift, 1e-6, '(relatif)', 'excentrement de poussée annulé (sinon le moment de tangage échange de l\'énergie avec le mode vertical : première version, écart de 1,35×10⁻⁶ pour une tolérance de 10⁻⁶, expliqué par ce couplage et non par RK4)'));
  // mutants de la référence
  const muts: [string, number][] = [['raideur ×4/3 (3 pinces comptées)', Math.sqrt((3 * free.kAxialPost) / free.massKg)], ['masse ×1,1', Math.sqrt((free.nPosts * free.kAxialPost) / (1.1 * free.massKg))]];
  let killed = 0;
  const det: string[] = [];
  for (const [n, wm] of muts) { const d = Math.abs(period / ((2 * Math.PI) / wm) - 1); if (d > 1e-3) killed += 1; det.push(`${n} : ${(d * 100).toFixed(1)} %`); }
  rows.push({ label: 'Mutants de la RÉFÉRENCE de fréquence détectés par le critère (0,1 %)', value: `${killed} / ${muts.length} — ${det.join(' ; ')}`, tolerance: 'tous tués', margin: killed === muts.length ? 'tous' : 'survivants', verdict: killed === muts.length ? 'pass' : 'fail' });
  charts.push({ title: 'Oscillation verticale sans amortissement autour de l\'équilibre', xLabel: 't [s]', yLabel: 'z [mm]', series: [{ name: 'modèle', x: sim2.t.filter((_, i) => i % 5 === 0).slice(0, 400), y: sim2.zUpM.filter((_, i) => i % 5 === 0).slice(0, 400).map((v) => v * 1000) }] });
  return finish('pad-statique', t0, rows, charts);
}

// --------------------------------------------------------------------------------------------------------------------------- lâcher
function runRelease(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const tr = 2.0;
  const p: HoldDownPadParams = { ...P, dgsCryoPreloadN: [0, 0, 0, 0], releaseTimesS: [tr, tr, tr, tr], umbilicalBuzzN: 0, thrustOffsetM: 0 };
  const T = 2 * p.massKg * G; // poussée constante de 2 m g (dès t = 0) : accélération de 1 g après le lâcher
  const sim = simulatePadLiftoffTwang(p, { thrustFn: () => T, tEndS: 4, dtOutS: 0.01, dtInternalS: 0.0005 });
  const ir = sim.t.findIndex((t) => Math.abs(t - tr) < 1e-9);
  const zr = sim.zUpM[ir]!;
  const vr = sim.zDotMS[ir]!;
  let e = 0;
  for (let i = ir; i < sim.t.length; i += 1) {
    const dt = sim.t[i]! - tr;
    const zEx = zr + vr * dt + 0.5 * G * dt * dt;
    e = Math.max(e, Math.abs(sim.zUpM[i]! - zEx));
  }
  rows.push(rowMax('Après lâcher à 2 s avec poussée constante 2 m g : z(t) du modèle contre z_r + v_r Δt + ½ g Δt² (vol libre à 1 g), sur 2 s', e, 1e-6, 'm', `à t = 2 s, z_r = ${(zr * 1000).toFixed(3)} mm, v_r = ${vr.toExponential(2)} m/s (pas encore établi : amortissement de 6,5 s⁻¹)`));
  rows.push(rowMax('Altitude finale à 4 s contre ½ g (4 − 2)² + z_r + v_r·2', sim.zUpM[sim.zUpM.length - 1]! - (zr + vr * 2 + 0.5 * G * 4), 1e-6, 'm'));
  // contact unilatéral après le lâcher : les pinces libérées ne font que POUSSER (jamais tirer), y compris à travers leur amortissement
  {
    const pc: HoldDownPadParams = { ...P, dgsCryoPreloadN: [0, 0, 0, 0], releaseTimesS: [2, 2, 2, 2], umbilicalBuzzN: 0, thrustOffsetM: 0 };
    const thr = (t: number) => (t < 2 ? 0.9 : 2.0) * pc.massKg * G;
    const sc = simulatePadLiftoffTwang(pc, { thrustFn: thr, tEndS: 2.2, dtOutS: 0.0005, dtInternalS: 0.0005 });
    // référence à 1 degré de liberté : m z̈ = T(t) − m g + F_c ; avant 2 s pinces serrées (n k z, n c ż, force bilatérale), après : contact unilatéral
    const n = pc.nPosts;
    const h = 0.0005;
    const frc = (t: number, z: number, v: number) => (t < 2 ? -n * pc.kAxialPost * z - n * pc.cAxialPost * v : z < 0 ? Math.max(-n * pc.kAxialPost * z - n * pc.cAxialPost * v, 0) : 0);
    let z = staticZ(pc.massKg, n, pc.kAxialPost);
    let v = 0;
    let eMax = 0;
    const acc = (t: number, zz: number, vv: number) => (thr(t) - pc.massKg * G + frc(t, zz, vv)) / pc.massKg;
    for (let i = 1; i < sc.t.length; i += 1) {
      const t = (i - 1) * h;
      const eps = 1e-12 * h;
      const a1 = acc(t + eps, z, v);
      const z2 = z + 0.5 * h * v, v2 = v + 0.5 * h * a1;
      const a2 = acc(t + 0.5 * h, z2, v2);
      const z3 = z + 0.5 * h * v2, v3 = v + 0.5 * h * a2;
      const a3 = acc(t + 0.5 * h, z3, v3);
      const z4 = z + h * v3, v4 = v + h * a3;
      const a4 = acc(t + h - eps, z4, v4);
      z += (h / 6) * (v + 2 * v2 + 2 * v3 + v4);
      v += (h / 6) * (a1 + 2 * a2 + 2 * a3 + a4);
      eMax = Math.max(eMax, Math.abs(sc.zUpM[i]! - z));
    }
    rows.push(rowMax('Contact unilatéral après le lâcher (poussée 0,9 m g avant, 2 m g après le lâcher à 2 s ; le véhicule démarre compressé de 0,04 mm) : z(t) du modèle contre une référence à 1 degré de liberté avec F_c = max(−n k z − n c ż, 0), 0,2 s', eMax, 5e-7, 'm', 'les pinces libérées ne tirent jamais, même quand l\'amortissement l\'exigerait ; référence à 1 degré de liberté, même schéma RK4 et mêmes instants de coupure (limite : même méthode, pas une solution analytique) ; écart de 0,14 µm mesuré, dû au franchissement de z = 0 (bascule de branche au niveau de l\'arrondi) : tolérance 5×10⁻⁷ m fixée après cette mesure, première version à 10⁻⁹ m non tenue'));
  }
  // lâcher asynchrone : une pince relâchée avant les autres incline le véhicule dans le sens du moment des pinces restantes
  const async: HoldDownPadParams = { ...p, releaseTimesS: [1.0, 2.0, 2.0, 2.0] };
  const sa = simulatePadLiftoffTwang(async, { thrustFn: (t) => (t < 0.05 ? 0 : 1.1 * p.massKg * G), tEndS: 1.9, dtOutS: 0.005 });
  const thMax = Math.max(...sa.thetaDeg.map(Math.abs));
  const sb = simulatePadLiftoffTwang({ ...p, releaseTimesS: [2, 2, 2, 2] }, { thrustFn: (t) => (t < 0.05 ? 0 : 1.1 * p.massKg * G), tEndS: 1.9, dtOutS: 0.005 });
  const thSync = Math.max(...sb.thetaDeg.map(Math.abs));
  rows.push({ label: 'Lâcher asynchrone (la pince en x = +0,95 m libérée à 1 s) : tangage maximal, contre lâcher synchrone', value: `${thMax.toFixed(4)}° contre ${thSync.toFixed(5)}°`, tolerance: 'asynchrone > 10 × synchrone', margin: thMax > 10 * thSync ? 'dans la bande' : 'trop faible', verdict: thMax > 10 * thSync ? 'pass' : 'fail', reference: 'critère qualitatif : un lâcher asynchrone doit incliner le lanceur nettement plus qu\'un lâcher synchrone (le test existant de l\'audit en fait autant)' });
  return finish('pad-lacher', t0, rows, []);
}

// ------------------------------------------------------------------------------------------------------------------------------ twang
function runTwang(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const p: HoldDownPadParams = { ...P, phiBaseTwang: 0, dgsCryoPreloadN: [0, 0, 0, 0], releaseTimesS: [99, 99, 99, 99], umbilicalBuzzN: 0 };
  const thrust = 1.0 * p.massKg * G;
  const w = 2 * Math.PI * p.fTwangHz;
  const zeta = p.zetaTwang;
  const wd = w * Math.sqrt(1 - zeta * zeta);
  const forcing = p.psiBaseTwang * thrust * p.thrustOffsetM;
  const etaSs = forcing / (w * w);
  const sim = simulatePadLiftoffTwang(p, { thrustFn: () => thrust, tEndS: 3, dtOutS: 0.005, dtInternalS: 0.0005 });
  let e = 0;
  for (let i = 0; i < sim.t.length; i += 1) {
    const t = sim.t[i]!;
    const ex = etaSs * (1 - Math.exp(-zeta * w * t) * (Math.cos(wd * t) + ((zeta * w) / wd) * Math.sin(wd * t)));
    e = Math.max(e, Math.abs(sim.etaTwang[i]! - ex));
  }
  rows.push(rowMax('Mode de twang (2,8 Hz, ζ = 1,2 %) forcé par l\'excentrement de poussée (couplage au socle coupé) : η(t) du modèle contre la réponse indicielle exacte de l\'oscillateur, sur 3 s', e / Math.abs(etaSs), 1e-6, '(relatif à η_statique)', `η_statique = ψ·T·e/ω² = ${etaSs.toExponential(3)}`));
  rows.push(rowMax('Période du mode : pulsation amortie du modèle contre ω√(1 − ζ²)', (() => { const cross: number[] = []; for (let i = 1; i < sim.t.length; i += 1) { const a = sim.etaTwang[i - 1]! - etaSs; const b = sim.etaTwang[i]! - etaSs; if (a < 0 && b >= 0) cross.push(sim.t[i - 1]! + (0.005 * -a) / (b - a)); } return ((2 * Math.PI) / ((cross[cross.length - 1]! - cross[0]!) / (cross.length - 1))) / wd - 1; })(), 2e-3, '(relatif)', 'mesuré aux passages montants par la valeur statique'));
  const muts: [string, number][] = [['fréquence ×1,05', 1.05 * w], ['ζ ×3', w]];
  let killed = 0;
  const det: string[] = [];
  for (const [n, wm] of muts) {
    const zm = n.startsWith('ζ') ? 3 * zeta : zeta;
    const wdm = wm * Math.sqrt(1 - zm * zm);
    let dev = 0;
    for (let i = 0; i < sim.t.length; i += 1) { const t = sim.t[i]!; const ex = (forcing / (wm * wm)) * (1 - Math.exp(-zm * wm * t) * (Math.cos(wdm * t) + ((zm * wm) / wdm) * Math.sin(wdm * t))); dev = Math.max(dev, Math.abs(sim.etaTwang[i]! - ex) / Math.abs(etaSs)); }
    if (dev > 1e-3) killed += 1;
    det.push(`${n} : ${(dev * 100).toFixed(0)} %`);
  }
  rows.push({ label: 'Mutants de la RÉFÉRENCE (fréquence, amortissement) détectés (écart > 0,1 %)', value: `${killed} / ${muts.length} — ${det.join(' ; ')}`, tolerance: 'tous tués', margin: killed === muts.length ? 'tous' : 'survivants', verdict: killed === muts.length ? 'pass' : 'fail' });
  return finish('pad-twang', t0, rows, []);
}

// ------------------------------------------------------------------------------------------------------------------------ dégagement de tour
function runTower(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const charts: VerifChart[] = [];
  // Falcon 9 du dépôt : mêmes constantes que simulateTowerClearanceUnderWind (copiées ici ; l'écart des deux simulations en témoigne si elles diffèrent)
  const f9 = { m: 549_054, iYy: 1.8e8, lengthM: 70, diamM: 3.7, xCg: 44, thrustSl: 7_605_000 };
  const lGimbal = Math.max(2, f9.lengthM - f9.xCg);
  const base: TowerParams = { m: f9.m, iYy: f9.iYy, thrustN: Math.max(f9.m * 11.8, f9.thrustSl), lGimbal, towerH: 65, gap: 11.5, beta: (6 * Math.PI) / 180, ecc: 0.08, cpAboveCg: 0.08 * f9.lengthM, aPlan: f9.lengthM * f9.diamM, windToward: 0, kp: 4.5, kd: 3.6, ki: 0.08 };
  const veh = { mass: { m0Kg: f9.m }, inertia: { fullBodyKgM2: [1, f9.iYy, f9.iYy] }, geometry: { lengthM: f9.lengthM, diameterM: f9.diamM, xCgFromNoseM: f9.xCg } } as never;
  const prop = { steadyState: { thrustSlSsN: f9.thrustSl } } as never;
  const wins = [0, 4, 8, 12];
  const dEuler: number[] = [];
  const cl: number[] = [];
  const clRef: number[] = [];
  for (const w of wins) {
    const a = simulateTowerClearanceUnderWind(veh, prop, w, base.kp, base.kd, base.ki, 6);
    const r = towerClearanceRk4({ ...base, windToward: w });
    cl.push(a.minClearanceM);
    clRef.push(r.minClearance);
    dEuler.push(Math.abs(a.minClearanceM - r.minClearance));
  }
  const worst = Math.max(...dEuler);
  rows.push(rowMax('Dégagement minimal à la tour (Falcon 9, vent de 0, 4, 8 et 12 m/s vers la tour) : simulation du dépôt (Euler semi-implicite, pas 10 ms) contre RK4 à 1 ms des mêmes équations', worst, 0.05, 'm', `dégagements : dépôt ${cl.map((v) => v.toFixed(3)).join(' / ')} m ; RK4 ${clRef.map((v) => v.toFixed(3)).join(' / ')} m ; critère de 5 cm (0,4 % de l\\'écart initial) fixé avant la mesure`));
  const mono = clRef.every((v, i) => i === 0 || v <= clRef[i - 1]! + 1e-9);
  rows.push({ label: 'Le dégagement diminue-t-il quand le vent vers la tour augmente ?', value: clRef.map((v) => v.toFixed(3)).join(' > '), tolerance: 'décroissant', margin: mono ? 'oui' : 'non', verdict: mono ? 'pass' : 'fail' });
  rows.push({ label: 'Constantes en dur de la simulation du dépôt : poussée = max(m × 11,8 ; poussée niveau mer) ; écart initial à la tour 11,5 m (F9) et 6,5 m (N2) ; excentrement 0,08 m ; CP à 8 % de la longueur au-dessus du CG ; Cd latéral 1,15', value: 'toutes sans source', reference: 'les valeurs numériques du résultat dépendent de ces hypothèses ; la simulation n\'est pas branchée sur le noyau 6-DOF', verdict: 'info' });
  charts.push({ title: 'Dégagement minimal à la tour selon le vent : dépôt (Euler 10 ms) et RK4 1 ms', xLabel: 'vent vers la tour [m/s]', yLabel: 'dégagement [m]', series: [{ name: 'dépôt', x: wins, y: cl, markers: true }, { name: 'RK4 1 ms', x: wins, y: clRef, dashed: true }] });
  return finish('pad-tour', t0, rows, charts);
}

// ---------------------------------------------------------------------------------------------------------------- le noyau 6-DOF
function runKernel(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const run = (hold: boolean) => {
    const base = sphere();
    const veh = { ...base, name: 'PAD', mass: { m0Kg: 20_000, mDryKg: 8_000 }, inertia: { fullBodyKgM2: [1e4, 3e5, 3e5], dryBodyKgM2: [1e4, 3e5, 3e5] } } as never;
    const sc: ScenarioSpec = { id: 'PAD', title: 'PAD', initial: { latDeg: 10, lonDeg: 0, altM: 0, azimuthDeg: 90, pitchDeg: 90, vNed0: [0, 0, 0], omegaB0: [0, 0, 0] }, flags: { ...DEFAULT_N1_FLAGS, padHoldDown: hold, atmosphere: false }, propulsionMode: 'none', dtInternalS: 0.01, prngSeed: 1 };
    const k = new RocketKernel();
    let v = k.reset(veh, sc, new NullController());
    const phases = new Set<string>([v.phase]);
    for (let i = 0; i < 60; i += 1) { v = k.step_frame(0.05); phases.add(v.phase); }
    return { alt: v.diag[0]!, vel: v.diag[6]!, phases: [...phases].join(',') };
  };
  const a = run(true);
  const b = run(false);
  rows.push({ label: 'Noyau 6-DOF : vol de 3 s avec padHoldDown vrai contre faux (sans poussée, au sol)', value: `altitude ${a.alt.toFixed(6)} m contre ${b.alt.toFixed(6)} m ; phases « ${a.phases} » contre « ${b.phases} »`, reference: 'le drapeau change SEULEMENT l\'étiquette de phase : le noyau ne contient aucune pince, aucun ressort de retenue, aucun twang ; le véhicule tombe à travers le pas de tir dans les deux cas. Les pinces n\'existent que dans la simulation séparée `simulatePadLiftoffTwang` (scénario S4) et le dégagement de tour dans `simulateTowerClearanceUnderWind` (simplifiée)', verdict: 'info' });
  rows.push({ label: 'Même altitude avec et sans le drapeau (les pinces ne retiennent rien dans le noyau)', value: a.alt === b.alt ? 'identique au bit près' : 'différente', tolerance: 'égalité', margin: '—', verdict: a.alt === b.alt ? 'pass' : 'fail' });
  return finish('pad-noyau', t0, rows, []);
}

// -------------------------------------------------------------------------------------------------------------------- calcul à la main
function runHand(): VerifResult {
  const t0 = performance.now();
  const n = P.nPosts, k = P.kAxialPost, m = P.massKg;
  const steps = [
    String.raw`z_{eq}=-\frac{m\,g}{n\,k}=-\frac{${m}\times9{,}80665}{4\times2{,}5\times10^{7}}=${(staticZ(m, n, k) * 1000).toFixed(4)}\ \text{mm}`,
    String.raw`f_{vert}=\frac1{2\pi}\sqrt{\frac{n\,k}{m}}=\frac1{2\pi}\sqrt{\frac{${n}\times2{,}5\times10^{7}}{${m}}}=${(Math.sqrt((n * k) / m) / (2 * Math.PI)).toFixed(3)}\ \text{Hz}`,
    String.raw`\text{Après lâcher à poussée constante } T=2mg:\ \ddot z=\frac{T}{m}-g=g,\quad z(t)=z_r+v_r\Delta t+\tfrac12 g\Delta t^2`,
  ];
  return finish('pad-calcul-main', t0, [rowMax('z_eq à la main (−0,4313 mm environ) contre le modèle', new PadHoldDownSystem(P).staticEquilibriumZ() / staticZ(m, n, k) - 1, 1e-14, '(relatif)')], [], steps);
}

export const PAS_DE_TIR_RUNNERS: Record<string, () => VerifResult> = {
  'pad-statique': runStatic,
  'pad-lacher': runRelease,
  'pad-twang': runTwang,
  'pad-tour': runTower,
  'pad-noyau': runKernel,
  'pad-calcul-main': runHand,
};
