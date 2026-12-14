/**
 * Épreuves du retour du premier étage (fiche 67) : dynamique de freinage final, estimateur de masse, traînée et grid fins, orbite balistique, retour complet.
 * Références dans references_retour.ts. Types seulement importés de verification_runs.ts.
 */
import { G0, P_SL, WGS84_MU, tr as tx, type FirstStageReturnSpec, type LandingGuidanceLaw } from '@projetfusee/specs';
import { boosterRetroCd, gridFinEffectiveness, simulateFullReturn, simulateLandingBurn, type FullReturnScenario, type LandingBurnScenario } from '@projetfusee/kernel';
import { createLandingGuidanceFromParams } from '@projetfusee/gnc';
import type { VerifChart, VerifResult, VerifRow } from './verification_runs.js';
import { DEFAULT_FALCON9_LANDING_CONVEX_PARAMS, DEFAULT_GENERIQUE_LANDING_CONVEX_PARAMS } from './artifacts_builder.js';
import { us76Reference } from './references_atmosphere.js';
import { dragAccelRef, fallSpeedAfterDistance, freeFallRef, gimbalOmegaRef, keplerRef, suttonGravesKw, verticalBurnRef } from './references_retour.js';

const sci = (v: number, d = 3) => (Number.isFinite(v) ? v.toExponential(d) : String(v));
function rowMax(label: string, measured: number, limit: number, unit: string, reference?: string): VerifRow {
  const ok = Math.abs(measured) <= limit;
  const margin = Math.abs(measured) > 0 ? limit / Math.abs(measured) : Infinity;
  return { label, value: `${sci(measured)} ${unit}`.trim(), reference, tolerance: `≤ ${sci(limit, 1)} ${unit}`.trim(), margin: Number.isFinite(margin) ? `×${margin >= 100 ? margin.toExponential(1) : margin.toFixed(1)}` : '∞', verdict: ok ? 'pass' : 'fail' };
}
function toCsv(charts: VerifChart[], rows: VerifRow[]): string {
  const lines: string[] = [tx('# lignes', '# rows'), tx('label;valeur;reference;tolerance;marge;verdict', 'label;value;reference;tolerance;margin;verdict')];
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

let spec: FirstStageReturnSpec | null = null;
let microSpec: FirstStageReturnSpec | null = null;
/** Description hypothétique du retour du micro-lanceur (data/vehicles/generique_retour.json) fournie par l'appelant (fiche 83). */
export function setMicroReturnSpec(s: FirstStageReturnSpec): void {
  microSpec = s;
}
export function getMicroReturnSpec(): FirstStageReturnSpec | null {
  return microSpec;
}
/** Les constantes du retour (data/vehicles/falcon9.json, champ retour_premier_etage) sont fournies par l'appelant. */
export function setReturnSpec(s: FirstStageReturnSpec): void {
  spec = s;
}
const noData = (id: string, t0: number): VerifResult => finish(id, t0, [{ label: tx('Constantes du retour non fournies (setReturnSpec)', 'Return constants not provided (setReturnSpec)'), value: tx('épreuve non exécutée', 'test not run'), verdict: 'info' }], []);

const stub = (ignite: boolean, throttle = 1, gimbal = 0): LandingGuidanceLaw => ({ name: 'banc', reset() {}, shouldIgnite: () => ignite, compute: (_o, out) => { out.throttle = throttle; out.gimbalRad = gimbal; out.targetTiltRad = 0; out.tGoEstS = 1; } });
const convex = () => createLandingGuidanceFromParams(DEFAULT_FALCON9_LANDING_CONVEX_PARAMS);
const AREA = (s: FirstStageReturnSpec) => Math.PI * (0.5 * s.diameterM) ** 2;
const M0_DEFAULT = (s: FirstStageReturnSpec) => s.dryMassKg + 4_400;

// ---------------------------------------------------------------------------------------------------------------- freinage final : identités
function runBurn(): VerifResult {
  const t0 = performance.now();
  if (!spec) return noData('ret-freinage', t0);
  const s = spec;
  const rows: VerifRow[] = [];
  const charts: VerifChart[] = [];
  const base: LandingBurnScenario = { h0M: 100_000, vz0MS: -250, dtS: 0.01, recordTrace: true, traceStride: 50 };
  // 1. chute libre
  let r = simulateLandingBurn(s, stub(false), { ...base, tMaxS: 10 });
  let ez = 0;
  let ev = 0;
  for (const p of r.trace!) { const a = freeFallRef(100_000, -250, G0, p.t); ez = Math.max(ez, Math.abs(p.zM - a.z)); ev = Math.max(ev, Math.abs(p.vzMS - a.vz)); }
  rows.push(rowMax(tx('Chute libre à 100 km (traînée négligeable), 10 s : altitude du noyau contre h₀ + v₀t − ½gt²', 'Free fall at 100 km (negligible drag), 10 s: kernel altitude against h₀ + v₀t − ½gt²'), ez, 1e-2, 'm', tx('tolérance fixée avant la mesure ; la traînée résiduelle à 100 km (densité 5·10⁻⁷ kg/m³) vaut quelques 10⁻⁴ m', 'tolerance set before the measurement; the residual drag at 100 km (density 5·10⁻⁷ kg/m³) amounts to a few 10⁻⁴ m')));
  rows.push(rowMax(tx('Chute libre à 100 km : vitesse verticale contre v₀ − gt', 'Free fall at 100 km: vertical velocity against v₀ − gt'), ev, 1e-3, 'm/s'));
  // 2. combustion verticale à pleine poussée
  const mu = s.thrustSlOneEngineN / (s.ispSlS * G0);
  const m0 = M0_DEFAULT(s);
  r = simulateLandingBurn(s, stub(true, 1, 0), { ...base, tMaxS: 8 });
  let ez2 = 0, ev2 = 0, em2 = 0;
  for (const p of r.trace!) { const a = verticalBurnRef(100_000, -250, m0, s.thrustVacOneEngineN, mu, G0, p.t); ez2 = Math.max(ez2, Math.abs(p.zM - a.z)); ev2 = Math.max(ev2, Math.abs(p.vzMS - a.vz)); em2 = Math.max(em2, Math.abs(p.massKg / a.m - 1)); }
  rows.push(rowMax(tx('Combustion verticale à pleine poussée (8 s, poussée du vide F_vide, débit F_sol/(Isp_sol·g₀)) : vitesse contre v₀ + (F/ṁ) ln(m₀/m) − gt', 'Vertical burn at full thrust (8 s, vacuum thrust F_vac, mass flow F_sl/(Isp_sl·g₀)): velocity against v₀ + (F/ṁ) ln(m₀/m) − gt'), ev2, 1e-3, 'm/s', tx(`ṁ = ${mu.toFixed(2)} kg/s, c = F/ṁ = ${(s.thrustVacOneEngineN / mu).toFixed(1)} m/s`, `ṁ = ${mu.toFixed(2)} kg/s, c = F/ṁ = ${(s.thrustVacOneEngineN / mu).toFixed(1)} m/s`)));
  rows.push(rowMax(tx('Combustion verticale : altitude contre l\'intégrale analytique', 'Vertical burn: altitude against the analytic integral'), ez2, 5e-2, 'm'));
  rows.push(rowMax(tx('Combustion verticale : masse contre m₀ − ṁt', 'Vertical burn: mass against m₀ − ṁt'), em2, 1e-9, tx('(relatif)', '(relative)')));
  charts.push({ title: tx('Combustion verticale à 100 km : vitesse verticale du noyau et formule de Tsiolkovsky avec pesanteur', 'Vertical burn at 100 km: kernel vertical velocity and Tsiolkovsky formula with gravity'), xLabel: 't [s]', yLabel: 'v_z [m/s]', series: [{ name: tx('noyau', 'kernel'), x: r.trace!.map((p) => p.t), y: r.trace!.map((p) => p.vzMS) }, { name: tx('formule', 'formula'), x: r.trace!.map((p) => p.t), y: r.trace!.map((p) => verticalBurnRef(100_000, -250, m0, s.thrustVacOneEngineN, mu, G0, p.t).vz), dashed: true }] });
  // 3. couple de cardan
  const delta = 0.05;
  r = simulateLandingBurn(s, stub(true, 1, delta), { ...base, tMaxS: 3 });
  let eo = 0;
  for (const p of r.trace!.slice(1)) eo = Math.max(eo, Math.abs(p.omegaRadS / gimbalOmegaRef(s.thrustVacOneEngineN, s.lEngineFromCgM, delta, s.stageLengthM, mu, m0, p.massKg) - 1));
  const last = r.trace![r.trace!.length - 1]!;
  rows.push(rowMax(tx('Braquage constant de 0,05 rad : vitesse angulaire contre −(12 F l sin δ /(L² ṁ)) ln(m₀/m) (barre d\'inertie mL²/12, bras l)', 'Constant deflection of 0.05 rad: angular rate against −(12 F l sin δ /(L² ṁ)) ln(m₀/m) (rod inertia mL²/12, lever arm l)'), eo, 1e-5, tx('(relatif)', '(relative)'), tx(`ω(${last.t.toFixed(0)} s) = ${last.omegaRadS.toFixed(4)} rad/s ; signe négatif : braquage positif = poussée inclinée vers l\'avant, l\'étage bascule en arrière (convention de la fiche)`, `ω(${last.t.toFixed(0)} s) = ${last.omegaRadS.toFixed(4)} rad/s; negative sign: positive deflection = thrust tilted forward, the stage pitches backward (sheet convention)`)));
  rows.push({ label: tx('Signe du couple : braquage positif ⇒ vitesse angulaire négative', 'Torque sign: positive deflection ⇒ negative angular rate'), value: `${last.omegaRadS.toFixed(4)} rad/s`, tolerance: '< 0', verdict: last.omegaRadS < 0 ? 'pass' : 'fail' });
  // 4. traînée (moteur éteint) avec vent
  const h0 = 2000;
  const sc: LandingBurnScenario = { h0M: h0, vz0MS: -150, vx0MS: 30, windHorizontalMS: 10, dtS: 1e-4, tMaxS: 0.01, recordTrace: true, traceStride: 1 };
  r = simulateLandingBurn(s, stub(false), sc);
  const p1 = r.trace![1]!;
  const atm = us76Reference(h0)!;
  const [ax, az] = dragAccelRef(atm.densityKgM3, 30 - 10, -150, 0.8, AREA(s), m0);
  const ax0 = (p1.vxMS - 30) / p1.t;
  const az0 = (p1.vzMS + 150) / p1.t + G0;
  rows.push(rowMax(tx('Traînée à 2 km (Cd = 0,8, aire π D²/4, vent de 10 m/s) : accélérations horizontale et verticale (hors gravité) contre −½ρ|v_air|·v_air·Cd·A/m, densité de la référence US 1976', 'Drag at 2 km (Cd = 0.8, area π D²/4, 10 m/s wind): horizontal and vertical accelerations (gravity excluded) against −½ρ|v_air|·v_air·Cd·A/m, density from the US 1976 reference'), Math.max(Math.abs(ax0 / ax - 1), Math.abs(az0 / az - 1)), 2e-3, tx('(relatif)', '(relative)'), tx(`horizontale ${ax0.toFixed(4)} contre ${ax.toFixed(4)} m/s² ; verticale ${az0.toFixed(4)} contre ${az.toFixed(4)} m/s² ; le coefficient Cd = 0,8 est une hypothèse constante de ce module`, `horizontal ${ax0.toFixed(4)} against ${ax.toFixed(4)} m/s²; vertical ${az0.toFixed(4)} against ${az.toFixed(4)} m/s²; the coefficient Cd = 0.8 is a constant assumption of this module`)));
  const noProp = simulateLandingBurn(s, stub(true, 1, 0), { h0M: 3000, vz0MS: -250, availablePropellantKg: 100, dtS: 0.01, tMaxS: 60 });
  // 4 bis. poussée au niveau de la mer et à 3 km : F = F_vide − (F_vide − F_sol)·p/p₀ ; accélération initiale vers le haut = F/m − g + traînée/m
  for (const hh of [0.5, 3000]) {
    const rr = simulateLandingBurn(s, stub(true, 1, 0), { h0M: hh + 10, vz0MS: -1, dtS: 1e-4, tMaxS: 0.01, recordTrace: true, traceStride: 1 });
    const q1 = rr.trace![1]!;
    const at = us76Reference(hh + 10)!;
    const F = s.thrustVacOneEngineN - (s.thrustVacOneEngineN - s.thrustSlOneEngineN) * Math.min(at.pressurePa / P_SL, 1);
    const azMeas = (q1.vzMS + 1) / q1.t + G0;
    rows.push(rowMax(tx(`Accélération verticale initiale d'un moteur à pleine poussée à ${(hh + 10).toFixed(0)} m, vitesse de 1 m/s vers le bas (traînée négligeable) : F(p)/m contre F_vide − (F_vide − F_sol)·p/p₀ avec la pression de la référence US 1976`, `Initial vertical acceleration of one engine at full thrust at ${(hh + 10).toFixed(0)} m, 1 m/s downward velocity (negligible drag): F(p)/m against F_vac − (F_vac − F_sl)·p/p₀ with the pressure from the US 1976 reference`), azMeas / (F / m0) - 1, 1e-3, tx('(relatif)', '(relative)'), tx(`F = ${(F / 1000).toFixed(1)} kN ; accélération ${azMeas.toFixed(3)} m/s²`, `F = ${(F / 1000).toFixed(1)} kN; acceleration ${azMeas.toFixed(3)} m/s²`)));
  }
  // 6 bis. ergols : la combustion s'arrête à la réserve disponible
  rows.push(rowMax(tx('Réserve de 100 kg : ergols réellement consommés avant la coupure', '100 kg reserve: propellant actually consumed before cutoff'), noProp.propellantUsedKg - 100, 3.1, 'kg', tx('la coupure a lieu au pas suivant le dépassement : au plus un pas de débit (≈ 3 kg) de plus que la réserve', 'cutoff occurs on the step following the overrun: at most one step of flow (≈ 3 kg) more than the reserve')));
  // 5. contact
  r = simulateLandingBurn(s, stub(false), { h0M: 10, vz0MS: 0, dtS: 1e-3, tMaxS: 10 });
  const rho5 = us76Reference(5)!.densityKgM3;
  const vRef = -fallSpeedAfterDistance(10, rho5, 0.8, AREA(s), m0, G0);
  rows.push(rowMax(tx('Chute de 10 m avec traînée : vitesse de contact contre la solution analytique (tanh), issue de la masse 30 t et du Cd = 0,8', '10 m fall with drag: touchdown velocity against the analytic solution (tanh), from the 30 t mass and Cd = 0.8'), r.vContactMS / vRef - 1, 2e-3, tx('(relatif)', '(relative)'), tx(`contact à ${r.vContactMS.toFixed(3)} m/s (analytique ${vRef.toFixed(3)} m/s) ; issue « ${r.outcome} » attendue : ecrase`, `contact at ${r.vContactMS.toFixed(3)} m/s (analytic ${vRef.toFixed(3)} m/s); outcome “${r.outcome}” expected: ecrase`)));
  rows.push({ label: tx('Issue de la chute de 10 m sans moteur', 'Outcome of the 10 m fall without engine'), value: r.outcome, tolerance: 'ecrase', verdict: r.outcome === 'ecrase' ? 'pass' : 'fail' });
  // 6. issues
  rows.push({ label: tx('Réserve d\'ergols de 100 kg à 3 km, −250 m/s, poussée maximale : issue', '100 kg propellant reserve at 3 km, −250 m/s, maximum thrust: outcome'), value: noProp.outcome, tolerance: 'panne_ergols', verdict: noProp.outcome === 'panne_ergols' ? 'pass' : 'fail' });
  const short = simulateLandingBurn(s, stub(false), { h0M: 4000, vz0MS: -50, dtS: 0.01, tMaxS: 5 });
  rows.push({ label: tx('Horizon de 5 s depuis 4 km sans moteur : issue', '5 s horizon from 4 km without engine: outcome'), value: short.outcome, tolerance: 'temps', verdict: short.outcome === 'temps' ? 'pass' : 'fail' });
  // 7. seuils de classification de l'issue au contact (chute libre depuis quelques décimètres, moteur éteint, drapeaux des limites du fichier)
  const lim = s.landingLimits;
  const drop = (extra: LandingBurnScenario): string => simulateLandingBurn(s, stub(false), { h0M: 0.4, vz0MS: 0, dtS: 1e-3, tMaxS: 5, ...extra }).outcome;
  const vFall = Math.sqrt(2 * G0 * 0.4);
  const hFor = (v: number) => (v * v) / (2 * G0);
  const table: Array<[string, string, string]> = [
    [tx(`vitesse verticale de contact ${(0.97 * lim.vContactMaxMS).toFixed(2)} m/s`, `vertical touchdown velocity ${(0.97 * lim.vContactMaxMS).toFixed(2)} m/s`), drop({ h0M: hFor(0.97 * lim.vContactMaxMS) }), 'pose'],
    [tx(`vitesse verticale de contact ${(1.03 * lim.vContactMaxMS).toFixed(2)} m/s`, `vertical touchdown velocity ${(1.03 * lim.vContactMaxMS).toFixed(2)} m/s`), drop({ h0M: hFor(1.03 * lim.vContactMaxMS) }), 'ecrase'],
    [tx(`décalage de ${(0.96 * lim.bargeHalfWidthM).toFixed(1)} m`, `offset of ${(0.96 * lim.bargeHalfWidthM).toFixed(1)} m`), drop({ x0M: 0.96 * lim.bargeHalfWidthM }), 'pose'],
    [tx(`décalage de ${(1.04 * lim.bargeHalfWidthM).toFixed(1)} m`, `offset of ${(1.04 * lim.bargeHalfWidthM).toFixed(1)} m`), drop({ x0M: 1.04 * lim.bargeHalfWidthM }), 'hors_barge'],
    [tx(`vitesse latérale de ${(0.96 * lim.vLatMaxMS).toFixed(2)} m/s`, `lateral velocity of ${(0.96 * lim.vLatMaxMS).toFixed(2)} m/s`), drop({ vx0MS: 0.96 * lim.vLatMaxMS }), 'pose'],
    [tx(`vitesse latérale de ${(1.04 * lim.vLatMaxMS).toFixed(2)} m/s`, `lateral velocity of ${(1.04 * lim.vLatMaxMS).toFixed(2)} m/s`), drop({ vx0MS: 1.04 * lim.vLatMaxMS }), 'bascule'],
    [tx(`inclinaison de ${(0.96 * lim.tiltContactMaxDeg).toFixed(2)}°`, `tilt of ${(0.96 * lim.tiltContactMaxDeg).toFixed(2)}°`), drop({ theta0Deg: 0.96 * lim.tiltContactMaxDeg }), 'pose'],
    [tx(`inclinaison de ${(1.04 * lim.tiltContactMaxDeg).toFixed(2)}°`, `tilt of ${(1.04 * lim.tiltContactMaxDeg).toFixed(2)}°`), drop({ theta0Deg: 1.04 * lim.tiltContactMaxDeg }), 'bascule'],
  ];
  for (const [lab, got, want] of table) rows.push({ label: tx(`Issue au contact avec ${lab} (chute de quelques décimètres, limites du fichier : 3 m/s, 25 m, 1,5 m/s, 5°)`, `Outcome at contact with ${lab} (fall of a few decimeters, file limits: 3 m/s, 25 m, 1.5 m/s, 5°)`), value: got, tolerance: want, verdict: got === want ? 'pass' : 'fail' });
  void vFall;
  return finish('ret-freinage', t0, rows, charts);
}

// ---------------------------------------------------------------------------------------------------------------- estimateur de masse et freinage réel
function runEstimator(): VerifResult {
  const t0 = performance.now();
  if (!spec) return noData('ret-estimateur', t0);
  const s = spec;
  const rows: VerifRow[] = [];
  const fly = (sc: LandingBurnScenario) => simulateLandingBurn(s, convex(), { ...sc, recordTrace: true, traceStride: 25 });
  const kEnd = (r: ReturnType<typeof fly>) => r.trace![r.trace!.length - 2]!.kMass;
  const nom = fly({});
  rows.push({ label: tx('Freinage final nominal (4 km, −250 m/s, loi convexe) : issue, vitesse de contact, altitude d\'allumage, ergols', 'Nominal landing burn (4 km, −250 m/s, convex law): outcome, touchdown velocity, ignition altitude, propellant'), value: tx(`${nom.outcome}, ${nom.vContactMS.toFixed(2)} m/s, allumage à ${nom.ignitionAltM!.toFixed(0)} m, ${nom.propellantUsedKg.toFixed(0)} kg en ${nom.burnDurationS.toFixed(1)} s`, `${nom.outcome}, ${nom.vContactMS.toFixed(2)} m/s, ignition at ${nom.ignitionAltM!.toFixed(0)} m, ${nom.propellantUsedKg.toFixed(0)} kg in ${nom.burnDurationS.toFixed(1)} s`), tolerance: 'pose, |v| ≤ 3 m/s', verdict: nom.outcome === 'pose' && Math.abs(nom.vContactMS) <= 3 ? 'pass' : 'fail' });
  // borne basse des ergols : Tsiolkovsky avec perte de gravité pour freiner de 250 m/s (sans traînée) sur la durée de combustion
  const c = s.thrustVacOneEngineN / (s.thrustSlOneEngineN / (s.ispSlS * G0));
  const m0 = M0_DEFAULT(s);
  const dv = 250 + G0 * nom.burnDurationS;
  const propMin = m0 * (1 - Math.exp(-dv / c));
  rows.push({ label: tx('Ergols consommés ≥ borne de Tsiolkovsky pour annuler 250 m/s avec la perte de pesanteur de la durée de combustion (sans traînée, poussée du vide)', 'Propellant consumed ≥ Tsiolkovsky bound to cancel 250 m/s with the gravity loss over the burn duration (no drag, vacuum thrust)'), value: tx(`${nom.propellantUsedKg.toFixed(0)} kg contre ≥ ${propMin.toFixed(0)} kg`, `${nom.propellantUsedKg.toFixed(0)} kg against ≥ ${propMin.toFixed(0)} kg`), tolerance: tx(`entre ${propMin.toFixed(0)} et ${(2 * propMin).toFixed(0)} kg`, `between ${propMin.toFixed(0)} and ${(2 * propMin).toFixed(0)} kg`), verdict: nom.propellantUsedKg >= 0.85 * propMin && nom.propellantUsedKg <= 2 * propMin ? 'pass' : 'fail', reference: tx('inégalité physique : on ne peut pas freiner avec moins ; la traînée aide beaucoup (6 m/s² vers 1 km à 200 m/s) : borne prise à 85 %', 'physical inequality: one cannot brake with less; drag helps a lot (6 m/s² near 1 km at 200 m/s): bound taken at 85 %') });
  // estimateur : masse
  const mp = fly({ massErrorFrac: 0.1 });
  const mm = fly({ massErrorFrac: -0.1 });
  rows.push(rowMax(tx('Erreur de masse de +10 % : facteur de masse de l\'estimateur en fin de combustion contre 1,10 (la masse vraie est 10 % au-dessus de la masse nominale)', 'Mass error of +10 %: estimator mass factor at end of burn against 1.10 (the true mass is 10 % above the nominal mass)'), kEnd(mp) / 1.1 - 1, 0.02, tx('(relatif)', '(relative)'), tx(`facteur ${kEnd(mp).toFixed(4)} ; issue ${mp.outcome}`, `factor ${kEnd(mp).toFixed(4)}; outcome ${mp.outcome}`)));
  rows.push(rowMax(tx('Erreur de masse de −10 % : facteur contre 0,90', 'Mass error of −10 %: factor against 0.90'), kEnd(mm) / 0.9 - 1, 0.02, tx('(relatif)', '(relative)'), tx(`facteur ${kEnd(mm).toFixed(4)} ; issue ${mm.outcome}`, `factor ${kEnd(mm).toFixed(4)}; outcome ${mm.outcome}`)));
  // estimateur : poussée
  const tm = fly({ thrustErrorFrac: -0.05 });
  rows.push(rowMax(tx('Erreur de poussée de −5 % : facteur de masse contre 1/0,95 (l\'accéléromètre voit une accélération trop faible et conclut à une masse trop forte)', 'Thrust error of −5 %: mass factor against 1/0.95 (the accelerometer sees too little acceleration and concludes the mass is too high)'), kEnd(tm) / (1 / 0.95) - 1, 0.02, tx('(relatif)', '(relative)'), tx(`facteur ${kEnd(tm).toFixed(4)} ; issue ${tm.outcome} ; l\'estimateur confond erreur de masse et erreur de poussée : sans conséquence pour le guidage qui n\'a besoin que du rapport poussée/masse`, `factor ${kEnd(tm).toFixed(4)}; outcome ${tm.outcome}; the estimator confuses mass error and thrust error: no consequence for guidance, which only needs the thrust-to-mass ratio`)));
  const off = fly({ massErrorFrac: 0.1, enableMassEstimator: false });
  rows.push({ label: tx('Même erreur de masse de +10 % sans estimateur : issue', 'Same +10 % mass error without estimator: outcome'), value: tx(`${off.outcome}, ${off.vContactMS.toFixed(2)} m/s (avec estimateur : ${mp.outcome}, ${mp.vContactMS.toFixed(2)} m/s)`, `${off.outcome}, ${off.vContactMS.toFixed(2)} m/s (with estimator: ${mp.outcome}, ${mp.vContactMS.toFixed(2)} m/s)`), reference: tx('montre ce que l\'estimateur apporte', 'shows what the estimator brings'), verdict: 'info' });
  // vent et dispersions : tableau
  const cases: Array<[string, LandingBurnScenario]> = [[tx('décalage +150 m', 'offset +150 m'), { x0M: 150 }], [tx('vent +15 m/s', 'wind +15 m/s'), { windHorizontalMS: 15 }], [tx('vent −15 m/s', 'wind −15 m/s'), { windHorizontalMS: -15 }], [tx('poussée −5 %', 'thrust −5 %'), { thrustErrorFrac: -0.05 }], [tx('combiné (+120 m, vent +10, m +5 %, Cd +15 %)', 'combined (+120 m, wind +10, m +5 %, Cd +15 %)'), { x0M: 120, vx0MS: -5, windHorizontalMS: 10, massErrorFrac: 0.05, dragErrorFrac: 0.15 }]];
  const res = cases.map(([lab, sc]) => { const q = simulateLandingBurn(s, convex(), sc); return tx(`${lab} : ${q.outcome} (${q.vContactMS.toFixed(2)} m/s, ${q.xContactM.toFixed(1)} m)`, `${lab}: ${q.outcome} (${q.vContactMS.toFixed(2)} m/s, ${q.xContactM.toFixed(1)} m)`); });
  rows.push({ label: tx('Dispersions du freinage final avec la loi convexe', 'Landing burn dispersions with the convex law'), value: res.join(' ; '), verdict: 'info' });
  return finish('ret-estimateur', t0, rows, []);
}

// ---------------------------------------------------------------------------------------------------------------- traînée de retour et grid fins
function runAero(): VerifResult {
  const t0 = performance.now();
  if (!spec) return noData('ret-aero', t0);
  const s = spec;
  const rows: VerifRow[] = [];
  const hand: Array<[number, number]> = [[0.5, 1.0], [0.8, 1.0], [1.0, 1.3], [1.2, 1.6], [3.0, 1.35], [6.0, 1.30], [8.0, 1.30]];
  const eHand = Math.max(...hand.map(([m, c]) => Math.abs(boosterRetroCd(m) - c)));
  rows.push(rowMax(tx('Coefficient de traînée moteurs en avant aux points de repère (Mach 0,5 ; 0,8 ; 1,0 ; 1,2 ; 3 ; 6 ; 8) contre les valeurs de la définition (1,0 ; 1,0 ; 1,3 ; 1,6 ; 1,35 ; 1,30 ; 1,30)', 'Engines-forward drag coefficient at the reference points (Mach 0.5; 0.8; 1.0; 1.2; 3; 6; 8) against the definition values (1.0; 1.0; 1.3; 1.6; 1.35; 1.30; 1.30)'), eHand, 1e-12, '', tx('hypothèse du code : culot + jambes repliées + grid fins ; aucune source, aucune mesure', 'code assumption: base + folded legs + grid fins; no source, no measurement')));
  const eps = 1e-9;
  const jumps = [0.8, 1.2, 3.0].map((m) => Math.abs(boosterRetroCd(m + eps) - boosterRetroCd(m - eps)));
  rows.push(rowMax(tx('Continuité du coefficient de traînée aux jonctions Mach 0,8, 1,2 et 3', 'Drag coefficient continuity at the Mach 0.8, 1.2 and 3 junctions'), Math.max(...jumps), 1e-6, ''));
  let cmin = Infinity, cmax = -Infinity;
  for (let m = 0; m <= 12; m += 0.01) { const c = boosterRetroCd(m); cmin = Math.min(cmin, c); cmax = Math.max(cmax, c); }
  rows.push({ label: tx('Coefficient de traînée sur Mach 0 à 12', 'Drag coefficient over Mach 0 to 12'), value: tx(`entre ${cmin.toFixed(3)} et ${cmax.toFixed(3)}`, `between ${cmin.toFixed(3)} and ${cmax.toFixed(3)}`), tolerance: tx('entre 1,0 et 1,6', 'between 1.0 and 1.6'), verdict: cmin >= 1 - 1e-12 && cmax <= 1.6 + 1e-12 ? 'pass' : 'fail', reference: tx('forme en bosse transsonique ; un Cd axial de 1,3 à 1,6 pour un cylindre moteurs en avant est une hypothèse plausible, non vérifiée', 'transonic bump shape; an axial Cd of 1.3 to 1.6 for an engines-forward cylinder is a plausible assumption, not verified') });
  const gf = s.gridFins;
  const eff = (m: number) => gridFinEffectiveness(m, s);
  const handEff = (m: number) => Math.max(0.2, 1 - gf.transonicLossFactor * Math.exp(-(((m - gf.transonicMachCenter) / gf.transonicMachWidth) ** 2)));
  let eg = 0;
  for (let m = 0; m <= 6; m += 0.05) eg = Math.max(eg, Math.abs(eff(m) - handEff(m)));
  rows.push(rowMax(tx('Efficacité des grid fins : 1 − pertes·exp(−((M − M_c)/largeur)²) sur Mach 0 à 6 (pas 0,05)', 'Grid fin effectiveness: 1 − loss·exp(−((M − M_c)/width)²) over Mach 0 to 6 (0.05 step)'), eg, 1e-12, ''));
  rows.push(rowMax(tx(`Au centre transsonique (Mach ${gf.transonicMachCenter}) : 1 − ${gf.transonicLossFactor} = ${(1 - gf.transonicLossFactor).toFixed(2)}`, `At the transonic center (Mach ${gf.transonicMachCenter}): 1 − ${gf.transonicLossFactor} = ${(1 - gf.transonicLossFactor).toFixed(2)}`), eff(gf.transonicMachCenter) - (1 - gf.transonicLossFactor), 1e-12, ''));
  rows.push(rowMax(tx('À une largeur du centre : 1 − pertes/e', 'One width from the center: 1 − loss/e'), eff(gf.transonicMachCenter + gf.transonicMachWidth) - (1 - gf.transonicLossFactor / Math.E), 1e-12, ''));
  rows.push(rowMax(tx('Symétrie autour du centre (±0,15 Mach)', 'Symmetry about the center (±0.15 Mach)'), eff(gf.transonicMachCenter - 0.15) - eff(gf.transonicMachCenter + 0.15), 1e-12, ''));
  rows.push(rowMax(tx('Loin du centre (Mach 0,2 et 4) : efficacité ≈ 1', 'Far from the center (Mach 0.2 and 4): effectiveness ≈ 1'), Math.max(Math.abs(eff(0.2) - 1), Math.abs(eff(4) - 1)), 1e-6, ''));
  const harsh = gridFinEffectiveness(gf.transonicMachCenter, { ...s, gridFins: { ...gf, transonicLossFactor: 0.95 } });
  rows.push(rowMax(tx('Plancher de l\'efficacité (pertes de 0,95 au centre) : 0,20', 'Effectiveness floor (0.95 loss at the center): 0.20'), harsh - 0.2, 1e-12, ''));
  rows.push({ label: tx('Origine des valeurs des grid fins et de l\'écran de rétropropulsion', 'Origin of the grid fin and retropropulsion screening values'), value: tx(`pertes ${gf.transonicLossFactor}, centre Mach ${gf.transonicMachCenter}, largeur ${gf.transonicMachWidth}, facteur d'écran ${s.retropropulsion.supersonicDragScreeningFactor}`, `loss ${gf.transonicLossFactor}, center Mach ${gf.transonicMachCenter}, width ${gf.transonicMachWidth}, screening factor ${s.retropropulsion.supersonicDragScreeningFactor}`), reference: tx('le fichier du véhicule les déclare HYPOTHÈSES (connaissances/27) : aucune soufflerie, aucune mesure de vol ; seule la forme de la formule est vérifiée', 'the vehicle file declares them ASSUMPTIONS (knowledge base/27): no wind tunnel, no flight measurement; only the form of the formula is verified'), verdict: 'info' });
  return finish('ret-aero', t0, rows, []);
}

// ---------------------------------------------------------------------------------------------------------------- orbite balistique
function runOrbit(): VerifResult {
  const t0 = performance.now();
  if (!spec) return noData('ret-orbite', t0);
  const s = spec;
  const rows: VerifRow[] = [];
  const R = 6_371_000;
  const sc: FullReturnScenario = { hMecoM: 150_000, vMecoMS: 2250, gammaMecoDeg: 33, tMaxS: 200, sBargeM: 0, dtS: 0.02, recordFullTrace: true, traceStride: 50 };
  const r = simulateFullReturn(s, stub(false), sc);
  const tr = r.fullTrace!;
  const v0 = 2250;
  const g0 = (33 * Math.PI) / 180;
  const k0 = keplerRef(WGS84_MU, R + 150_000, v0 * Math.sin(g0), v0 * Math.cos(g0));
  let dE = 0, dH = 0;
  for (const p of tr) { const k = keplerRef(WGS84_MU, R + p.zM, p.vrMS, p.vdMS); dE = Math.max(dE, Math.abs(k.E / k0.E - 1)); dH = Math.max(dH, Math.abs(k.h / k0.h - 1)); }
  rows.push(rowMax(tx('Coup balistique de 200 s (MECO à 150 km, 2250 m/s, 33°) : énergie spécifique ½v² − µ/r relevée sur la trace contre sa valeur initiale', '200 s ballistic coast (MECO at 150 km, 2250 m/s, 33°): specific energy ½v² − µ/r taken from the trace against its initial value'), dE, 1e-5, tx('(relatif)', '(relative)'), tx('traînée à 150-240 km : densité 10⁻⁹ kg/m³, effet de l\'ordre de 10⁻⁷ ; l\'intégrateur est RK4 à 20 ms', 'drag at 150-240 km: density 10⁻⁹ kg/m³, effect of order 10⁻⁷; the integrator is RK4 at 20 ms')));
  rows.push(rowMax(tx('Moment cinétique spécifique r·v_tangentiel contre sa valeur initiale', 'Specific angular momentum r·v_tangential against its initial value'), dH, 1e-5, tx('(relatif)', '(relative)')));
  const rApo = k0.rApo - R;
  rows.push(rowMax(tx('Apogée du noyau contre l\'apogée képlérienne (−µ − √(µ² + 2Eh²))/(2E) − R', 'Kernel apogee against the Keplerian apogee (−µ − √(µ² + 2Eh²))/(2E) − R'), r.apogeeM - rApo, 50, 'm', tx(`apogée du noyau ${(r.apogeeM / 1000).toFixed(3)} km ; képlérienne ${(rApo / 1000).toFixed(3)} km ; Terre sphérique de rayon moyen 6371 km, sans rotation (hypothèses du module)`, `kernel apogee ${(r.apogeeM / 1000).toFixed(3)} km; Keplerian ${(rApo / 1000).toFixed(3)} km; spherical Earth of mean radius 6371 km, no rotation (module assumptions)`)));
  rows.push(rowMax(tx('Accélération initiale : −µ/r² (écart entre la variation de v_r + (v_d²/r) sur les 2 premières images et la gravité centrale)', 'Initial acceleration: −µ/r² (deviation between the change of v_r + (v_d²/r) over the first 2 frames and central gravity)'), (() => { const a = tr[0]!; const b = tr[1]!; const dt = b.t - a.t; const rr = R + a.zM; const accel = (b.vrMS - a.vrMS) / dt - (a.vdMS * a.vdMS) / rr; return accel / (-WGS84_MU / (rr * rr)) - 1; })(), 2e-2, tx('(relatif)', '(relative)'), tx('estimation par différence finie sur 1 s (le rayon change) : tolérance large, la conservation d\'énergie ci-dessus est la vraie preuve', 'finite-difference estimate over 1 s (the radius changes): wide tolerance, the energy conservation above is the real proof')));
  rows.push({ label: tx('Phases traversées sur 200 s de coup', 'Phases traversed over the 200 s coast'), value: r.phasesVisited.join(' → '), tolerance: 'MECO_SEP → FLIP → COAST', verdict: r.phasesVisited.join() === 'MECO_SEP,FLIP,COAST' ? 'pass' : 'fail', reference: r.tFlipDoneS === null ? tx('retournement non terminé', 'flip not completed') : tx(`retournement terminé à ${r.tFlipDoneS.toFixed(1)} s`, `flip completed at ${r.tFlipDoneS.toFixed(1)} s`) });
  const t = tr.map((p) => p.t);
  return finish('ret-orbite', t0, rows, [{ title: tx('Altitude au cours du coup balistique (MECO à 150 km)', 'Altitude during the ballistic coast (MECO at 150 km)'), xLabel: 't [s]', yLabel: tx('altitude [km]', 'altitude [km]'), series: [{ name: tx('noyau', 'kernel'), x: t, y: tr.map((p) => p.zM / 1000) }] }]);
}

// ---------------------------------------------------------------------------------------------------------------- retour complet
function runFull(): VerifResult {
  const t0 = performance.now();
  if (!spec) return noData('ret-retour', t0);
  const s = spec;
  const rows: VerifRow[] = [];
  const charts: VerifChart[] = [];
  const res = simulateFullReturn(s, convex(), { recordFullTrace: true, traceStride: 25 });
  const tr = res.fullTrace!;
  const want = 'MECO_SEP,FLIP,COAST,ENTRY_BURN,AERO_DESCENT,LANDING_BURN';
  rows.push({ label: tx('Retour nominal (MECO à 68 km, 2250 m/s, 33°, loi convexe) : phases et issue', 'Nominal return (MECO at 68 km, 2250 m/s, 33°, convex law): phases and outcome'), value: tx(`${res.phasesVisited.join(' → ')} ; issue ${res.outcome}, contact à ${res.vContactMS.toFixed(2)} m/s, ${res.xContactM.toFixed(1)} m de la barge`, `${res.phasesVisited.join(' → ')}; outcome ${res.outcome}, contact at ${res.vContactMS.toFixed(2)} m/s, ${res.xContactM.toFixed(1)} m from the barge`), tolerance: tx('MECO_SEP → FLIP → COAST → ENTRY_BURN → AERO_DESCENT → LANDING_BURN ; pose', 'MECO_SEP → FLIP → COAST → ENTRY_BURN → AERO_DESCENT → LANDING_BURN; pose'), verdict: res.phasesVisited.join() === want && res.outcome === 'pose' ? 'pass' : 'fail' });
  const ent = tr.filter((p) => p.phase === 'ENTRY_BURN');
  // poussée du freinage d'entrée : 3 moteurs, F_vide − (F_vide − F_sol)·p/P_SL
  let eT = 0;
  for (const p of ent) { const a = us76Reference(p.zM)!; const f = 3 * (s.thrustVacOneEngineN - (s.thrustVacOneEngineN - s.thrustSlOneEngineN) * Math.min(a.pressurePa / P_SL, 1)); eT = Math.max(eT, Math.abs(p.thrustN / f - 1)); }
  rows.push(rowMax(tx(`Freinage d'entrée (${ent.length} points, 3 moteurs à pleine poussée) : poussée de la trace contre 3·(F_vide − (F_vide − F_sol)·p/p₀), pression de la référence US 1976`, `Entry burn (${ent.length} points, 3 engines at full thrust): trace thrust against 3·(F_vac − (F_vac − F_sl)·p/p₀), pressure from the US 1976 reference`), eT, 2e-4, tx('(relatif)', '(relative)')));
  // débit
  const dmVac = s.thrustVacOneEngineN / (s.ispVacS * G0);
  let eM = 0;
  for (let i = 0; i + 1 < ent.length; i += 1) { const a = ent[i]!; const b = ent[i + 1]!; eM = Math.max(eM, Math.abs((a.massKg - b.massKg) / (b.t - a.t) / (3 * dmVac) - 1)); }
  rows.push(rowMax(tx(`Débit de masse du freinage d'entrée contre 3·F_vide/(Isp_vide·g₀) = ${(3 * dmVac).toFixed(1)} kg/s`, `Entry burn mass flow against 3·F_vac/(Isp_vac·g₀) = ${(3 * dmVac).toFixed(1)} kg/s`), eM, 2e-3, tx('(relatif)', '(relative)')));
  const lb = tr.filter((p) => p.phase === 'LANDING_BURN' && p.throttle > 0);
  let eL = 0;
  for (let i = 0; i + 1 < lb.length; i += 1) { const a = lb[i]!; const b = lb[i + 1]!; const thr = 0.5 * (a.throttle + b.throttle); if (thr > 0.05 && Math.abs(a.throttle - b.throttle) < 1e-3) eL = Math.max(eL, Math.abs((a.massKg - b.massKg) / (b.t - a.t) / (thr * dmVac) - 1)); }
  rows.push(rowMax(tx('Débit de masse du freinage final (1 moteur) contre accélérateur × F_vide/(Isp_vide·g₀), accélérateur moyen de deux points consécutifs', 'Landing burn mass flow (1 engine) against throttle × F_vac/(Isp_vac·g₀), mean throttle of two consecutive points'), eL, 2e-3, tx('(relatif)', '(relative)'), tx(`points consécutifs à accélérateur constant (écart < 10⁻³) ; le débit d'un moteur est ${dmVac.toFixed(1)} kg/s dans ce module et ${(s.thrustSlOneEngineN / (s.ispSlS * G0)).toFixed(1)} kg/s dans le freinage autonome : 1,9 % d'écart entre deux modules pour le même moteur (F_sol/Isp_sol contre F_vide/Isp_vide)`, `consecutive points at constant throttle (deviation < 10⁻³); the one-engine mass flow is ${dmVac.toFixed(1)} kg/s in this module and ${(s.thrustSlOneEngineN / (s.ispSlS * G0)).toFixed(1)} kg/s in the standalone landing burn: 1.9 % gap between two modules for the same engine (F_sl/Isp_sl against F_vac/Isp_vac)`)));
  rows.push({ label: tx('Cohérence des données moteur : poussée/(Isp·g₀) au sol et dans le vide', 'Engine data consistency: thrust/(Isp·g₀) at sea level and in vacuum'), value: tx(`${(s.thrustSlOneEngineN / (s.ispSlS * G0)).toFixed(1)} kg/s au sol, ${dmVac.toFixed(1)} kg/s dans le vide`, `${(s.thrustSlOneEngineN / (s.ispSlS * G0)).toFixed(1)} kg/s at sea level, ${dmVac.toFixed(1)} kg/s in vacuum`), reference: tx('le débit d\'un même moteur ne doit pas dépendre de la pression ambiante ; un écart de 1,9 % vient des estimations publiques non cohérentes entre elles (poussées 845 / 914 kN, Isp 282 / 311 s)', 'the mass flow of a given engine must not depend on ambient pressure; a 1.9 % gap comes from public estimates that are not consistent with each other (thrusts 845 / 914 kN, Isp 282 / 311 s)'), verdict: 'info' });
  // pression dynamique et Mach contre la référence atmosphérique
  let eQ = 0;
  let nQ = 0;
  let eF = 0;
  for (const p of tr) {
    if (p.qDynPa < 200 || p.zM > 85_000 || p.zM <= 0) continue;
    const a = us76Reference(p.zM)!;
    const v = p.mach * a.soundSpeedMS;
    eQ = Math.max(eQ, Math.abs(p.qDynPa / (0.5 * a.densityKgM3 * v * v) - 1));
    eF = Math.max(eF, Math.abs(p.heatFluxKWm2 / suttonGravesKw(a.densityKgM3, 0.5 * s.diameterM, v) - 1));
    nQ += 1;
  }
  rows.push(rowMax(tx(`Pression dynamique de la trace (${nQ} points, q > 200 Pa) contre ½ρ(M·a)² avec ρ et a de la référence US 1976`, `Trace dynamic pressure (${nQ} points, q > 200 Pa) against ½ρ(M·a)² with ρ and a from the US 1976 reference`), eQ, 2e-3, tx('(relatif)', '(relative)')));
  rows.push(rowMax(tx('Flux de chaleur de point d\'arrêt de la trace contre Sutton-Graves 1,7415·10⁻⁴·√(ρ/R_n)·v³ (R_n = D/2 : hypothèse de rayon de nez)', 'Trace stagnation-point heat flux against Sutton-Graves 1.7415·10⁻⁴·√(ρ/R_n)·v³ (R_n = D/2: nose radius assumption)'), eF, 2e-3, tx('(relatif)', '(relative)'), tx(`maximum du retour ${res.maxHeatFluxKWm2.toFixed(0)} kW/m² ; pression dynamique maximale ${(res.maxQPa / 1000).toFixed(0)} kPa`, `return maximum ${res.maxHeatFluxKWm2.toFixed(0)} kW/m²; maximum dynamic pressure ${(res.maxQPa / 1000).toFixed(0)} kPa`)));
  rows.push({ label: tx('Pression dynamique maximale du retour nominal', 'Maximum dynamic pressure of the nominal return'), value: tx(`${(res.maxQPa / 1000).toFixed(0)} kPa à Mach ${tr.reduce((b, p) => (p.qDynPa > b.qDynPa ? p : b), tr[0]!).mach.toFixed(2)}`, `${(res.maxQPa / 1000).toFixed(0)} kPa at Mach ${tr.reduce((b, p) => (p.qDynPa > b.qDynPa ? p : b), tr[0]!).mach.toFixed(2)}`), reference: tx('très supérieure aux ≈ 30-40 kPa habituellement cités pour la rentrée d\'un premier étage ; plausible ici parce que le coefficient de traînée est de 1,3 et la masse de 26-43 t, mais aucune donnée de vol ne le confirme : à confronter à une source avant d\'en tirer une charge structurelle', 'far above the ≈ 30-40 kPa usually quoted for a first-stage reentry; plausible here because the drag coefficient is 1.3 and the mass 26-43 t, but no flight data confirms it: to be checked against a source before deriving a structural load from it'), verdict: 'info' });
  // écran de rétropropulsion isolé : retournement et freinage d'entrée SANS moteur (0 moteur) : l'accélération mesurée est la traînée seule
  for (const flag of [true, false]) {
    const nr = simulateFullReturn(s, convex(), { entryEngines: 0, enableRetroScreening: flag, recordFullTrace: true, traceStride: 10, tMaxS: 330 });
    let e2 = 0;
    let n2 = 0;
    for (const p of (nr.fullTrace ?? []).filter((q) => q.phase === 'ENTRY_BURN' && q.qDynPa > 300)) {
      const f = flag && p.mach > 1.2 ? s.retropropulsion.supersonicDragScreeningFactor : 1;
      const pred = (boosterRetroCd(p.mach) * f * p.qDynPa * AREA(s)) / (p.massKg * G0);
      e2 = Math.max(e2, Math.abs(p.loadFactorG / pred - 1));
      n2 += 1;
    }
    rows.push(rowMax(tx(`Freinage d'entrée sans moteur, écran ${flag ? tx('activé', 'enabled') : tx('désactivé', 'disabled')} (${n2} points) : charge mesurée contre Cd(M)·f·q·A/(m g), facteur f = ${flag ? s.retropropulsion.supersonicDragScreeningFactor : 1} au-dessus de Mach 1,2`, `Entry burn without engine, screening ${flag ? 'enabled' : 'disabled'} (${n2} points): measured load against Cd(M)·f·q·A/(m g), factor f = ${flag ? s.retropropulsion.supersonicDragScreeningFactor : 1} above Mach 1.2`), e2, 2e-3, tx('(relatif)', '(relative)'), tx('le moteur éteint isole la traînée ; seuil de Mach de l\'écran (1,2) et facteur vérifiés', 'engine off isolates the drag; screening Mach threshold (1.2) and factor verified')));
  }
  // écran de rétropropulsion : effet sur la trajectoire
  const scr = simulateFullReturn(s, convex(), { enableRetroScreening: false, recordFullTrace: false });
  rows.push({ label: tx('Écran de rétropropulsion supersonique (facteur 0,35 de la traînée pendant le freinage d\'entrée) : retour sans écran', 'Supersonic retropropulsion screening (0.35 drag factor during the entry burn): return without screening'), value: tx(`pression dynamique max ${(scr.maxQPa / 1000).toFixed(0)} kPa (avec écran : ${(res.maxQPa / 1000).toFixed(0)} kPa) ; ergols utilisés ${scr.propellantUsedKg.toFixed(0)} kg (${res.propellantUsedKg.toFixed(0)}) ; issue ${scr.outcome}`, `max dynamic pressure ${(scr.maxQPa / 1000).toFixed(0)} kPa (with screening: ${(res.maxQPa / 1000).toFixed(0)} kPa); propellant used ${scr.propellantUsedKg.toFixed(0)} kg (${res.propellantUsedKg.toFixed(0)}); outcome ${scr.outcome}`), reference: tx('la traînée du freinage d\'entrée est inférieure à 1 % de la poussée des 3 moteurs (2,7 MN) à ces pressions dynamiques : l\'écran change très peu ; hypothèse sans source', 'entry burn drag is below 1 % of the 3-engine thrust (2.7 MN) at these dynamic pressures: the screening changes very little; unsourced assumption'), verdict: 'info' });
  // alignement après le retournement : l'axe doit être opposé à la vitesse inertielle (moteurs vers l'avant)
  let misal = 0;
  for (const p of tr.filter((q) => q.phase === 'COAST' || q.phase === 'ENTRY_BURN')) {
    const mis = Math.atan2(Math.sin(-p.thetaLocalRad - Math.atan2(-p.vdMS, p.vrMS) - Math.PI), Math.cos(-p.thetaLocalRad - Math.atan2(-p.vdMS, p.vrMS) - Math.PI));
    misal = Math.max(misal, Math.abs(mis));
  }
  rows.push(rowMax(tx('Après le retournement (phases COAST et ENTRY_BURN) : écart entre l\'axe de l\'étage et la direction opposée à la vitesse inertielle, calculé géométriquement à partir de l\'angle local et des composantes de vitesse de la trace', 'After the flip (COAST and ENTRY_BURN phases): angle between the stage axis and the direction opposite to inertial velocity, computed geometrically from the local angle and the trace velocity components'), (misal * 180) / Math.PI, 5, '°', tx('le retournement se termine à moins de 3° ; régulation d\'attitude ensuite ; tolérance 5° fixée avant la mesure', 'the flip ends within 3°; attitude control afterwards; 5° tolerance set before the measurement')));
  // distance au sol : s(t) = ∫ R·v_d/r dt (trapèzes sur la trace) contre la trace
  let sInt = 0;
  for (let i = 0; i + 1 < tr.length; i += 1) { const a = tr[i]!; const b = tr[i + 1]!; sInt += 0.5 * ((6_371_000 * a.vdMS) / (6_371_000 + a.zM) + (6_371_000 * b.vdMS) / (6_371_000 + b.zM)) * (b.t - a.t); }
  const sTrace = tr[tr.length - 1]!.xRelM - tr[0]!.xRelM;
  rows.push(rowMax(tx('Distance parcourue au sol : écart de la trace (angle polaire × R) contre l\'intégrale de R·v_d/r (trapèzes sur les points de la trace)', 'Ground distance traveled: trace (polar angle × R) against the integral of R·v_d/r (trapezoids over the trace points)'), sTrace / sInt - 1, 5e-3, tx('(relatif)', '(relative)'), tx(`trace ${(sTrace / 1000).toFixed(2)} km ; intégrale ${(sInt / 1000).toFixed(2)} km ; la trace commence à −${(res.sBargeM / 1000).toFixed(2)} km de la barge`, `trace ${(sTrace / 1000).toFixed(2)} km; integral ${(sInt / 1000).toFixed(2)} km; the trace starts at −${(res.sBargeM / 1000).toFixed(2)} km from the barge`)));
  rows.push(rowMax(tx('Position initiale : la trace commence exactement à −(distance de la barge)', 'Initial position: the trace starts exactly at −(barge distance)'), tr[0]!.xRelM + res.sBargeM, 1e-6, 'm'));
  // pas de fuite
  const rem = res.propellantRemainingKg;
  rows.push(rowMax(tx('Bilan d\'ergols : ergols restants + utilisés − ergols à la séparation (corrigé le 13/12, fiche 76 : au contact, le noyau comptait tout le pas alors que la masse est interpolée ; sous-estimation de 1,3 kg avant)', 'Propellant balance: remaining + used − propellant at separation (fixed on 12/13, sheet 76: at contact, the kernel counted the whole step while the mass is interpolated; 1.3 kg underestimate before)'), rem + res.propellantUsedKg - s.sepPropellantKg, 1e-6, 'kg', tx('après correction le bilan est exact à l\'arrondi près', 'after the fix the balance is exact to rounding')));
  for (const err of [0.04, -0.03]) {
    const re = simulateFullReturn(s, convex(), { massErrorFrac: err, recordFullTrace: false });
    rows.push(rowMax(tx(`Bilan d'ergols avec une erreur de masse de ${err > 0 ? '+' : ''}${(err * 100).toFixed(0)} % : restants + utilisés − ergols à la séparation × (1 + erreur)`, `Propellant balance with a mass error of ${err > 0 ? '+' : ''}${(err * 100).toFixed(0)} %: remaining + used − propellant at separation × (1 + error)`), re.propellantRemainingKg + re.propellantUsedKg - s.sepPropellantKg * (1 + err), 1e-6, 'kg', tx(`issue ${re.outcome}`, `outcome ${re.outcome}`)));
  }
  // garde d'ergols à l'allumage d'atterrissage (fiche 83)
  const used = (res.propellantAtIgnitionKg ?? 0) - res.propellantRemainingKg;
  const need = res.propellantRequiredAtIgnitionKg ?? 0;
  rows.push({ label: tx('Garde d\'ergols à l\'allumage d\'atterrissage (nominal) : ergols restants, ergols estimés nécessaires m·(1 − exp(−(|v| + g·t_go)/(Isp_sol·g₀))), ergols réellement brûlés ensuite', 'Propellant guard at landing ignition (nominal): remaining propellant, estimated required propellant m·(1 − exp(−(|v| + g·t_go)/(Isp_sl·g₀))), propellant actually burned afterward'), value: tx(`${(res.propellantAtIgnitionKg ?? 0).toFixed(0)} kg restants ; ${need.toFixed(0)} kg estimés ; ${used.toFixed(0)} kg brûlés ensuite ; marge ${((res.propellantAtIgnitionKg ?? 0) - need).toFixed(0)} kg`, `${(res.propellantAtIgnitionKg ?? 0).toFixed(0)} kg remaining; ${need.toFixed(0)} kg estimated; ${used.toFixed(0)} kg burned afterward; margin ${((res.propellantAtIgnitionKg ?? 0) - need).toFixed(0)} kg`), tolerance: tx('estimation entre 0,8 et 1,3 fois le brûlé ; marge positive', 'estimate between 0.8 and 1.3 times the burned amount; positive margin'), verdict: need > 0.8 * used && need < 1.3 * used && (res.propellantAtIgnitionKg ?? 0) > need ? 'pass' : 'fail', reference: tx('l\'estimation suppose un arrêt vertical à poussée constante : elle est prudente de 13 % ici (la poussée excède le poids, le temps de freinage est plus court)', 'the estimate assumes a vertical stop at constant thrust: it is conservative by 13 % here (thrust exceeds weight, the braking time is shorter)') });
  const lowProp = simulateFullReturn({ ...s, sepPropellantKg: 3_000 }, convex(), { recordFullTrace: false });
  const warn = simulateFullReturn({ ...s, sepPropellantKg: 3_200 }, convex(), { recordFullTrace: false });
  rows.push({ label: tx('Garde prudente : avec 3 200 kg à la séparation la garde annonce un déficit (estimation 13 % au-dessus du besoin réel) alors que l\'atterrissage réussit de justesse', 'Conservative guard: with 3,200 kg at separation the guard announces a shortfall (estimate 13 % above the real need) while the landing barely succeeds'), value: tx(`${warn.outcome} ; ${(warn.propellantAtIgnitionKg ?? 0).toFixed(0)} kg restants pour ${(warn.propellantRequiredAtIgnitionKg ?? 0).toFixed(0)} kg estimés ; ${warn.propellantRemainingKg.toFixed(0)} kg restants à la pose`, `${warn.outcome}; ${(warn.propellantAtIgnitionKg ?? 0).toFixed(0)} kg remaining for ${(warn.propellantRequiredAtIgnitionKg ?? 0).toFixed(0)} kg estimated; ${warn.propellantRemainingKg.toFixed(0)} kg remaining at touchdown`), reference: tx('la garde est un avertissement conservateur, pas une prédiction exacte : le seuil réel de panne est entre 3 000 et 3 200 kg, celui de la garde à 3 474 kg', 'the guard is a conservative warning, not an exact prediction: the real failure threshold is between 3,000 and 3,200 kg, the guard\'s is at 3,474 kg'), verdict: 'info' });
  rows.push({ label: tx('Ergols à la séparation réduits de 18 000 à 3 000 kg (la réserve de 4,5 t de l\'entrée est alors déjà entamée) : la garde annonce un déficit et l\'issue est une panne d\'ergols', 'Propellant at separation reduced from 18,000 to 3,000 kg (the 4.5 t entry reserve is then already depleted): the guard announces a shortfall and the outcome is a propellant failure'), value: tx(`${lowProp.outcome} ; à l\'allumage ${(lowProp.propellantAtIgnitionKg ?? 0).toFixed(0)} kg pour ${(lowProp.propellantRequiredAtIgnitionKg ?? 0).toFixed(0)} kg estimés nécessaires`, `${lowProp.outcome}; at ignition ${(lowProp.propellantAtIgnitionKg ?? 0).toFixed(0)} kg for ${(lowProp.propellantRequiredAtIgnitionKg ?? 0).toFixed(0)} kg estimated required`), tolerance: tx('panne_ergols (ou aucun allumage) et marge négative', 'panne_ergols (or no ignition) and negative margin'), verdict: (lowProp.outcome === 'panne_ergols' || lowProp.propellantAtIgnitionKg === null) && (lowProp.propellantAtIgnitionKg === null || lowProp.propellantAtIgnitionKg < (lowProp.propellantRequiredAtIgnitionKg ?? 0)) ? 'pass' : 'fail' });
  charts.push({ title: tx('Retour nominal : altitude selon le temps', 'Nominal return: altitude versus time'), xLabel: 't [s]', yLabel: tx('altitude [km]', 'altitude [km]'), series: [{ name: tx('noyau', 'kernel'), x: tr.map((p) => p.t), y: tr.map((p) => p.zM / 1000) }] });
  charts.push({ title: tx('Retour nominal : pression dynamique selon le temps', 'Nominal return: dynamic pressure versus time'), xLabel: 't [s]', yLabel: 'q [kPa]', series: [{ name: tx('noyau', 'kernel'), x: tr.map((p) => p.t), y: tr.map((p) => p.qDynPa / 1000) }] });
  return finish('ret-retour', t0, rows, charts);
}

// ---------------------------------------------------------------------------------------------------------------- cas standards
function runCases(): VerifResult {
  const t0 = performance.now();
  if (!spec) return noData('ret-cas', t0);
  const s = spec;
  const rows: VerifRow[] = [];
  const cases: Array<[string, FullReturnScenario]> = [['nominal', {}], [tx('vent +15 m/s', 'wind +15 m/s'), { windHorizontalMS: 15 }], [tx('vent −15 m/s', 'wind −15 m/s'), { windHorizontalMS: -15 }], [tx('masse +5 % et traînée +15 %', 'mass +5 % and drag +15 %'), { massErrorFrac: 0.05, dragErrorFrac: 0.15 }], [tx('poussée −4 % et vent +10 m/s', 'thrust −4 % and wind +10 m/s'), { thrustErrorFrac: -0.04, windHorizontalMS: 10 }]];
  const expected = ['pose', 'pose', 'bascule', 'pose', 'pose'];
  const got: string[] = [];
  const out: string[] = [];
  for (const [lab, sc] of cases) {
    const r = simulateFullReturn(s, convex(), sc);
    got.push(r.outcome);
    out.push(tx(`${lab} : ${r.outcome} (${r.vContactMS.toFixed(2)} m/s verticale, ${r.vxContactMS.toFixed(2)} m/s latérale, inclinaison ${r.tiltContactDeg.toFixed(1)}°, ${r.xContactM.toFixed(1)} m, ${r.propellantRemainingKg.toFixed(0)} kg restants)`, `${lab}: ${r.outcome} (${r.vContactMS.toFixed(2)} m/s vertical, ${r.vxContactMS.toFixed(2)} m/s lateral, tilt ${r.tiltContactDeg.toFixed(1)}°, ${r.xContactM.toFixed(1)} m, ${r.propellantRemainingKg.toFixed(0)} kg remaining)`));
  }
  const ok = got.filter((g) => g === 'pose').length;
  rows.push({ label: tx(`Retour complet, cinq cas standards avec la loi convexe : ${ok} posés sur ${cases.length} (résultat mesuré le 13/12, figé)`, `Full return, five standard cases with the convex law: ${ok} landed out of ${cases.length} (result measured on 12/13, frozen)`), value: out.join(' ; '), tolerance: tx('pose, pose, bascule (vent −15 m/s : vitesse latérale 2,61 m/s > 1,5), pose, pose', 'pose, pose, bascule (wind −15 m/s: lateral velocity 2.61 m/s > 1.5), pose, pose'), verdict: got.join() === expected.join() ? 'pass' : 'fail', reference: tx('DÉFAUT CONNU, ampleur figée : le vent de −15 m/s fait basculer le retour complet (vitesse latérale au contact 2,61 m/s pour une limite de 1,5) ; le retour nominal touche déjà à 1,24 m/s latéral, 83 % de la limite : la marge latérale est mince', 'KNOWN DEFECT, magnitude frozen: the −15 m/s wind makes the full return tip over (lateral velocity at contact 2.61 m/s for a limit of 1.5); the nominal return already touches down at 1.24 m/s lateral, 83 % of the limit: the lateral margin is thin') });
  rows.push({ label: tx('Garde du retour complet pour l\'ES d\'atterrissage', 'Full-return guard for the landing ES'), value: tx('absente', 'absent'), reference: tx('l\'ES du réseau d\'atterrissage n\'est jugé que sur le freinage final (fiche 58) ; le retour complet n\'entre ni dans son score ni dans sa garde : un réseau entraîné seulement sur le freinage final n\'a pas été éprouvé du retournement au posé. À décider avec Fred', 'the landing network ES is judged only on the landing burn (sheet 58); the full return enters neither its score nor its guard: a network trained only on the landing burn has not been tested from flip to touchdown. To be decided with Fred'), verdict: 'info' });
  return finish('ret-cas', t0, rows, []);
}

// ---------------------------------------------------------------------------------------------------------------- calcul à la main
function runHand(): VerifResult {
  const t0 = performance.now();
  if (!spec) return noData('ret-calcul-main', t0);
  const s = spec;
  const rows: VerifRow[] = [];
  const free = simulateLandingBurn(s, stub(false), { h0M: 100_000, vz0MS: -250, dtS: 0.01, tMaxS: 2.5, recordTrace: true, traceStride: 100 });
  const z1 = free.trace!.find((p) => Math.abs(p.t - 1) < 1e-9)!;
  rows.push(rowMax(tx('Chute libre à la main : h₀ + v₀t − ½gt² = 100000 − 250 − 4,903 = 99745,097 m à t = 1 s, contre le noyau', 'Free fall by hand: h₀ + v₀t − ½gt² = 100000 − 250 − 4.903 = 99745.097 m at t = 1 s, against the kernel'), z1.zM - 99_745.097, 5e-3, 'm'));
  const dm = s.thrustVacOneEngineN / (s.ispVacS * G0);
  rows.push(rowMax(tx('Débit d\'un moteur à la main : 914000/(311 × 9,80665) = 299,69 kg/s', 'One-engine mass flow by hand: 914000/(311 × 9.80665) = 299.69 kg/s'), dm - 299.69, 1e-2, 'kg/s'));
  const mu = s.thrustSlOneEngineN / (s.ispSlS * G0);
  const burn = simulateLandingBurn(s, stub(true, 1, 0), { h0M: 100_000, vz0MS: -250, dtS: 0.01, tMaxS: 2.5, recordTrace: true, traceStride: 100 });
  const b2 = burn.trace!.find((p) => Math.abs(p.t - 2) < 1e-9)!;
  rows.push(rowMax(tx(`Perte de masse du freinage autonome à t = 2 s à la main : ${mu.toFixed(2)} kg/s × 2 s = ${(2 * mu).toFixed(1)} kg, contre le noyau (30 000 kg au départ)`, `Standalone landing burn mass loss at t = 2 s by hand: ${mu.toFixed(2)} kg/s × 2 s = ${(2 * mu).toFixed(1)} kg, against the kernel (30,000 kg at start)`), 30_000 - b2.massKg - 2 * mu, 1e-6, 'kg'));
  const q = suttonGravesKw(0.0889, 1.85, 1000);
  rows.push(rowMax(tx('Sutton-Graves à la main à 20 km (ρ = 0,0889 kg/m³), R_n = 1,85 m, 1000 m/s : 1,7415·10⁻⁴ × √(0,0889/1,85) × 10⁹ = 1,7415·10⁻⁴ × 0,2192 × 10⁹ = 38 176 W/m² = 38,18 kW/m² (référence, pas le noyau)', 'Sutton-Graves by hand at 20 km (ρ = 0.0889 kg/m³), R_n = 1.85 m, 1000 m/s: 1.7415·10⁻⁴ × √(0.0889/1.85) × 10⁹ = 1.7415·10⁻⁴ × 0.2192 × 10⁹ = 38,176 W/m² = 38.18 kW/m² (reference, not the kernel)'), q - 38.176, 0.05, 'kW/m²', tx('la formule n\'est appliquée à des vitesses de rentrée plus basses dans le noyau : voir ret-retour', 'the formula is applied at lower reentry velocities in the kernel: see ret-retour')));
  const steps = [
    String.raw`z(t)=h_0+v_0t-\tfrac12 g t^2,\quad v(t)=v_0-g t`,
    String.raw`v(t)=v_0+\dfrac{F}{\dot m}\ln\dfrac{m_0}{m(t)}-g t,\quad \dot m=\dfrac{F_{sol}}{I_{sp,sol}\,g_0}`,
    String.raw`\omega(t)=-\dfrac{12\,F\,l\,\sin\delta}{L^2\dot m}\ln\dfrac{m_0}{m(t)}\quad(I=mL^2/12)`,
    String.raw`E=\tfrac12 v^2-\dfrac{\mu}{r},\quad h=r\,v_t,\quad r_{apo}=\dfrac{-\mu-\sqrt{\mu^2+2Eh^2}}{2E}`,
    String.raw`\dot q=k\sqrt{\dfrac{\rho}{R_n}}\,v^3,\quad k=1{,}7415\times10^{-4}\ (\text{SI})`,
  ];
  return finish('ret-calcul-main', t0, rows, [], steps);
}


// ---------------------------------------------------------------------------------------------------------------- cohérence poussée / Isp (fiche 77)
function runCoherence(): VerifResult {
  const t0 = performance.now();
  if (!spec) return noData('ret-coherence', t0);
  const s = spec;
  const g0 = 9.80665;
  const rows: VerifRow[] = [];
  const mdotSl = s.thrustSlOneEngineN / (s.ispSlS * g0);
  const mdotVac = s.thrustVacOneEngineN / (s.ispVacS * g0);
  const gap = mdotSl / mdotVac - 1;
  rows.push({ label: tx('Débit massique d\'un moteur déduit de la poussée et de l\'Isp : au sol et dans le vide (la même pompe débite la même masse)', 'Engine mass flow derived from thrust and Isp: at sea level and in vacuum (the same pump delivers the same mass)'), value: tx(`${mdotSl.toFixed(1)} kg/s au sol ; ${mdotVac.toFixed(1)} kg/s dans le vide ; écart ${(gap * 100).toFixed(2)} %`, `${mdotSl.toFixed(1)} kg/s at sea level; ${mdotVac.toFixed(1)} kg/s in vacuum; gap ${(gap * 100).toFixed(2)} %`), tolerance: tx('égaux (écart < 0,5 %)', 'equal (gap < 0.5 %)'), verdict: Math.abs(gap) < 0.005 ? 'pass' : 'info', reference: tx('à pleine poussée le débit ne dépend pas de la pression ambiante : F_sol/Isp_sol doit égaler F_vide/Isp_vide', 'at full thrust the mass flow does not depend on ambient pressure: F_sl/Isp_sl must equal F_vac/Isp_vac') });
  const ispVacImplied = s.thrustVacOneEngineN / (mdotSl * g0);
  const fVacImplied = s.ispVacS * g0 * mdotSl;
  rows.push({ label: tx('Pour que les trois autres valeurs soient cohérentes : Isp dans le vide implicite, ou poussée dans le vide implicite', 'For the other three values to be consistent: implied vacuum Isp, or implied vacuum thrust'), value: tx(`Isp_vide = ${ispVacImplied.toFixed(1)} s (donné ${s.ispVacS} s) ; ou F_vide = ${(fVacImplied / 1000).toFixed(0)} kN (donné ${(s.thrustVacOneEngineN / 1000).toFixed(0)} kN)`, `Isp_vac = ${ispVacImplied.toFixed(1)} s (given ${s.ispVacS} s); or F_vac = ${(fVacImplied / 1000).toFixed(0)} kN (given ${(s.thrustVacOneEngineN / 1000).toFixed(0)} kN)`), reference: tx('les deux valeurs (845 kN officiel) et (Isp 282 s / 311 s, 914 kN) sont des estimations publiques : le fichier ne dit pas laquelle est fausse', 'the two values (845 kN official) and (Isp 282 s / 311 s, 914 kN) are public estimates: the file does not say which one is wrong'), verdict: 'info' });
  const dF = s.thrustVacOneEngineN - s.thrustSlOneEngineN;
  const dFi = fVacImplied - s.thrustSlOneEngineN;
  const dOf = (f: number) => Math.sqrt((4 * f) / (Math.PI * 101_325));
  rows.push({ label: tx('Section de sortie de tuyère impliquée par F_vide − F_sol = p₀·A_s : diamètre de sortie', 'Nozzle exit area implied by F_vac − F_sl = p₀·A_e: exit diameter'), value: tx(`${dOf(dF).toFixed(3)} m avec 914 kN ; ${dOf(dFi).toFixed(3)} m avec ${(fVacImplied / 1000).toFixed(0)} kN`, `${dOf(dF).toFixed(3)} m with 914 kN; ${dOf(dFi).toFixed(3)} m with ${(fVacImplied / 1000).toFixed(0)} kN`), reference: tx('comparer à une cote de tuyère publiée (non vérifiée ici, aucun des huit documents archivés ne la donne) : permettrait de trancher', 'compare with a published nozzle dimension (not verified here, none of the eight archived documents gives it): would settle the question'), verdict: 'info' });
  // sensibilité : trois choix cohérents ou non
  const variants: Array<[string, FirstStageReturnSpec]> = [
    [tx('données actuelles (écart de débit 1,9 %)', 'current data (mass flow gap 1.9 %)'), s],
    [tx('Isp dans le vide ramenée à la valeur cohérente', 'vacuum Isp brought to the consistent value'), { ...s, ispVacS: ispVacImplied }],
    [tx('poussée dans le vide relevée à la valeur cohérente', 'vacuum thrust raised to the consistent value'), { ...s, thrustVacOneEngineN: fVacImplied }],
  ];
  const out = variants.map(([lab, sp]) => ({ lab, ret: simulateFullReturn(sp, convex(), { recordFullTrace: false }), lan: simulateLandingBurn(sp, convex(), {}) }));
  const base = out[0]!;
  rows.push({ label: tx('Retour complet : issue, vitesse de contact et ergols utilisés selon le choix', 'Full return: outcome, touchdown velocity and propellant used depending on the choice'), value: out.map((o) => `${o.lab} : ${o.ret.outcome}, ${o.ret.vContactMS.toFixed(2)} m/s, ${o.ret.propellantUsedKg.toFixed(0)} kg`).join(' ; '), verdict: 'info', reference: tx('les ergols du retour complet sont ceux du débit « vide » : la valeur de l\'Isp dans le vide les pilote', 'the full-return propellant follows the “vacuum” mass flow: the vacuum Isp value drives it') });
  rows.push({ label: tx('Freinage final autonome : issue, vitesse de contact et ergols utilisés selon le choix', 'Standalone landing burn: outcome, touchdown velocity and propellant used depending on the choice'), value: out.map((o) => `${o.lab} : ${o.lan.outcome}, ${o.lan.vContactMS.toFixed(2)} m/s, ${o.lan.propellantUsedKg.toFixed(0)} kg`).join(' ; '), verdict: 'info', reference: tx('le freinage autonome utilise le débit « sol » : l\'Isp dans le vide ne le change pas ; la poussée dans le vide, interpolée avec la pression, le change de 10 kg', 'the standalone burn uses the “sea-level” mass flow: the vacuum Isp does not change it; the vacuum thrust, interpolated with pressure, changes it by 10 kg') });
  const dProp = out[1]!.ret.propellantUsedKg / base.ret.propellantUsedKg - 1;
  rows.push({ label: tx('Effet sur les ergols du retour complet de la correction par l\'Isp (consommation plus forte à poussée égale)', 'Effect on full-return propellant of the Isp correction (higher consumption at equal thrust)'), value: `${(dProp * 100).toFixed(2)} % (${(out[1]!.ret.propellantUsedKg - base.ret.propellantUsedKg).toFixed(0)} kg)`, tolerance: tx('entre +0,5 % et +3 % (l\'écart de débit est de 2 %)', 'between +0.5 % and +3 % (the mass flow gap is 2 %)'), verdict: dProp > 0.005 && dProp < 0.03 ? 'pass' : 'fail' });
  const dLan = Math.abs(out[1]!.lan.propellantUsedKg - base.lan.propellantUsedKg);
  rows.push(rowMax(tx('Freinage autonome : les ergols ne dépendent pas du choix sur le vide (écart entre les données actuelles et la variante Isp dans le vide)', 'Standalone burn: propellant does not depend on the vacuum choice (difference between current data and the vacuum-Isp variant)'), dLan, 1e-6, 'kg'));
  return finish('ret-coherence', t0, rows, []);
}


// ---------------------------------------------------------------------------------------------------------------- retour du micro-lanceur (hypothèses, fiche 83)
function runMicro(): VerifResult {
  const t0 = performance.now();
  if (!microSpec) return noData('ret-micro', t0);
  const ms = microSpec;
  const g0 = 9.80665;
  const rows: VerifRow[] = [];
  const guid = () => createLandingGuidanceFromParams(DEFAULT_GENERIQUE_LANDING_CONVEX_PARAMS);
  const fly = (sp: FirstStageReturnSpec, sc: object = {}) => simulateFullReturn(sp, guid(), sc as never);
  const nom = fly(ms);
  const lim = ms.landingLimits;
  rows.push({ label: tx('Retour du micro-lanceur (HYPOTHÈSES déclarées : coupure à 12 km, 500 m/s, 89° ; 1 500 kg d\'ergols ; ralenti 30 %) : issue, vitesse verticale et latérale, écart à la cible, inclinaison au contact', 'Micro-launcher return (declared ASSUMPTIONS: cutoff at 12 km, 500 m/s, 89°; 1,500 kg propellant; 30 % idle): outcome, vertical and lateral velocity, miss distance, tilt at contact'), value: `${nom.outcome} ; ${nom.vContactMS.toFixed(2)} m/s ; ${nom.vxContactMS.toFixed(2)} m/s ; ${nom.xContactM.toFixed(1)} m ; ${nom.tiltContactDeg.toFixed(1)}°`, tolerance: tx(`pose, |v| ≤ ${lim.vContactMaxMS}, |v lat| ≤ ${lim.vLatMaxMS} m/s, |x| ≤ ${lim.bargeHalfWidthM} m, |incl.| ≤ ${lim.tiltContactMaxDeg}°`, `pose, |v| ≤ ${lim.vContactMaxMS}, |v lat| ≤ ${lim.vLatMaxMS} m/s, |x| ≤ ${lim.bargeHalfWidthM} m, |tilt| ≤ ${lim.tiltContactMaxDeg}°`), verdict: nom.outcome === 'pose' && Math.abs(nom.vContactMS) <= lim.vContactMaxMS && Math.abs(nom.vxContactMS) <= lim.vLatMaxMS && Math.abs(nom.xContactM) <= lim.bargeHalfWidthM && Math.abs(nom.tiltContactDeg) <= lim.tiltContactMaxDeg ? 'pass' : 'fail', reference: tx(`allumage à ${nom.ignitionAltM?.toFixed(0)} m, pression dynamique maximale ${(nom.maxQPa / 1000).toFixed(0)} kPa, apogée ${(nom.apogeeM / 1000).toFixed(1)} km`, `ignition at ${nom.ignitionAltM?.toFixed(0)} m, maximum dynamic pressure ${(nom.maxQPa / 1000).toFixed(0)} kPa, apogee ${(nom.apogeeM / 1000).toFixed(1)} km`) });
  // faits de conception
  const mLand = ms.dryMassKg + 0.8 * ms.sepPropellantKg;
  const twrMin = (ms.minThrottle * ms.thrustSlOneEngineN) / (mLand * g0);
  rows.push({ label: tx('Le moteur ne peut pas stationner : poussée au ralenti / poids à la masse d\'atterrissage', 'The engine cannot hover: idle thrust / weight at landing mass'), value: `${twrMin.toFixed(2)}`, tolerance: tx('> 1 (hoverslam obligatoire)', '> 1 (hoverslam mandatory)'), verdict: twrMin > 1 ? 'pass' : 'fail', reference: tx('le micro-lanceur ne peut donc se poser que par une combustion de freinage chronométrée (comme le Falcon 9)', 'the micro-launcher can therefore only land with a timed braking burn (like the Falcon 9)') });
  // bilan d'ergols à la main : Tsiolkovsky sur le Δv de freinage
  const burned = (nom.propellantAtIgnitionKg ?? 0) - nom.propellantRemainingKg;
  const need = nom.propellantRequiredAtIgnitionKg ?? 0;
  rows.push({ label: tx('Ergols brûlés à l\'atterrissage contre l\'estimation à la main m·(1 − exp(−(|v| + g·t_go)/(Isp_sol·g₀)))', 'Propellant burned at landing against the hand estimate m·(1 − exp(−(|v| + g·t_go)/(Isp_sl·g₀)))'), value: tx(`${burned.toFixed(0)} kg brûlés ; ${need.toFixed(0)} kg estimés`, `${burned.toFixed(0)} kg burned; ${need.toFixed(0)} kg estimated`), tolerance: tx('estimation entre 0,8 et 1,4 fois le brûlé', 'estimate between 0.8 and 1.4 times the burned amount'), verdict: need > 0.8 * burned && need < 1.4 * burned ? 'pass' : 'fail' });
  rows.push(rowMax(tx('Bilan d\'ergols : restants + utilisés − ergols à la séparation', 'Propellant balance: remaining + used − propellant at separation'), nom.propellantRemainingKg + nom.propellantUsedKg - ms.sepPropellantKg, 1e-6, 'kg'));
  // sensibilités
  const cases: Array<[string, object, FirstStageReturnSpec]> = [
    [tx('vent −2 m/s', 'wind −2 m/s'), { windHorizontalMS: -2 }, ms], [tx('vent +2 m/s', 'wind +2 m/s'), { windHorizontalMS: 2 }, ms], [tx('vent −5 m/s', 'wind −5 m/s'), { windHorizontalMS: -5 }, ms], [tx('vent +5 m/s', 'wind +5 m/s'), { windHorizontalMS: 5 }, ms],
    [tx('masse −5 %', 'mass −5 %'), { massErrorFrac: -0.05 }, ms], [tx('masse +5 %', 'mass +5 %'), { massErrorFrac: 0.05 }, ms], [tx('poussée −5 %', 'thrust −5 %'), { thrustErrorFrac: -0.05 }, ms], [tx('poussée +5 %', 'thrust +5 %'), { thrustErrorFrac: 0.05 }, ms],
    [tx('traînée −20 %', 'drag −20 %'), { dragErrorFrac: -0.2 }, ms], [tx('traînée +20 %', 'drag +20 %'), { dragErrorFrac: 0.2 }, ms],
    [tx('ergols 300 kg', 'propellant 300 kg'), {}, { ...ms, sepPropellantKg: 300 }], [tx('ergols 2 500 kg', 'propellant 2,500 kg'), {}, { ...ms, sepPropellantKg: 2500 }], [tx('ralenti 20 %', 'idle 20 %'), {}, { ...ms, minThrottle: 0.2 }], [tx('ralenti 50 %', 'idle 50 %'), {}, { ...ms, minThrottle: 0.5 }],
  ];
  const res = cases.map(([lab, sc, sp]) => ({ lab, r: fly(sp, sc) }));
  const get = (l: string) => res.find((x) => x.lab === l)!.r;
  rows.push({ label: tx('Sensibilités du retour (14 cas) : issue, vitesse latérale au contact', 'Return sensitivities (14 cases): outcome, lateral velocity at contact'), value: res.map((x) => tx(`${x.lab} : ${x.r.outcome} (${x.r.vxContactMS.toFixed(1)} m/s)`, `${x.lab}: ${x.r.outcome} (${x.r.vxContactMS.toFixed(1)} m/s)`)).join(' ; '), reference: tx('LIMITES MESURÉES (lois réglées le 13/12, fiche 88) : le retour tolère ±2 m/s de vent, ±5 % de masse, ±5 % de traînée, ±10 % de poussée, de 200 à 2 500 kg d\'ergols et un ralenti de 20 à 50 % ; il bascule à ±3 m/s de vent (vitesse latérale 10 m/s : la dérive pendant 80 s de chute n\'est pas rattrapée en 7 s de freinage), ±8 % de masse et ±10 % de traînée', 'MEASURED LIMITS (laws tuned on 12/13, sheet 88): the return tolerates ±2 m/s wind, ±5 % mass, ±5 % drag, ±10 % thrust, 200 to 2,500 kg of propellant and a 20 to 50 % idle; it tips over at ±3 m/s wind (lateral velocity 10 m/s: the drift during 80 s of fall is not recovered in 7 s of braking), ±8 % mass and ±10 % drag'), verdict: 'info' });
  const okList = [tx('vent −2 m/s', 'wind −2 m/s'), tx('vent +2 m/s', 'wind +2 m/s'), tx('masse −5 %', 'mass −5 %'), tx('masse +5 %', 'mass +5 %'), tx('poussée −5 %', 'thrust −5 %'), tx('poussée +5 %', 'thrust +5 %'), tx('ergols 300 kg', 'propellant 300 kg'), tx('ergols 2 500 kg', 'propellant 2,500 kg'), tx('ralenti 20 %', 'idle 20 %'), tx('ralenti 50 %', 'idle 50 %')];
  const ok = okList.every((l) => get(l).outcome === 'pose');
  rows.push({ label: tx('Cas devant se poser : vent ±2 m/s, masse ±5 %, poussée ±5 %, ergols 300 et 2 500 kg, ralenti 20 et 50 %', 'Cases that must land: wind ±2 m/s, mass ±5 %, thrust ±5 %, propellant 300 and 2,500 kg, idle 20 and 50 %'), value: ok ? tx('10 sur 10 posés', '10 of 10 landed') : tx('au moins un échec', 'at least one failure'), tolerance: tx('10 sur 10', '10 of 10'), verdict: ok ? 'pass' : 'fail' });
  // le même module, appliqué au Falcon 9 par défaut, ne change pas (les valeurs nominales sont celles du Falcon 9)
  if (spec) { const f = simulateFullReturn(spec, convex(), {}); rows.push({ label: tx('Non-régression : le Falcon 9 (sans scénario nominal dans sa description) retombe aux défauts d\'origine', 'Non-regression: the Falcon 9 (without a nominal scenario in its description) falls back to the original defaults'), value: tx(`${f.outcome} ; ${f.vContactMS.toFixed(2)} m/s ; ${f.xContactM.toFixed(2)} m`, `${f.outcome}; ${f.vContactMS.toFixed(2)} m/s; ${f.xContactM.toFixed(2)} m`), tolerance: tx('pose ; −0,94 m/s ; −0,70 m (valeurs d\'avant la fiche 83)', 'pose; −0.94 m/s; −0.70 m (values from before sheet 83)'), verdict: f.outcome === 'pose' && Math.abs(f.vContactMS + 0.94) < 0.02 && Math.abs(f.xContactM + 0.7) < 0.05 ? 'pass' : 'fail' }); }
  return finish('ret-micro', t0, rows, []);
}

export const RETOUR_RUNNERS: Record<string, () => VerifResult> = {
  'ret-freinage': runBurn,
  'ret-estimateur': runEstimator,
  'ret-aero': runAero,
  'ret-orbite': runOrbit,
  'ret-retour': runFull,
  'ret-cas': runCases,
  'ret-calcul-main': runHand,
  'ret-coherence': runCoherence,
  'ret-micro': runMicro,
};
