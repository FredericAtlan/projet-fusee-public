/**
 * Épreuves de la physique 1 (mouvement 6-DOF) : équations d'Euler de la rotation, cinématique du quaternion, angles d'Euler,
 * chaîne de repères corps → inertiel, translation sous poussée (Tsiolkovski). Le noyau est comparé à des références écrites dans
 * references_mouvement.ts (solutions exactes, invariants, seconde formulation en matrice de cosinus directeurs).
 * Ce fichier n'importe aucune valeur de verification_runs.ts (types seulement) pour éviter un cycle.
 */
import { DEFAULT_N1_FLAGS, DEG_TO_RAD, DIAG_INDEX, G0, STATE_INDEX, WGS84_MU, type PropulsionTableSpec, type ScenarioSpec, type VehicleSpec } from '@projetfusee/specs';
import { RocketKernel, dcmBNedToEulerZyx, dcmToQuat, geodeticToEcef, quatToDcm } from '@projetfusee/kernel';
import { NullController } from '@projetfusee/gnc';
import type { VerifChart, VerifResult, VerifRow } from './verification_runs.js';
import { sphere } from './verification_runs_nasa.js';
import {
  apply,
  cross,
  dcmFromEuler321,
  dcmFromQuat,
  freeBodyInvariants,
  freeBodyRk4,
  frob,
  mul,
  norm,
  rotationAngle,
  rotY,
  symmetricTopOmega,
  thrustedPointMass,
  transpose,
  type M3,
  type V3,
} from './references_mouvement.js';
import { nedFromGeometry } from './references_physique.js';

const sci = (v: number, d = 3) => (Number.isFinite(v) ? v.toExponential(d) : String(v));

function rowMax(label: string, measured: number, limit: number, unit: string, reference?: string): VerifRow {
  const ok = Math.abs(measured) <= limit;
  const margin = Math.abs(measured) > 0 ? limit / Math.abs(measured) : Infinity;
  return {
    label,
    value: `${sci(measured)} ${unit}`.trim(),
    reference,
    tolerance: `≤ ${sci(limit, 1)} ${unit}`.trim(),
    margin: Number.isFinite(margin) ? `×${margin >= 100 ? margin.toExponential(1) : margin.toFixed(1)}` : '∞',
    verdict: ok ? 'pass' : 'fail',
  };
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

type Flags = ScenarioSpec['flags'];
const vacuumFlags = (over: Partial<Flags> = {}): Flags => ({
  ...DEFAULT_N1_FLAGS,
  atmosphere: false,
  jetDamping: false,
  transonicDragBump: false,
  earthJ2: false,
  earthRotation: false,
  ...over,
});

/** Solide d'épreuve : masse fixe 100 kg, inertie principale diagonale choisie, aucune force autre que la gravité. */
function rigidVehicle(inertia: [number, number, number], m0 = 100, mDry = 100): VehicleSpec {
  const base = sphere();
  return { ...base, name: 'Solide d\'épreuve 6-DOF', mass: { m0Kg: m0, mDryKg: mDry }, inertia: { fullBodyKgM2: inertia, dryBodyKgM2: inertia } } as VehicleSpec;
}

function tumbleScenario(w0: [number, number, number], pitchDeg: number, azimuthDeg: number, dt: number, propulsionMode: ScenarioSpec['propulsionMode'] = 'none'): ScenarioSpec {
  return {
    id: 'MVT',
    title: 'Solide libre',
    initial: { latDeg: 30, lonDeg: 20, altM: 600_000, azimuthDeg, pitchDeg, vNed0: [0, 0, 0], omegaB0: w0 },
    flags: vacuumFlags(),
    propulsionMode,
    dtInternalS: dt,
    prngSeed: 1,
  };
}

const qOf = (s: Float64Array): number[] => [s[STATE_INDEX.Q_W]!, s[STATE_INDEX.Q_X]!, s[STATE_INDEX.Q_Y]!, s[STATE_INDEX.Q_Z]!];
const wOf = (s: Float64Array): V3 => [s[STATE_INDEX.OMEGA_X]!, s[STATE_INDEX.OMEGA_Y]!, s[STATE_INDEX.OMEGA_Z]!];

// ------------------------------------------------------------------------------------------------ rotation libre (Euler)
const I_SYM: [number, number, number] = [300, 1000, 1000];
const I_TRI: [number, number, number] = [300, 700, 1000];

function runFreeRotation(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const charts: VerifChart[] = [];

  // (1) Solide de révolution : solution exacte de ω(t)
  {
    const w0: [number, number, number] = [0.6, 0.35, -0.2];
    const k = new RocketKernel();
    let v = k.reset(rigidVehicle(I_SYM), tumbleScenario(w0, 30, 60, 0.01), new NullController());
    const t: number[] = [0];
    const err: number[] = [0];
    let maxErr = 0;
    for (let i = 1; i <= 1200; i += 1) {
      v = k.step_frame(0.05);
      const tt = i * 0.05;
      const ref = symmetricTopOmega(I_SYM[0], I_SYM[1], w0, tt);
      const w = wOf(v.state);
      const e = Math.hypot(w[0] - ref[0], w[1] - ref[1], w[2] - ref[2]);
      maxErr = Math.max(maxErr, e);
      if (i % 12 === 0) {
        t.push(tt);
        err.push(Math.max(e, 1e-18));
      }
    }
    const lam = ((I_SYM[1] - I_SYM[0]) / I_SYM[1]) * w0[0];
    rows.push({ label: 'Solide de révolution (Iₓ = 300, I_t = 1000 kg·m²), ω₀ = (0,6 ; 0,35 ; −0,2) rad/s, 60 s', value: `vitesse de précession λ = (I_t − Iₓ)/I_t · ωₓ = ${lam.toFixed(4)} rad/s, soit ${((lam * 60) / (2 * Math.PI)).toFixed(2)} tours`, reference: 'solution exacte d\'Euler (Goldstein § 5.6)', verdict: 'info' });
    rows.push(rowMax('ω(t) : noyau contre solution exacte, écart maximal sur 60 s', maxErr, 1e-9, 'rad/s'));
    charts.push({ title: 'Solide de révolution : écart de ω du noyau à la solution exacte', xLabel: 't [s]', yLabel: '|Δω| [rad/s]', yLog: true, series: [{ name: 'noyau − exact', x: t, y: err }] });
  }

  // (2) Solide triaxial : invariants et seconde formulation (DCM)
  const w0: [number, number, number] = [0.5, 1.2, 0.3]; // proche de l'axe intermédiaire : mouvement instable, retournements
  const T_END = 40;
  const k = new RocketKernel();
  let v = k.reset(rigidVehicle(I_TRI), tumbleScenario(w0, 55, 130, 0.005), new NullController());
  const q0 = qOf(v.state);
  const c0 = dcmFromQuat(q0);
  const inv0 = freeBodyInvariants(I_TRI, c0, w0);
  const tr = { t: [0], dL: [1e-18], dT: [1e-18], dq: [1e-18], dRef: [1e-18] };
  let maxDL = 0;
  let maxDT = 0;
  let maxDq = 0;
  let maxDirL = 0;
  let maxFrob = 0;
  let maxDw = 0;
  const y0 = [...c0, ...w0];
  const HREF = 0.001;
  const nRef = Math.round(0.05 / HREF);
  let yRef = y0;
  for (let i = 1; i <= Math.round(T_END / 0.05); i += 1) {
    v = k.step_frame(0.05);
    yRef = freeBodyRk4(I_TRI, yRef, HREF, nRef);
    const q = qOf(v.state);
    const w = wOf(v.state);
    const c = dcmFromQuat(q);
    const inv = freeBodyInvariants(I_TRI, c, w);
    const dL = Math.abs(norm(inv.L) / norm(inv0.L) - 1);
    const dirL = Math.hypot(inv.L[0] - inv0.L[0], inv.L[1] - inv0.L[1], inv.L[2] - inv0.L[2]) / norm(inv0.L);
    const dT = Math.abs(inv.T / inv0.T - 1);
    const dq = Math.abs(Math.hypot(q[0]!, q[1]!, q[2]!, q[3]!) - 1);
    const fr = frob(c, yRef.slice(0, 9));
    const dw = Math.hypot(w[0] - yRef[9]!, w[1] - yRef[10]!, w[2] - yRef[11]!);
    maxDL = Math.max(maxDL, dL);
    maxDirL = Math.max(maxDirL, dirL);
    maxDT = Math.max(maxDT, dT);
    maxDq = Math.max(maxDq, dq);
    maxFrob = Math.max(maxFrob, fr);
    maxDw = Math.max(maxDw, dw);
    if (i % 20 === 0) {
      tr.t.push(i * 0.05);
      tr.dL.push(Math.max(dirL, 1e-18));
      tr.dT.push(Math.max(dT, 1e-18));
      tr.dq.push(Math.max(dq, 1e-18));
      tr.dRef.push(Math.max(fr, 1e-18));
    }
  }
  rows.push({ label: 'Solide triaxial (300 / 700 / 1000 kg·m²), ω₀ = (0,5 ; 1,2 ; 0,3) rad/s, 40 s', value: `|L| = ${norm(inv0.L).toFixed(2)} kg·m²/s, T = ${inv0.T.toFixed(2)} J`, reference: 'ω₀ proche de l\'axe intermédiaire : le corps se retourne (effet Djanibekov), test sévère des équations d\'Euler couplées', verdict: 'info' });
  rows.push(rowMax('Moment cinétique inertiel Cᵀ·I·ω : dérive de la norme', maxDL, 1e-9, '(relatif)', 'constant en l\'absence de couple : vérifie ENSEMBLE la dynamique et la cinématique (une erreur de signe du quaternion le détruit)'));
  rows.push(rowMax('Moment cinétique inertiel : dérive de la direction', maxDirL, 1e-9, '(relatif)', 'le vecteur L doit rester fixe dans le repère inertiel'));
  rows.push(rowMax('Énergie cinétique de rotation : dérive', maxDT, 1e-9, '(relatif)'));
  rows.push(rowMax('Norme du quaternion après renormalisation : écart à 1', maxDq, 1e-12, ''));
  rows.push(rowMax('Orientation : distance (Frobenius) du noyau (quaternion) à l\'intégration indépendante en matrice de cosinus directeurs', maxFrob, 1e-6, '', 'seconde formulation : Ċ = −[ω×]C, RK4 au pas de 1 ms, sans quaternion'));
  rows.push(rowMax('Vitesse angulaire : noyau contre l\'intégration indépendante', maxDw, 1e-6, 'rad/s'));
  charts.push({ title: 'Solide triaxial : dérives des invariants (échelle log)', xLabel: 't [s]', yLabel: 'dérive relative', yLog: true, series: [{ name: 'direction de L', x: tr.t, y: tr.dL }, { name: 'énergie T', x: tr.t, y: tr.dT }, { name: '| |q| − 1 |', x: tr.t, y: tr.dq }] });
  charts.push({ title: 'Solide triaxial : écart d\'orientation à la matrice de cosinus directeurs indépendante', xLabel: 't [s]', yLabel: 'distance de Frobenius', yLog: true, series: [{ name: 'noyau − référence', x: tr.t, y: tr.dRef }] });
  return finish('mvt-rotation-libre', t0, rows, charts);
}

// ---------------------------------------------------------------------------------------- cinématique : ordre en h
function runKinematicsOrder(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  // Rotation uniforme autour d'un axe principal (y) : stationnaire, solution exacte C(t) = Ry(ωt)·C(0) en passif
  const W = 0.8;
  const TEND = 20;
  const hs = [1, 0.5, 0.25];
  const errs: number[] = [];
  for (const h of hs) {
    const k = new RocketKernel();
    let v = k.reset(rigidVehicle(I_TRI), tumbleScenario([0, W, 0], 40, 70, h), new NullController());
    const c0 = dcmFromQuat(qOf(v.state));
    for (let i = 0; i < Math.round(TEND / h); i += 1) v = k.step_frame(h);
    const c = dcmFromQuat(qOf(v.state));
    const exact = mul(rotY(W * TEND), c0);
    errs.push(frob(c, exact));
  }
  const order = (e1: number, e2: number) => Math.log2(e1 / e2);
  rows.push({ label: 'Rotation uniforme de 0,8 rad/s autour de l\'axe y pendant 20 s (16 rad, soit 2,5 tours)', value: `erreur d'orientation : ${hs.map((h, i) => `h=${h} s → ${sci(errs[i]!)}`).join(' ; ')}`, reference: 'solution exacte C(t) = R_y(ωt)·C(0)', verdict: 'info' });
  const p1 = order(errs[0]!, errs[1]!);
  const p2 = order(errs[1]!, errs[2]!);
  rows.push({ label: 'Ordre de convergence observé (pas 1 s → 0,5 s)', value: p1.toFixed(2), reference: 'RK4 : 4', tolerance: '3,5 à 4,5', margin: p1 >= 3.5 && p1 <= 4.5 ? 'dans la bande' : 'hors bande', verdict: p1 >= 3.5 && p1 <= 4.5 ? 'pass' : 'fail' });
  rows.push({ label: 'Ordre de convergence observé (pas 0,5 s → 0,25 s)', value: p2.toFixed(2), reference: 'RK4 : 4 (ou plancher d\'arrondi)', tolerance: '3,5 à 4,5', margin: p2 >= 3.5 && p2 <= 4.5 ? 'dans la bande' : 'hors bande', verdict: p2 >= 3.5 && p2 <= 4.5 ? 'pass' : 'fail' });
  rows.push(rowMax('Erreur d\'orientation au pas de 0,25 s', errs[2]!, 1e-4, '', 'borne théorique de RK4 : (ωh)⁵/120 par pas × 80 pas ≈ 2×10⁻⁴ (ωh = 0,2 rad par pas) ; mesuré 1,9×10⁻⁵'));
  const charts: VerifChart[] = [{ title: 'Erreur d\'orientation après 20 s selon le pas (log-log)', xLabel: 'pas h [s]', yLabel: 'erreur (Frobenius)', xLog: true, yLog: true, series: [{ name: 'noyau', x: hs, y: errs, markers: true }, { name: 'pente 4', x: hs, y: hs.map((h) => errs[0]! * (h / hs[0]!) ** 4), dashed: true }] }];
  return finish('mvt-cinematique-ordre', t0, rows, charts);
}

// ---------------------------------------------------------------------------------------------- angles d'Euler et repères
function runEulerAngles(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const charts: VerifChart[] = [];
  // (a) aller-retour : angles → DCM indépendante → noyau (angles d'Euler) ; (b) DCM → quaternion (noyau) → DCM (noyau et indépendante)
  let maxAng = 0;
  let maxRound = 0;
  let maxQ = 0;
  let n = 0;
  const thetas: number[] = [];
  const errsTheta: number[] = [];
  const out = { phiRad: 0, thetaRad: 0, psiRad: 0 };
  const cb = new Float64Array(9);
  const qq = new Float64Array(4);
  const cOut = new Float64Array(9);
  for (let ip = -88; ip <= 88; ip += 4) {
    for (let ir = -170; ir <= 170; ir += 20) {
      for (let iy = -170; iy <= 170; iy += 20) {
        const phi = ir * DEG_TO_RAD;
        const th = ip * DEG_TO_RAD;
        const psi = iy * DEG_TO_RAD;
        const c = dcmFromEuler321(phi, th, psi);
        cb.set(c);
        dcmBNedToEulerZyx(cb, out);
        const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
        const e = Math.max(Math.abs(wrap(out.phiRad - phi)), Math.abs(out.thetaRad - th), Math.abs(wrap(out.psiRad - psi)));
        maxAng = Math.max(maxAng, e);
        dcmToQuat(cb, qq);
        quatToDcm(qq[0]!, qq[1]!, qq[2]!, qq[3]!, cOut);
        maxRound = Math.max(maxRound, frob(Array.from(cOut), c));
        maxQ = Math.max(maxQ, frob(dcmFromQuat(Array.from(qq)), c));
        n += 1;
        if (ir === 0 && iy === 0) {
          thetas.push(ip);
          errsTheta.push(Math.max(e, 1e-18));
        }
      }
    }
  }
  rows.push({ label: `Grille de ${n} orientations (tangage −88° à +88°, roulis et lacet −170° à +170°)`, value: 'angles d\'Euler 3-2-1 → matrice C (rotations élémentaires, écrite ici) → angles du noyau', reference: 'C = Rx(φ)·Ry(θ)·Rz(ψ) : convention de tout manuel de dynamique du vol', verdict: 'info' });
  rows.push(rowMax('Angles d\'Euler : écart maximal entre les angles injectés et ceux extraits par le noyau', maxAng, 1e-12, 'rad'));
  rows.push(rowMax('Aller-retour matrice → quaternion → matrice du noyau : écart maximal', maxRound, 1e-14, '', 'inclut toutes les branches de l\'algorithme de Shepperd'));
  rows.push(rowMax('Matrice du noyau contre ma formule du quaternion (Shuster) : écart maximal', maxQ, 1e-14, '', 'les deux écritures de C(q) doivent coïncider'));
  // (b) blocage de cardan : θ = ±90°
  const gl: number[] = [];
  for (const th of [90, -90]) {
    cb.set(dcmFromEuler321(0, th * DEG_TO_RAD, 40 * DEG_TO_RAD));
    dcmBNedToEulerZyx(cb, out);
    gl.push(Math.abs(out.thetaRad - th * DEG_TO_RAD));
  }
  rows.push(rowMax('Blocage de cardan (θ = ±90°) : angle de tangage retrouvé', Math.max(...gl), 1e-7, 'rad', 'au blocage, roulis et lacet ne sont plus séparables : le noyau fixe φ = 0 (convention) et garde θ'));

  // (c) attitude initiale du scénario → angles du diagnostic, et axe x du corps dans le repère NED
  const cases: [number, number, number, number][] = [
    [0, 0, 90, 90],
    [45, 10, 30, 120],
    [-30, 200, 60, 45],
    [60, -90, 10, 300],
  ];
  let maxInit = 0;
  let maxAxis = 0;
  for (const [lat, lon, pitch, az] of cases) {
    const sc: ScenarioSpec = { id: 'ATT', title: 'attitude', initial: { latDeg: lat, lonDeg: lon, altM: 1000, azimuthDeg: az, pitchDeg: pitch, vNed0: [0, 0, 0] }, flags: vacuumFlags(), propulsionMode: 'none', dtInternalS: 0.01, prngSeed: 1 };
    const k = new RocketKernel();
    const v = k.reset(rigidVehicle(I_TRI), sc, new NullController());
    const th = v.diag[DIAG_INDEX.THETA_DEG]!;
    const ps = v.diag[DIAG_INDEX.YAW_DEG]!;
    const ph = v.diag[DIAG_INDEX.ROLL_DEG]!;
    const wrapDeg = (a: number) => ((((a + 180) % 360) + 360) % 360) - 180;
    maxInit = Math.max(maxInit, Math.abs(th - pitch), Math.abs(wrapDeg(ps - az)), pitch >= 89.999 ? 0 : Math.abs(ph));
    // axe x du corps dans le repère inertiel (ECEF = ECI à t = 0 sans rotation) : ligne 0 de C_{B/ECI} = ligne 0 de C(q)
    const cB = dcmFromQuat(qOf(v.state));
    const xBodyEci: V3 = [cB[0], cB[1], cB[2]];
    const ned = nedFromGeometry(lat * DEG_TO_RAD, lon * DEG_TO_RAD); // lignes : N, E, D (dans ECEF)
    const nd = [Math.cos(pitch * DEG_TO_RAD) * Math.cos(az * DEG_TO_RAD), Math.cos(pitch * DEG_TO_RAD) * Math.sin(az * DEG_TO_RAD), -Math.sin(pitch * DEG_TO_RAD)];
    const expected: V3 = [0, 1, 2].map((i) => nd[0]! * ned[i]! + nd[1]! * ned[3 + i]! + nd[2]! * ned[6 + i]!) as V3;
    maxAxis = Math.max(maxAxis, norm([xBodyEci[0] - expected[0], xBodyEci[1] - expected[1], xBodyEci[2] - expected[2]]));
  }
  rows.push(rowMax('Attitude initiale (4 sites, tangage et azimut variés) : angles du diagnostic contre ceux du scénario', maxInit, 1e-9, '°'));
  rows.push(rowMax('Axe x du corps dans le repère inertiel contre « tangage-azimut » appliqués à la géométrie de l\'ellipsoïde (référence indépendante)', maxAxis, 1e-9, '', 'chaîne complète : angles → C(corps/NED) → ellipsoïde → inertiel → quaternion'));
  charts.push({ title: 'Angles d\'Euler : écart retrouvé selon le tangage (roulis = lacet = 0)', xLabel: 'tangage [°]', yLabel: 'écart maximal [rad]', yLog: true, series: [{ name: 'noyau', x: thetas, y: errsTheta, markers: true }] });
  return finish('mvt-angles-euler', t0, rows, charts);
}

// ------------------------------------------------------------------------------------- translation sous poussée
function runThrustTranslation(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const THRUST = 25_000;
  const MDOT = 8;
  const M0 = 1000;
  const T_END = 60;
  const lat = 30;
  const alt = 200_000;
  const pitch = 35;
  const az = 60;
  const table: PropulsionTableSpec = {
    schemaVersion: '1.0',
    origin: 'épreuve',
    steadyState: { tRegimeS: 1, pcSsPa: 1e7, thrustSlSsN: THRUST, thrustVacSsN: THRUST, mdotSsKgS: MDOT, areaExitM2: 1, rExitM: 0.3, pSlPa: 101_325, tRelease90PctS: 1 },
    startupTable: { dtS: 1, tS: [0, 1], pcPa: [1e7, 1e7], thrustSlN: [THRUST, THRUST], mdotKgS: [MDOT, MDOT], xSepM: [0, 0], sideLoadN: [0, 0] },
  };
  const veh = { ...rigidVehicle([300, 1000, 1000], M0, 100), propulsion: { source: 'aucune', tRegimeS: 1, lExitFromCgM: 0, releaseThrustFraction: 0 } } as VehicleSpec;
  const sc: ScenarioSpec = { id: 'POUSSEE', title: 'Poussée', initial: { latDeg: lat, lonDeg: 0, altM: alt, azimuthDeg: az, pitchDeg: pitch, vNed0: [0, 0, 0] }, flags: vacuumFlags(), propulsionMode: 'steady_only', dtInternalS: 0.05, prngSeed: 1 };
  const k = new RocketKernel();
  let v = k.reset(veh, sc, new NullController(), table);
  const r0e = new Float64Array(3);
  geodeticToEcef(lat * DEG_TO_RAD, 0, alt, r0e);
  const r0: V3 = [r0e[0]!, r0e[1]!, r0e[2]!];
  const ned = nedFromGeometry(lat * DEG_TO_RAD, 0);
  const nd = [Math.cos(pitch * DEG_TO_RAD) * Math.cos(az * DEG_TO_RAD), Math.cos(pitch * DEG_TO_RAD) * Math.sin(az * DEG_TO_RAD), -Math.sin(pitch * DEG_TO_RAD)];
  const dir = [0, 1, 2].map((i) => nd[0]! * ned[i]! + nd[1]! * ned[3 + i]! + nd[2]! * ned[6 + i]!);
  // Référence : masse ponctuelle, poussée dans la direction inertielle attendue, gravité newtonienne (indépendante du noyau)
  let yRef = [r0[0], r0[1], r0[2], 0, 0, 0, M0];
  const tt: number[] = [0];
  const dpos: number[] = [1e-12];
  const dvel: number[] = [1e-12];
  let maxPos = 0;
  let maxVel = 0;
  let maxMass = 0;
  let maxRot = 0;
  for (let i = 1; i <= T_END / 0.5; i += 1) {
    v = k.step_frame(0.5);
    yRef = thrustedPointMass(WGS84_MU, yRef, THRUST, MDOT, dir, 0.005, 100);
    const s = v.state;
    const p: V3 = [r0[0] + s[STATE_INDEX.DR_ECI_X]!, r0[1] + s[STATE_INDEX.DR_ECI_Y]!, r0[2] + s[STATE_INDEX.DR_ECI_Z]!];
    const vel: V3 = [s[STATE_INDEX.V_ECI_X]!, s[STATE_INDEX.V_ECI_Y]!, s[STATE_INDEX.V_ECI_Z]!];
    const ep = Math.hypot(p[0] - yRef[0]!, p[1] - yRef[1]!, p[2] - yRef[2]!);
    const ev = Math.hypot(vel[0] - yRef[3]!, vel[1] - yRef[4]!, vel[2] - yRef[5]!);
    maxPos = Math.max(maxPos, ep);
    maxVel = Math.max(maxVel, ev);
    maxMass = Math.max(maxMass, Math.abs(s[STATE_INDEX.MASS]! - yRef[6]!));
    maxRot = Math.max(maxRot, norm(wOf(s)));
    if (i % 4 === 0) {
      tt.push(i * 0.5);
      dpos.push(Math.max(ep, 1e-12));
      dvel.push(Math.max(ev, 1e-12));
    }
  }
  const mf = M0 - MDOT * T_END;
  const isp = THRUST / (MDOT * G0);
  const dvTsio = isp * G0 * Math.log(M0 / mf);
  const dvKernel = v.diag[DIAG_INDEX.DV_IDEAL_M_S]!;
  rows.push({ label: `Poussée ${THRUST / 1000} kN, débit ${MDOT} kg/s, ${T_END} s depuis ${alt / 1000} km, tangage ${pitch}° azimut ${az}° (vide, gravité sphérique, sans rotation de la Terre)`, value: `masse ${M0} → ${mf} kg ; Isp = ${isp.toFixed(1)} s`, reference: 'référence indépendante : masse ponctuelle, RK4 au pas de 5 ms, direction de poussée tirée de la géométrie de l\'ellipsoïde', verdict: 'info' });
  rows.push(rowMax('Position inertielle : noyau contre référence, écart maximal sur 60 s', maxPos, 1e-4, 'm'));
  rows.push(rowMax('Vitesse inertielle : noyau contre référence, écart maximal', maxVel, 1e-6, 'm/s'));
  rows.push(rowMax('Masse : noyau contre m₀ − ṁ·t, écart maximal', maxMass, 1e-9, 'kg'));
  rows.push(rowMax('ΔV idéal du noyau contre Tsiolkovski Isp·g₀·ln(m₀/m_f), écart relatif', dvKernel / dvTsio - 1, 1e-9, '(relatif)', `Tsiolkovski : ${dvTsio.toFixed(4)} m/s ; noyau : ${dvKernel.toFixed(4)} m/s`));
  rows.push(rowMax('Vitesse angulaire maximale (poussée dans l\'axe, au centre de gravité : aucune rotation attendue)', maxRot, 1e-12, 'rad/s'));
  const charts: VerifChart[] = [{ title: 'Noyau contre masse ponctuelle indépendante : écarts', xLabel: 't [s]', yLabel: 'écart', yLog: true, series: [{ name: 'position [m]', x: tt, y: dpos }, { name: 'vitesse [m/s]', x: tt, y: dvel }] }];
  return finish('mvt-translation-poussee', t0, rows, charts);
}

// --------------------------------------------------------------------------------------------------- calcul à la main
function runHand(): VerifResult {
  const t0 = performance.now();
  const lam = ((I_SYM[1] - I_SYM[0]) / I_SYM[1]) * 0.6;
  const w60 = symmetricTopOmega(I_SYM[0], I_SYM[1], [0.6, 0.35, -0.2], 60);
  const k = new RocketKernel();
  let v = k.reset(rigidVehicle(I_SYM), tumbleScenario([0.6, 0.35, -0.2], 30, 60, 0.01), new NullController());
  for (let i = 0; i < 1200; i += 1) v = k.step_frame(0.05);
  const w = wOf(v.state);
  const m0 = 1000;
  const mf = 520;
  const isp = 25_000 / (8 * G0);
  const dv = isp * G0 * Math.log(m0 / mf);
  const c = dcmFromEuler321(0, (90 * Math.PI) / 180, 0);
  const steps = [
    String.raw`\text{Précession libre : } \lambda=\frac{I_t-I_x}{I_t}\,\omega_x=\frac{1000-300}{1000}\times0{,}6=${lam.toFixed(4)}\ \text{rad/s}`,
    String.raw`\text{Après 60 s : angle } \lambda t=${(lam * 60).toFixed(3)}\ \text{rad}\ \Rightarrow\ (\omega_y,\omega_z)=(${w60[1].toFixed(6)},\ ${w60[2].toFixed(6)})\ \text{rad/s}`,
    String.raw`\text{Noyau : } (\omega_y,\omega_z)=(${w[1].toFixed(6)},\ ${w[2].toFixed(6)})\ \text{rad/s}`,
    String.raw`\text{Tsiolkovski : } \Delta v=I_{sp}\,g_0\ln\frac{m_0}{m_f}=\frac{F}{\dot m}\ln\frac{${m0}}{${mf}}=${(25_000 / 8).toFixed(0)}\times${Math.log(m0 / mf).toFixed(5)}=${dv.toFixed(2)}\ \text{m/s}`,
    String.raw`\text{Tangage } 90^\circ,\ \text{roulis et lacet nuls : } C_{x\text{ corps}}=(\cos\theta\cos\psi,\ \cos\theta\sin\psi,\ -\sin\theta)=(${c[0].toFixed(3)},\ ${c[1].toFixed(3)},\ ${c[2].toFixed(3)})\ \text{(vers le haut)}`,
  ];
  const rows: VerifRow[] = [
    rowMax('Précession : ω_y à 60 s, noyau contre calcul à la main', w[1] - w60[1], 1e-9, 'rad/s'),
    rowMax('Précession : ω_z à 60 s, noyau contre calcul à la main', w[2] - w60[2], 1e-9, 'rad/s'),
    rowMax('Tangage 90° : composante verticale de l\'axe x du corps vaut −sin θ', Math.abs(c[2]!) - 1, 1e-12, ''),
  ];
  // contrôle de cohérence rapide d'une rotation simple : un quart de tour autour de y
  const quart = rotationAngle(rotY(0), rotY(Math.PI / 2));
  rows.push(rowMax('Outil de mesure : angle du quart de tour autour de y retrouvé par la trace de C₂C₁ᵀ', quart - Math.PI / 2, 1e-12, 'rad', 'contrôle de ma propre fonction de mesure d\'angle'));
  void cross;
  void apply;
  void transpose;
  return finish('mvt-calcul-main', t0, rows, [], steps);
}

export const MOUVEMENT_RUNNERS: Record<string, () => VerifResult> = {
  'mvt-rotation-libre': runFreeRotation,
  'mvt-cinematique-ordre': runKinematicsOrder,
  'mvt-angles-euler': runEulerAngles,
  'mvt-translation-poussee': runThrustTranslation,
  'mvt-calcul-main': runHand,
};
