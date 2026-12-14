/**
 * Épreuves de la mécanique orbitale osculatrice et du bilan de vitesse (fiche 71). Références dans references_orbite.ts. Types seulement importés de verification_runs.ts.
 */
import { tr, DEFAULT_N1_FLAGS, DIAG_INDEX, STATE_INDEX, WGS84_F, WGS84_J2, WGS84_MU, WGS84_RE, type ScenarioSpec } from '@projetfusee/specs';
import { RocketKernel, computeOsculatingOrbit, tsiolkovskyDeltaV, type OrbitalElementsOut } from '@projetfusee/kernel';
import { GravityTurnController, NullController } from '@projetfusee/gnc';
import type { VerifChart, VerifResult, VerifRow } from './verification_runs.js';
import { DEFAULT_GENERIQUE_ASCENT_PARAMS as P, PRESET_PHYSICS_N3 } from './artifacts_builder.js';
import { getVentFlightData } from './verification_runs_vent.js';
import { elementsFromEnergyMomentum, expectedElements, geodeticToEcef, piecewiseTsiolkovsky, stateFromElements, type OrbitSpec } from './references_orbite.js';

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
const noOut = (): OrbitalElementsOut => ({ specificEnergyJKg: 0, angularMomentumM2S: 0, semiMajorAxisM: 0, eccentricity: 0, apogeeAltM: 0, perigeeAltM: 0, inclinationDeg: 0 });
const MU = WGS84_MU;

// ---------------------------------------------------------------------------------------------------------------- éléments osculateurs (problème inverse)
function runElements(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const out = noOut();
  let worst = { a: 0, e: 0, h: 0, en: 0, per: 0, apo: 0, inc: 0 };
  let n = 0;
  for (const e of [0, 0.01, 0.3, 0.7, 0.95]) for (const iDeg of [0, 28.5, 63.4, 90, 98, 180]) for (const [raan, argp, nu] of [[0, 0, 0], [40, 70, 130], [250, 300, 250], [120, 15, 355]] as const) for (const aKm of [6700, 26560, 42164]) {
    const o: OrbitSpec = { aM: aKm * 1000, e, iDeg, raanDeg: raan, argpDeg: argp, nuDeg: nu };
    const { r, v } = stateFromElements(MU, o);
    computeOsculatingOrbit(r[0], r[1], r[2], v[0], v[1], v[2], out);
    const x = expectedElements(MU, o);
    const rel = (a: number, b: number) => Math.abs(a / b - 1);
    worst = {
      a: Math.max(worst.a, rel(out.semiMajorAxisM, o.aM)), e: Math.max(worst.e, Math.abs(out.eccentricity - e)), h: Math.max(worst.h, rel(out.angularMomentumM2S, x.h)), en: Math.max(worst.en, rel(out.specificEnergyJKg, x.energy)),
      per: Math.max(worst.per, Math.abs(out.perigeeAltM + WGS84_RE - x.rPeri) / x.rPeri), apo: Math.max(worst.apo, Math.abs(out.apogeeAltM + WGS84_RE - x.rApo) / x.rApo), inc: Math.max(worst.inc, Math.abs(out.inclinationDeg - iDeg)),
    };
    n += 1;
  }
  rows.push(rowMax(tr(`Éléments osculateurs retrouvés sur ${n} orbites construites à partir de leurs éléments (e de 0 à 0,95, inclinaison 0° à 180°, trois demi-grands axes, quatre positions) : demi-grand axe`, `Osculating elements recovered on ${n} orbits built from their elements (e from 0 to 0.95, inclination 0° to 180°, three semi-major axes, four positions): semi-major axis`), worst.a, 1e-7, tr('(relatif)', '(relative)'), tr('l\'état (r, v) est construit par le repère périfocal et trois rotations, indépendamment du code ; le cas e = 0 limite la précision (excentricité calculée à 10⁻¹⁶ près d\'un vecteur nul)', 'the state (r, v) is built from the perifocal frame and three rotations, independently of the code; the e = 0 case limits precision (eccentricity computed to 10⁻¹⁶ from a null vector)')));
  rows.push(rowMax(tr('Excentricité', 'Eccentricity'), worst.e, 1e-8, ''));
  rows.push(rowMax(tr('Moment cinétique spécifique √(µ p)', 'Specific angular momentum √(µ p)'), worst.h, 1e-9, tr('(relatif)', '(relative)')));
  rows.push(rowMax(tr('Énergie spécifique −µ/(2a)', 'Specific energy −µ/(2a)'), worst.en, 1e-9, tr('(relatif)', '(relative)')));
  rows.push(rowMax(tr('Rayon de périgée p/(1 + e)', 'Periapsis radius p/(1 + e)'), worst.per, 1e-9, tr('(relatif)', '(relative)')));
  rows.push(rowMax(tr('Rayon d\'apogée p/(1 − e)', 'Apoapsis radius p/(1 − e)'), worst.apo, 1e-9, tr('(relatif)', '(relative)'), tr(`altitudes du code = rayon − R_E, avec R_E = ${WGS84_RE} m (rayon ÉQUATORIAL WGS-84) : sur une orbite polaire l'altitude au-dessus du sol local diffère de jusqu'à 21 km`, `code altitudes = radius − R_E, with R_E = ${WGS84_RE} m (WGS-84 EQUATORIAL radius): on a polar orbit the altitude above the local ground differs by up to 21 km`)));
  rows.push(rowMax(tr('Inclinaison (orbites rétrogrades 98° et 180° comprises)', 'Inclination (including retrograde orbits at 98° and 180°)'), worst.inc, 1e-7, '°'));
  // trajectoires non liées
  const par = stateFromElements(MU, { aM: 7000e3 * 0.5, e: 1, iDeg: 30, raanDeg: 10, argpDeg: 20, nuDeg: 60 }); // p = a(1-1) = 0 : parabole traitée à part
  void par;
  const hyp: OrbitSpec = { aM: -20_000e3, e: 1.5, iDeg: 51.6, raanDeg: 80, argpDeg: 30, nuDeg: 40 };
  const sh = stateFromElements(MU, hyp);
  computeOsculatingOrbit(sh.r[0], sh.r[1], sh.r[2], sh.v[0], sh.v[1], sh.v[2], out);
  const xh = expectedElements(MU, hyp);
  rows.push(rowMax(tr('Hyperbole (e = 1,5, a = −20 000 km) : excentricité, énergie (positive) et rayon de périgée', 'Hyperbola (e = 1.5, a = −20,000 km): eccentricity, energy (positive) and periapsis radius'), Math.max(Math.abs(out.eccentricity - 1.5), Math.abs(out.specificEnergyJKg / xh.energy - 1), Math.abs((out.perigeeAltM + WGS84_RE) / xh.rPeri - 1)), 1e-7, '', tr(`apogée fixée par convention à 10⁹ m : ${(out.apogeeAltM / 1000).toFixed(0)} km d'altitude affichée`, `apoapsis fixed by convention at 10⁹ m: ${(out.apogeeAltM / 1000).toFixed(0)} km displayed altitude`)));
  // dégénéré et suborbital
  computeOsculatingOrbit(0, 0, 100, 0, 0, 0, out);
  rows.push({ label: tr('Rayon inférieur à 1 km (état dégénéré) : éléments nuls et périgée = −R_E', 'Radius below 1 km (degenerate state): null elements and periapsis = −R_E'), value: tr(`a = ${out.semiMajorAxisM}, e = ${out.eccentricity}, périgée ${out.perigeeAltM} m`, `a = ${out.semiMajorAxisM}, e = ${out.eccentricity}, periapsis ${out.perigeeAltM} m`), tolerance: tr('a = 0, e = 0, périgée −R_E', 'a = 0, e = 0, periapsis −R_E'), verdict: out.semiMajorAxisM === 0 && out.eccentricity === 0 && out.perigeeAltM === -WGS84_RE ? 'pass' : 'fail' });
  const sub = stateFromElements(MU, { aM: 4000e3, e: 0.6, iDeg: 40, raanDeg: 0, argpDeg: 0, nuDeg: 0 });
  computeOsculatingOrbit(sub.r[0], sub.r[1], sub.r[2], sub.v[0], sub.v[1], sub.v[2], out);
  rows.push({ label: tr('Trajectoire suborbitale (périgée sous le sol : a = 4000 km, e = 0,6 ⇒ rayon de périgée 1600 km)', 'Suborbital trajectory (periapsis below ground: a = 4000 km, e = 0.6 ⇒ periapsis radius 1600 km)'), value: tr(`périgée ${(out.perigeeAltM / 1000).toFixed(1)} km, apogée ${(out.apogeeAltM / 1000).toFixed(1)} km`, `periapsis ${(out.perigeeAltM / 1000).toFixed(1)} km, apoapsis ${(out.apogeeAltM / 1000).toFixed(1)} km`), tolerance: tr(`périgée ${((1600e3 - WGS84_RE) / 1000).toFixed(1)} km (négatif : sous la surface), apogée ${((6400e3 - WGS84_RE) / 1000).toFixed(1)} km`, `periapsis ${((1600e3 - WGS84_RE) / 1000).toFixed(1)} km (negative: below the surface), apoapsis ${((6400e3 - WGS84_RE) / 1000).toFixed(1)} km`), verdict: Math.abs(out.perigeeAltM - (1600e3 - WGS84_RE)) < 1 && Math.abs(out.apogeeAltM - (6400e3 - WGS84_RE)) < 1 ? 'pass' : 'fail' });
  // parabole : e = 1 → a infini : la fonction renvoie a = 1e12 si |ε| < 10⁻⁶
  const vEsc = Math.sqrt((2 * MU) / 7000e3);
  computeOsculatingOrbit(7000e3, 0, 0, 0, vEsc, 0, out);
  rows.push({ label: tr('Parabole (vitesse de libération à 7000 km) : excentricité et rayon de périgée', 'Parabola (escape speed at 7000 km): eccentricity and periapsis radius'), value: tr(`e = ${out.eccentricity.toFixed(9)}, périgée ${(out.perigeeAltM + WGS84_RE) / 1000} km`, `e = ${out.eccentricity.toFixed(9)}, periapsis ${(out.perigeeAltM + WGS84_RE) / 1000} km`), tolerance: tr('e = 1 à 10⁻⁶, périgée 7000 km', 'e = 1 to 10⁻⁶, periapsis 7000 km'), verdict: Math.abs(out.eccentricity - 1) < 1e-6 && Math.abs((out.perigeeAltM + WGS84_RE) / 7000e3 - 1) < 1e-6 ? 'pass' : 'fail', reference: tr('branche non liée : apogée fixée à 10⁹ m par convention', 'unbound branch: apoapsis fixed at 10⁹ m by convention') });
  return finish('orb-elements', t0, rows, []);
}

// ---------------------------------------------------------------------------------------------------------------- vol en vide : conservation et câblage des diagnostics
function runCoast(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const vd = getVentFlightData();
  if (!vd) return finish('orb-coup', t0, [{ label: tr('Données du micro-lanceur non fournies', 'Micro-launcher data not supplied'), value: tr('épreuve non exécutée', 'test not run'), verdict: 'info' }], []);
  const sc = (flags: Partial<ScenarioSpec['flags']>): ScenarioSpec => ({ id: 'ORB', title: 'orbite', initial: { latDeg: 28.5, lonDeg: -80, altM: 400_000, azimuthDeg: 90, pitchDeg: 0, vNed0: [0, 7670, 0], omegaB0: [0, 0, 0] }, flags: { ...DEFAULT_N1_FLAGS, atmosphere: false, jetDamping: false, earthJ2: false, earthRotation: false, ...flags }, propulsionMode: 'none', dtInternalS: 1, prngSeed: 1 } as unknown as ScenarioSpec);
  const run = (flags: Partial<ScenarioSpec['flags']>, tEnd: number, frame: number) => {
    const k = new RocketKernel();
    let v = k.reset(vd.vehicle, sc(flags), new NullController(), vd.propulsion);
    const r0 = geodeticToEcef(28.5, -80, 400_000, WGS84_RE, WGS84_F);
    const rows0: Array<{ t: number; r: [number, number, number]; v: [number, number, number]; diag: Float64Array; m: number }> = [];
    const snap = () => rows0.push({ t: v.t, r: [r0[0] + v.state[STATE_INDEX.DR_ECI_X]!, r0[1] + v.state[STATE_INDEX.DR_ECI_Y]!, r0[2] + v.state[STATE_INDEX.DR_ECI_Z]!], v: [v.state[STATE_INDEX.V_ECI_X]!, v.state[STATE_INDEX.V_ECI_Y]!, v.state[STATE_INDEX.V_ECI_Z]!], diag: Float64Array.from(v.diag), m: v.state[STATE_INDEX.MASS]! });
    v = k.step_frame(frame);
    snap();
    for (let i = 0; i < Math.round(tEnd / frame) - 1; i += 1) { v = k.step_frame(frame); snap(); }
    return rows0;
  };
  const s = run({}, 3000, 10);
  const el0 = elementsFromEnergyMomentum(MU, s[0]!.r, s[0]!.v);
  let dE = 0, dH = 0, dA = 0, dE2 = 0;
  let wire = 0;
  for (const p of s) {
    const el = elementsFromEnergyMomentum(MU, p.r, p.v);
    dE = Math.max(dE, Math.abs(el.energy / el0.energy - 1));
    dH = Math.max(dH, Math.abs(el.h / el0.h - 1));
    dA = Math.max(dA, Math.abs(el.aM / el0.aM - 1));
    dE2 = Math.max(dE2, Math.abs(el.e - el0.e));
    // câblage des diagnostics : unités (km, MJ/kg) et formules, contre la voie indépendante
    wire = Math.max(wire, Math.abs(p.diag[DIAG_INDEX.SPEC_ENERGY_MJ_KG]! * 1e6 / el.energy - 1), Math.abs(p.diag[DIAG_INDEX.ECCENTRICITY]! - el.e), Math.abs((p.diag[DIAG_INDEX.APOGEE_KM]! * 1e3 + WGS84_RE) / el.rApo - 1), Math.abs((p.diag[DIAG_INDEX.PERIGEE_KM]! * 1e3 + WGS84_RE) / el.rPeri - 1), Math.abs(p.diag[DIAG_INDEX.INCLINATION_DEG]! - el.incDeg) / 90);
  }
  rows.push(rowMax(tr(`Vol libre de 3000 s (≈ 0,54 période) sans poussée, sans atmosphère, sans J2 ni rotation de la Terre : énergie spécifique contre sa valeur initiale (${(el0.rPeri / 1000 - WGS84_RE / 1000).toFixed(0)} km × ${(el0.rApo / 1000 - WGS84_RE / 1000).toFixed(0)} km, e = ${el0.e.toFixed(4)})`, `3000 s free flight (≈ 0.54 period) with no thrust, no atmosphere, no J2 or Earth rotation: specific energy against its initial value (${(el0.rPeri / 1000 - WGS84_RE / 1000).toFixed(0)} km × ${(el0.rApo / 1000 - WGS84_RE / 1000).toFixed(0)} km, e = ${el0.e.toFixed(4)})`), dE, 1e-8, tr('(relatif)', '(relative)'), tr('pas de 1 s, RK4', '1 s step, RK4')));
  rows.push(rowMax(tr('Moment cinétique spécifique', 'Specific angular momentum'), dH, 1e-8, tr('(relatif)', '(relative)')));
  rows.push(rowMax(tr('Demi-grand axe osculateur', 'Osculating semi-major axis'), dA, 1e-8, tr('(relatif)', '(relative)')));
  rows.push(rowMax(tr('Excentricité osculatrice', 'Osculating eccentricity'), dE2, 1e-8, ''));
  rows.push(rowMax(tr('Diagnostics du noyau (énergie en MJ/kg, excentricité, apogée et périgée en km, inclinaison) contre les éléments recalculés par énergie et moment cinétique à partir de l\'état inertiel', 'Kernel diagnostics (energy in MJ/kg, eccentricity, apoapsis and periapsis in km, inclination) against elements recomputed from energy and angular momentum of the inertial state'), wire, 1e-7, tr('(relatif)', '(relative)'), tr('vérifie les unités et le câblage des 5 diagnostics à chaque image', 'checks the units and wiring of the 5 diagnostics at every frame')));
  // J2 : la précession du nœud existe quand J2 est actif
  const j2 = run({ earthJ2: true }, 3000, 10);
  const node = (p: { r: [number, number, number]; v: [number, number, number] }) => { const h = [p.r[1] * p.v[2] - p.r[2] * p.v[1], p.r[2] * p.v[0] - p.r[0] * p.v[2], p.r[0] * p.v[1] - p.r[1] * p.v[0]]; return Math.atan2(h[0]!, -h[1]!); };
  const dOmega = ((node(j2[j2.length - 1]!) - node(j2[0]!) + Math.PI) % (2 * Math.PI)) - Math.PI;
  const a = el0.aM;
  const nMean = Math.sqrt(MU / a ** 3);
  const J2 = WGS84_J2;
  const pParam = el0.h ** 2 / MU;
  const rate = -1.5 * J2 * (WGS84_RE / pParam) ** 2 * nMean * Math.cos((el0.incDeg * Math.PI) / 180);
  const dOmegaRef = rate * 3000;
  rows.push({ label: tr('Précession du nœud avec J2 sur 3000 s (orbite de 400 km à 28,5°) : variation de l\'ascension droite du nœud contre −(3/2) J₂ (R/p)² n cos i × 3000 s', 'Node precession with J2 over 3000 s (400 km orbit at 28.5°): change in right ascension of the node against −(3/2) J₂ (R/p)² n cos i × 3000 s'), value: tr(`${(dOmega * 1e3).toFixed(4)} mrad mesurée ; ${(dOmegaRef * 1e3).toFixed(4)} mrad théorique`, `${(dOmega * 1e3).toFixed(4)} mrad measured; ${(dOmegaRef * 1e3).toFixed(4)} mrad theoretical`), tolerance: tr('à 15 % près (première approximation séculaire, sans les termes périodiques)', 'within 15 % (first secular approximation, without periodic terms)'), verdict: Math.abs(dOmega / dOmegaRef - 1) < 0.15 ? 'pass' : 'fail', reference: tr('la théorie donne un taux moyen séculaire ; sur une demi-période la partie périodique de J₂ pèse encore  ; J₂ = 1,08263·10⁻³ (WGS84_J2 des specs)', 'theory gives a mean secular rate; over a half period the periodic part of J₂ still weighs in; J₂ = 1.08263·10⁻³ (WGS84_J2 from specs)') });
  return finish('orb-coup', t0, rows, [{ title: tr('Altitude pendant le vol libre', 'Altitude during free flight'), xLabel: 't [s]', yLabel: 'altitude [km]', series: [{ name: tr('noyau', 'kernel'), x: s.map((p) => p.t), y: s.map((p) => p.diag[DIAG_INDEX.ALT_M]! / 1000) }] }]);
}

// ---------------------------------------------------------------------------------------------------------------- bilan de vitesse
function runBudget(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const vd = getVentFlightData();
  if (!vd) return finish('dv-bilan', t0, [{ label: tr('Données du micro-lanceur non fournies', 'Micro-launcher data not supplied'), value: tr('épreuve non exécutée', 'test not run'), verdict: 'info' }], []);
  const sc = { id: 'DV', title: 'bilan', initial: { latDeg: 28.57, lonDeg: -80.65, altM: 0, azimuthDeg: 90, pitchDeg: 90 }, flags: { ...PRESET_PHYSICS_N3, earthRotation: false }, propulsionMode: 'steady_only', dtInternalS: 0.02, prngSeed: 7 } as unknown as ScenarioSpec;
  const ctrl = new GravityTurnController({ kp: P.kp, kd: P.kd, ki: P.ki ?? 0, stateflowEnabled: true, integralLimitRad: 0.08, useNotch: P.useNotch, notchF0Hz: P.notchF0Hz, notchZetaNum: P.notchZetaNum, notchZetaDen: P.notchZetaDen, towerHeightM: vd.vehicle.pad.towerHeightM, authorityGainScheduling: true, betaMaxDeg: P.betaMaxDeg, tKickS: P.tKickS, kickDeg: P.kickDeg, kickDurationS: P.kickDurationS, azimuthDeg: 90, qBucketStartPa: P.qBucketStartPa, qLimitPa: P.qLimitPa, throttleMin: P.throttleMin, tBucketEndS: P.tBucketEndS } as never);
  const k = new RocketKernel();
  let v = k.reset(vd.vehicle, sc, ctrl as never, vd.propulsion);
  const ve: number[] = [];
  const m: number[] = [];
  const t: number[] = [];
  const dvI: number[] = [];
  const speed: number[] = [];
  const steps = 300;
  for (let i = 0; i <= steps; i += 1) {
    if (i > 0) v = k.step_frame(0.2);
    const d = v.diag;
    const mdot = d[DIAG_INDEX.MDOT_KG_S]!;
    ve.push(mdot > 0 ? d[DIAG_INDEX.THRUST_N]! / mdot : 0);
    m.push(v.state[STATE_INDEX.MASS]!);
    t.push(v.t);
    dvI.push(d[DIAG_INDEX.DV_IDEAL_M_S]!);
    speed.push(Math.hypot(d[DIAG_INDEX.V_NED_N]!, d[DIAG_INDEX.V_NED_E]!, d[DIAG_INDEX.V_NED_D]!));
  }
  const last = v.diag;
  const ref = piecewiseTsiolkovsky(ve.slice(0, -1).map((x, i) => 0.5 * (x + ve[i + 1]!)), m);
  rows.push(rowMax(tr(`Vitesse caractéristique idéale du noyau à 60 s de vol (${last[DIAG_INDEX.DV_IDEAL_M_S]!.toFixed(1)} m/s) contre Σ vₑ ln(mᵢ/mᵢ₊₁) calculée sur les images (vₑ = poussée/débit)`, `Kernel ideal characteristic velocity at 60 s of flight (${last[DIAG_INDEX.DV_IDEAL_M_S]!.toFixed(1)} m/s) against Σ vₑ ln(mᵢ/mᵢ₊₁) computed over the frames (vₑ = thrust/flow)`), last[DIAG_INDEX.DV_IDEAL_M_S]! / ref - 1, 5e-3, tr('(relatif)', '(relative)'), tr('indépendant : la référence n\'utilise que les diagnostics de poussée, de débit et la masse ; l\'écart vient du pas de 0,2 s des images (poussée variable)', 'independent: the reference only uses the thrust, flow and mass diagnostics; the deviation comes from the 0.2 s frame step (variable thrust)')));
  const budget = last[DIAG_INDEX.DV_IDEAL_M_S]! - last[DIAG_INDEX.DV_GRAV_LOSS_M_S]! - last[DIAG_INDEX.DV_DRAG_LOSS_M_S]! - last[DIAG_INDEX.DV_STEER_LOSS_M_S]!;
  const gain = speed[speed.length - 1]! - speed[0]!;
  rows.push(rowMax(tr(`Identité du bilan : vitesse atteinte (${gain.toFixed(1)} m/s, repère inertiel, Terre sans rotation) = idéal − gravité − traînée − pilotage (${budget.toFixed(1)} m/s)`, `Budget identity: speed reached (${gain.toFixed(1)} m/s, inertial frame, non-rotating Earth) = ideal − gravity − drag − steering (${budget.toFixed(1)} m/s)`), gain / budget - 1, 1e-6, tr('(relatif)', '(relative)'), tr(`pertes : gravité ${last[DIAG_INDEX.DV_GRAV_LOSS_M_S]!.toFixed(1)}, traînée ${last[DIAG_INDEX.DV_DRAG_LOSS_M_S]!.toFixed(1)}, pilotage ${last[DIAG_INDEX.DV_STEER_LOSS_M_S]!.toFixed(2)} m/s ; la vitesse est celle du diagnostic V_NED`, `losses: gravity ${last[DIAG_INDEX.DV_GRAV_LOSS_M_S]!.toFixed(1)}, drag ${last[DIAG_INDEX.DV_DRAG_LOSS_M_S]!.toFixed(1)}, steering ${last[DIAG_INDEX.DV_STEER_LOSS_M_S]!.toFixed(2)} m/s; the speed is that of the V_NED diagnostic`)));
  const mono = dvI.every((x, i) => i === 0 || x >= dvI[i - 1]! - 1e-9);
  rows.push({ label: tr('Les quatre cumuls sont des cumuls croissants de grandeurs positives (idéal, gravité en montée, traînée, pilotage)', 'The four totals are increasing totals of positive quantities (ideal, gravity on ascent, drag, steering)'), value: tr(`idéal croissant : ${mono ? 'oui' : 'NON'} ; gravité ${last[DIAG_INDEX.DV_GRAV_LOSS_M_S]!.toFixed(1)} ≥ 0 ; traînée ${last[DIAG_INDEX.DV_DRAG_LOSS_M_S]!.toFixed(1)} ≥ 0 ; pilotage ${last[DIAG_INDEX.DV_STEER_LOSS_M_S]!.toFixed(2)} ≥ 0`, `ideal increasing: ${mono ? 'yes' : 'NO'}; gravity ${last[DIAG_INDEX.DV_GRAV_LOSS_M_S]!.toFixed(1)} ≥ 0; drag ${last[DIAG_INDEX.DV_DRAG_LOSS_M_S]!.toFixed(1)} ≥ 0; steering ${last[DIAG_INDEX.DV_STEER_LOSS_M_S]!.toFixed(2)} ≥ 0`), tolerance: tr('croissant, tous ≥ 0', 'increasing, all ≥ 0'), verdict: mono && last[DIAG_INDEX.DV_GRAV_LOSS_M_S]! >= 0 && last[DIAG_INDEX.DV_DRAG_LOSS_M_S]! >= 0 && last[DIAG_INDEX.DV_STEER_LOSS_M_S]! >= 0 ? 'pass' : 'fail' });
  // Tsiolkovsky du code
  const isp = 311;
  rows.push(rowMax(tr('tsiolkovskyDeltaV(311 s, 3, 1) contre 311 × 9,80665 × ln 3 à la main = 3350,62 m/s', 'tsiolkovskyDeltaV(311 s, 3, 1) against 311 × 9.80665 × ln 3 by hand = 3350.62 m/s'), tsiolkovskyDeltaV(311, 3, 1) - 3350.62, 0.01, 'm/s'));
  rows.push({ label: tr('tsiolkovskyDeltaV : masses incohérentes (m_final ≥ m₀, m_final ≤ 0)', 'tsiolkovskyDeltaV: inconsistent masses (m_final ≥ m₀, m_final ≤ 0)'), value: `${tsiolkovskyDeltaV(isp, 1, 2)} et ${tsiolkovskyDeltaV(isp, 2, 0)}`, tolerance: '0 et 0', verdict: tsiolkovskyDeltaV(isp, 1, 2) === 0 && tsiolkovskyDeltaV(isp, 2, 0) === 0 ? 'pass' : 'fail' });
  // vitesse circulaire de référence à la main
  const vc = Math.sqrt(MU / (WGS84_RE + 400_000));
  rows.push(rowMax(tr('Vitesse circulaire à 400 km à la main : √(µ/(R_E + h)) = √(3,986004418·10¹⁴/6 778 137) = 7 668,6 m/s', 'Circular speed at 400 km by hand: √(µ/(R_E + h)) = √(3.986004418·10¹⁴/6,778,137) = 7,668.6 m/s'), vc - 7668.6, 0.2, 'm/s'));
  return finish('dv-bilan', t0, rows, [{ title: tr('Bilan de vitesse du micro-lanceur : vitesse caractéristique idéale selon le temps', 'Micro-launcher velocity budget: ideal characteristic velocity versus time'), xLabel: 't [s]', yLabel: tr('ΔV idéal [m/s]', 'ideal ΔV [m/s]'), series: [{ name: tr('noyau', 'kernel'), x: t, y: dvI }, { name: tr('vitesse atteinte', 'speed reached'), x: t, y: speed.map((s) => s - speed[0]!) , dashed: true }] }]);
}

export const ORBITE_RUNNERS: Record<string, () => VerifResult> = {
  'orb-elements': runElements,
  'orb-coup': runCoast,
  'dv-bilan': runBudget,
};
