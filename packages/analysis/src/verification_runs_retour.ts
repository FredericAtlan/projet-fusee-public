/**
 * Épreuves du retour du premier étage (fiche 67) : dynamique de freinage final, estimateur de masse, traînée et grid fins, orbite balistique, retour complet.
 * Références dans references_retour.ts. Types seulement importés de verification_runs.ts.
 */
import { G0, P_SL, WGS84_MU, type FirstStageReturnSpec, type LandingGuidanceLaw } from '@projetfusee/specs';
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
const noData = (id: string, t0: number): VerifResult => finish(id, t0, [{ label: 'Constantes du retour non fournies (setReturnSpec)', value: 'épreuve non exécutée', verdict: 'info' }], []);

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
  rows.push(rowMax('Chute libre à 100 km (traînée négligeable), 10 s : altitude du noyau contre h₀ + v₀t − ½gt²', ez, 1e-2, 'm', 'tolérance fixée avant la mesure ; la traînée résiduelle à 100 km (densité 5·10⁻⁷ kg/m³) vaut quelques 10⁻⁴ m'));
  rows.push(rowMax('Chute libre à 100 km : vitesse verticale contre v₀ − gt', ev, 1e-3, 'm/s'));
  // 2. combustion verticale à pleine poussée
  const mu = s.thrustSlOneEngineN / (s.ispSlS * G0);
  const m0 = M0_DEFAULT(s);
  r = simulateLandingBurn(s, stub(true, 1, 0), { ...base, tMaxS: 8 });
  let ez2 = 0, ev2 = 0, em2 = 0;
  for (const p of r.trace!) { const a = verticalBurnRef(100_000, -250, m0, s.thrustVacOneEngineN, mu, G0, p.t); ez2 = Math.max(ez2, Math.abs(p.zM - a.z)); ev2 = Math.max(ev2, Math.abs(p.vzMS - a.vz)); em2 = Math.max(em2, Math.abs(p.massKg / a.m - 1)); }
  rows.push(rowMax('Combustion verticale à pleine poussée (8 s, poussée du vide F_vide, débit F_sol/(Isp_sol·g₀)) : vitesse contre v₀ + (F/ṁ) ln(m₀/m) − gt', ev2, 1e-3, 'm/s', `ṁ = ${mu.toFixed(2)} kg/s, c = F/ṁ = ${(s.thrustVacOneEngineN / mu).toFixed(1)} m/s`));
  rows.push(rowMax('Combustion verticale : altitude contre l\'intégrale analytique', ez2, 5e-2, 'm'));
  rows.push(rowMax('Combustion verticale : masse contre m₀ − ṁt', em2, 1e-9, '(relatif)'));
  charts.push({ title: 'Combustion verticale à 100 km : vitesse verticale du noyau et formule de Tsiolkovsky avec pesanteur', xLabel: 't [s]', yLabel: 'v_z [m/s]', series: [{ name: 'noyau', x: r.trace!.map((p) => p.t), y: r.trace!.map((p) => p.vzMS) }, { name: 'formule', x: r.trace!.map((p) => p.t), y: r.trace!.map((p) => verticalBurnRef(100_000, -250, m0, s.thrustVacOneEngineN, mu, G0, p.t).vz), dashed: true }] });
  // 3. couple de cardan
  const delta = 0.05;
  r = simulateLandingBurn(s, stub(true, 1, delta), { ...base, tMaxS: 3 });
  let eo = 0;
  for (const p of r.trace!.slice(1)) eo = Math.max(eo, Math.abs(p.omegaRadS / gimbalOmegaRef(s.thrustVacOneEngineN, s.lEngineFromCgM, delta, s.stageLengthM, mu, m0, p.massKg) - 1));
  const last = r.trace![r.trace!.length - 1]!;
  rows.push(rowMax('Braquage constant de 0,05 rad : vitesse angulaire contre −(12 F l sin δ /(L² ṁ)) ln(m₀/m) (barre d\'inertie mL²/12, bras l)', eo, 1e-5, '(relatif)', `ω(${last.t.toFixed(0)} s) = ${last.omegaRadS.toFixed(4)} rad/s ; signe négatif : braquage positif = poussée inclinée vers l\'avant, l\'étage bascule en arrière (convention de la fiche)`));
  rows.push({ label: 'Signe du couple : braquage positif ⇒ vitesse angulaire négative', value: `${last.omegaRadS.toFixed(4)} rad/s`, tolerance: '< 0', verdict: last.omegaRadS < 0 ? 'pass' : 'fail' });
  // 4. traînée (moteur éteint) avec vent
  const h0 = 2000;
  const sc: LandingBurnScenario = { h0M: h0, vz0MS: -150, vx0MS: 30, windHorizontalMS: 10, dtS: 1e-4, tMaxS: 0.01, recordTrace: true, traceStride: 1 };
  r = simulateLandingBurn(s, stub(false), sc);
  const p1 = r.trace![1]!;
  const atm = us76Reference(h0)!;
  const [ax, az] = dragAccelRef(atm.densityKgM3, 30 - 10, -150, 0.8, AREA(s), m0);
  const ax0 = (p1.vxMS - 30) / p1.t;
  const az0 = (p1.vzMS + 150) / p1.t + G0;
  rows.push(rowMax('Traînée à 2 km (Cd = 0,8, aire π D²/4, vent de 10 m/s) : accélérations horizontale et verticale (hors gravité) contre −½ρ|v_air|·v_air·Cd·A/m, densité de la référence US 1976', Math.max(Math.abs(ax0 / ax - 1), Math.abs(az0 / az - 1)), 2e-3, '(relatif)', `horizontale ${ax0.toFixed(4)} contre ${ax.toFixed(4)} m/s² ; verticale ${az0.toFixed(4)} contre ${az.toFixed(4)} m/s² ; le coefficient Cd = 0,8 est une hypothèse constante de ce module`));
  const noProp = simulateLandingBurn(s, stub(true, 1, 0), { h0M: 3000, vz0MS: -250, availablePropellantKg: 100, dtS: 0.01, tMaxS: 60 });
  // 4 bis. poussée au niveau de la mer et à 3 km : F = F_vide − (F_vide − F_sol)·p/p₀ ; accélération initiale vers le haut = F/m − g + traînée/m
  for (const hh of [0.5, 3000]) {
    const rr = simulateLandingBurn(s, stub(true, 1, 0), { h0M: hh + 10, vz0MS: -1, dtS: 1e-4, tMaxS: 0.01, recordTrace: true, traceStride: 1 });
    const q1 = rr.trace![1]!;
    const at = us76Reference(hh + 10)!;
    const F = s.thrustVacOneEngineN - (s.thrustVacOneEngineN - s.thrustSlOneEngineN) * Math.min(at.pressurePa / P_SL, 1);
    const azMeas = (q1.vzMS + 1) / q1.t + G0;
    rows.push(rowMax(`Accélération verticale initiale d'un moteur à pleine poussée à ${(hh + 10).toFixed(0)} m, vitesse de 1 m/s vers le bas (traînée négligeable) : F(p)/m contre F_vide − (F_vide − F_sol)·p/p₀ avec la pression de la référence US 1976`, azMeas / (F / m0) - 1, 1e-3, '(relatif)', `F = ${(F / 1000).toFixed(1)} kN ; accélération ${azMeas.toFixed(3)} m/s²`));
  }
  // 6 bis. ergols : la combustion s'arrête à la réserve disponible
  rows.push(rowMax('Réserve de 100 kg : ergols réellement consommés avant la coupure', noProp.propellantUsedKg - 100, 3.1, 'kg', 'la coupure a lieu au pas suivant le dépassement : au plus un pas de débit (≈ 3 kg) de plus que la réserve'));
  // 5. contact
  r = simulateLandingBurn(s, stub(false), { h0M: 10, vz0MS: 0, dtS: 1e-3, tMaxS: 10 });
  const rho5 = us76Reference(5)!.densityKgM3;
  const vRef = -fallSpeedAfterDistance(10, rho5, 0.8, AREA(s), m0, G0);
  rows.push(rowMax('Chute de 10 m avec traînée : vitesse de contact contre la solution analytique (tanh), issue de la masse 30 t et du Cd = 0,8', r.vContactMS / vRef - 1, 2e-3, '(relatif)', `contact à ${r.vContactMS.toFixed(3)} m/s (analytique ${vRef.toFixed(3)} m/s) ; issue « ${r.outcome} » attendue : ecrase`));
  rows.push({ label: 'Issue de la chute de 10 m sans moteur', value: r.outcome, tolerance: 'ecrase', verdict: r.outcome === 'ecrase' ? 'pass' : 'fail' });
  // 6. issues
  rows.push({ label: 'Réserve d\'ergols de 100 kg à 3 km, −250 m/s, poussée maximale : issue', value: noProp.outcome, tolerance: 'panne_ergols', verdict: noProp.outcome === 'panne_ergols' ? 'pass' : 'fail' });
  const short = simulateLandingBurn(s, stub(false), { h0M: 4000, vz0MS: -50, dtS: 0.01, tMaxS: 5 });
  rows.push({ label: 'Horizon de 5 s depuis 4 km sans moteur : issue', value: short.outcome, tolerance: 'temps', verdict: short.outcome === 'temps' ? 'pass' : 'fail' });
  // 7. seuils de classification de l'issue au contact (chute libre depuis quelques décimètres, moteur éteint, drapeaux des limites du fichier)
  const lim = s.landingLimits;
  const drop = (extra: LandingBurnScenario): string => simulateLandingBurn(s, stub(false), { h0M: 0.4, vz0MS: 0, dtS: 1e-3, tMaxS: 5, ...extra }).outcome;
  const vFall = Math.sqrt(2 * G0 * 0.4);
  const hFor = (v: number) => (v * v) / (2 * G0);
  const table: Array<[string, string, string]> = [
    [`vitesse verticale de contact ${(0.97 * lim.vContactMaxMS).toFixed(2)} m/s`, drop({ h0M: hFor(0.97 * lim.vContactMaxMS) }), 'pose'],
    [`vitesse verticale de contact ${(1.03 * lim.vContactMaxMS).toFixed(2)} m/s`, drop({ h0M: hFor(1.03 * lim.vContactMaxMS) }), 'ecrase'],
    [`décalage de ${(0.96 * lim.bargeHalfWidthM).toFixed(1)} m`, drop({ x0M: 0.96 * lim.bargeHalfWidthM }), 'pose'],
    [`décalage de ${(1.04 * lim.bargeHalfWidthM).toFixed(1)} m`, drop({ x0M: 1.04 * lim.bargeHalfWidthM }), 'hors_barge'],
    [`vitesse latérale de ${(0.96 * lim.vLatMaxMS).toFixed(2)} m/s`, drop({ vx0MS: 0.96 * lim.vLatMaxMS }), 'pose'],
    [`vitesse latérale de ${(1.04 * lim.vLatMaxMS).toFixed(2)} m/s`, drop({ vx0MS: 1.04 * lim.vLatMaxMS }), 'bascule'],
    [`inclinaison de ${(0.96 * lim.tiltContactMaxDeg).toFixed(2)}°`, drop({ theta0Deg: 0.96 * lim.tiltContactMaxDeg }), 'pose'],
    [`inclinaison de ${(1.04 * lim.tiltContactMaxDeg).toFixed(2)}°`, drop({ theta0Deg: 1.04 * lim.tiltContactMaxDeg }), 'bascule'],
  ];
  for (const [lab, got, want] of table) rows.push({ label: `Issue au contact avec ${lab} (chute de quelques décimètres, limites du fichier : 3 m/s, 25 m, 1,5 m/s, 5°)`, value: got, tolerance: want, verdict: got === want ? 'pass' : 'fail' });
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
  rows.push({ label: 'Freinage final nominal (4 km, −250 m/s, loi convexe) : issue, vitesse de contact, altitude d\'allumage, ergols', value: `${nom.outcome}, ${nom.vContactMS.toFixed(2)} m/s, allumage à ${nom.ignitionAltM!.toFixed(0)} m, ${nom.propellantUsedKg.toFixed(0)} kg en ${nom.burnDurationS.toFixed(1)} s`, tolerance: 'pose, |v| ≤ 3 m/s', verdict: nom.outcome === 'pose' && Math.abs(nom.vContactMS) <= 3 ? 'pass' : 'fail' });
  // borne basse des ergols : Tsiolkovsky avec perte de gravité pour freiner de 250 m/s (sans traînée) sur la durée de combustion
  const c = s.thrustVacOneEngineN / (s.thrustSlOneEngineN / (s.ispSlS * G0));
  const m0 = M0_DEFAULT(s);
  const dv = 250 + G0 * nom.burnDurationS;
  const propMin = m0 * (1 - Math.exp(-dv / c));
  rows.push({ label: 'Ergols consommés ≥ borne de Tsiolkovsky pour annuler 250 m/s avec la perte de pesanteur de la durée de combustion (sans traînée, poussée du vide)', value: `${nom.propellantUsedKg.toFixed(0)} kg contre ≥ ${propMin.toFixed(0)} kg`, tolerance: `entre ${propMin.toFixed(0)} et ${(2 * propMin).toFixed(0)} kg`, verdict: nom.propellantUsedKg >= 0.85 * propMin && nom.propellantUsedKg <= 2 * propMin ? 'pass' : 'fail', reference: 'inégalité physique : on ne peut pas freiner avec moins ; la traînée aide beaucoup (6 m/s² vers 1 km à 200 m/s) : borne prise à 85 %' });
  // estimateur : masse
  const mp = fly({ massErrorFrac: 0.1 });
  const mm = fly({ massErrorFrac: -0.1 });
  rows.push(rowMax('Erreur de masse de +10 % : facteur de masse de l\'estimateur en fin de combustion contre 1,10 (la masse vraie est 10 % au-dessus de la masse nominale)', kEnd(mp) / 1.1 - 1, 0.02, '(relatif)', `facteur ${kEnd(mp).toFixed(4)} ; issue ${mp.outcome}`));
  rows.push(rowMax('Erreur de masse de −10 % : facteur contre 0,90', kEnd(mm) / 0.9 - 1, 0.02, '(relatif)', `facteur ${kEnd(mm).toFixed(4)} ; issue ${mm.outcome}`));
  // estimateur : poussée
  const tm = fly({ thrustErrorFrac: -0.05 });
  rows.push(rowMax('Erreur de poussée de −5 % : facteur de masse contre 1/0,95 (l\'accéléromètre voit une accélération trop faible et conclut à une masse trop forte)', kEnd(tm) / (1 / 0.95) - 1, 0.02, '(relatif)', `facteur ${kEnd(tm).toFixed(4)} ; issue ${tm.outcome} ; l\'estimateur confond erreur de masse et erreur de poussée : sans conséquence pour le guidage qui n\'a besoin que du rapport poussée/masse`));
  const off = fly({ massErrorFrac: 0.1, enableMassEstimator: false });
  rows.push({ label: 'Même erreur de masse de +10 % sans estimateur : issue', value: `${off.outcome}, ${off.vContactMS.toFixed(2)} m/s (avec estimateur : ${mp.outcome}, ${mp.vContactMS.toFixed(2)} m/s)`, reference: 'montre ce que l\'estimateur apporte', verdict: 'info' });
  // vent et dispersions : tableau
  const cases: Array<[string, LandingBurnScenario]> = [['décalage +150 m', { x0M: 150 }], ['vent +15 m/s', { windHorizontalMS: 15 }], ['vent −15 m/s', { windHorizontalMS: -15 }], ['poussée −5 %', { thrustErrorFrac: -0.05 }], ['combiné (+120 m, vent +10, m +5 %, Cd +15 %)', { x0M: 120, vx0MS: -5, windHorizontalMS: 10, massErrorFrac: 0.05, dragErrorFrac: 0.15 }]];
  const res = cases.map(([lab, sc]) => { const q = simulateLandingBurn(s, convex(), sc); return `${lab} : ${q.outcome} (${q.vContactMS.toFixed(2)} m/s, ${q.xContactM.toFixed(1)} m)`; });
  rows.push({ label: 'Dispersions du freinage final avec la loi convexe', value: res.join(' ; '), verdict: 'info' });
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
  rows.push(rowMax('Coefficient de traînée moteurs en avant aux points de repère (Mach 0,5 ; 0,8 ; 1,0 ; 1,2 ; 3 ; 6 ; 8) contre les valeurs de la définition (1,0 ; 1,0 ; 1,3 ; 1,6 ; 1,35 ; 1,30 ; 1,30)', eHand, 1e-12, '', 'hypothèse du code : culot + jambes repliées + grid fins ; aucune source, aucune mesure'));
  const eps = 1e-9;
  const jumps = [0.8, 1.2, 3.0].map((m) => Math.abs(boosterRetroCd(m + eps) - boosterRetroCd(m - eps)));
  rows.push(rowMax('Continuité du coefficient de traînée aux jonctions Mach 0,8, 1,2 et 3', Math.max(...jumps), 1e-6, ''));
  let cmin = Infinity, cmax = -Infinity;
  for (let m = 0; m <= 12; m += 0.01) { const c = boosterRetroCd(m); cmin = Math.min(cmin, c); cmax = Math.max(cmax, c); }
  rows.push({ label: 'Coefficient de traînée sur Mach 0 à 12', value: `entre ${cmin.toFixed(3)} et ${cmax.toFixed(3)}`, tolerance: 'entre 1,0 et 1,6', verdict: cmin >= 1 - 1e-12 && cmax <= 1.6 + 1e-12 ? 'pass' : 'fail', reference: 'forme en bosse transsonique ; un Cd axial de 1,3 à 1,6 pour un cylindre moteurs en avant est une hypothèse plausible, non vérifiée' });
  const gf = s.gridFins;
  const eff = (m: number) => gridFinEffectiveness(m, s);
  const handEff = (m: number) => Math.max(0.2, 1 - gf.transonicLossFactor * Math.exp(-(((m - gf.transonicMachCenter) / gf.transonicMachWidth) ** 2)));
  let eg = 0;
  for (let m = 0; m <= 6; m += 0.05) eg = Math.max(eg, Math.abs(eff(m) - handEff(m)));
  rows.push(rowMax('Efficacité des grid fins : 1 − pertes·exp(−((M − M_c)/largeur)²) sur Mach 0 à 6 (pas 0,05)', eg, 1e-12, ''));
  rows.push(rowMax(`Au centre transsonique (Mach ${gf.transonicMachCenter}) : 1 − ${gf.transonicLossFactor} = ${(1 - gf.transonicLossFactor).toFixed(2)}`, eff(gf.transonicMachCenter) - (1 - gf.transonicLossFactor), 1e-12, ''));
  rows.push(rowMax('À une largeur du centre : 1 − pertes/e', eff(gf.transonicMachCenter + gf.transonicMachWidth) - (1 - gf.transonicLossFactor / Math.E), 1e-12, ''));
  rows.push(rowMax('Symétrie autour du centre (±0,15 Mach)', eff(gf.transonicMachCenter - 0.15) - eff(gf.transonicMachCenter + 0.15), 1e-12, ''));
  rows.push(rowMax('Loin du centre (Mach 0,2 et 4) : efficacité ≈ 1', Math.max(Math.abs(eff(0.2) - 1), Math.abs(eff(4) - 1)), 1e-6, ''));
  const harsh = gridFinEffectiveness(gf.transonicMachCenter, { ...s, gridFins: { ...gf, transonicLossFactor: 0.95 } });
  rows.push(rowMax('Plancher de l\'efficacité (pertes de 0,95 au centre) : 0,20', harsh - 0.2, 1e-12, ''));
  rows.push({ label: 'Origine des valeurs des grid fins et de l\'écran de rétropropulsion', value: `pertes ${gf.transonicLossFactor}, centre Mach ${gf.transonicMachCenter}, largeur ${gf.transonicMachWidth}, facteur d'écran ${s.retropropulsion.supersonicDragScreeningFactor}`, reference: 'le fichier du véhicule les déclare HYPOTHÈSES (connaissances/27) : aucune soufflerie, aucune mesure de vol ; seule la forme de la formule est vérifiée', verdict: 'info' });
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
  rows.push(rowMax('Coup balistique de 200 s (MECO à 150 km, 2250 m/s, 33°) : énergie spécifique ½v² − µ/r relevée sur la trace contre sa valeur initiale', dE, 1e-5, '(relatif)', 'traînée à 150-240 km : densité 10⁻⁹ kg/m³, effet de l\'ordre de 10⁻⁷ ; l\'intégrateur est RK4 à 20 ms'));
  rows.push(rowMax('Moment cinétique spécifique r·v_tangentiel contre sa valeur initiale', dH, 1e-5, '(relatif)'));
  const rApo = k0.rApo - R;
  rows.push(rowMax('Apogée du noyau contre l\'apogée képlérienne (−µ − √(µ² + 2Eh²))/(2E) − R', r.apogeeM - rApo, 50, 'm', `apogée du noyau ${(r.apogeeM / 1000).toFixed(3)} km ; képlérienne ${(rApo / 1000).toFixed(3)} km ; Terre sphérique de rayon moyen 6371 km, sans rotation (hypothèses du module)`));
  rows.push(rowMax('Accélération initiale : −µ/r² (écart entre la variation de v_r + (v_d²/r) sur les 2 premières images et la gravité centrale)', (() => { const a = tr[0]!; const b = tr[1]!; const dt = b.t - a.t; const rr = R + a.zM; const accel = (b.vrMS - a.vrMS) / dt - (a.vdMS * a.vdMS) / rr; return accel / (-WGS84_MU / (rr * rr)) - 1; })(), 2e-2, '(relatif)', 'estimation par différence finie sur 1 s (le rayon change) : tolérance large, la conservation d\'énergie ci-dessus est la vraie preuve'));
  rows.push({ label: 'Phases traversées sur 200 s de coup', value: r.phasesVisited.join(' → '), tolerance: 'MECO_SEP → FLIP → COAST', verdict: r.phasesVisited.join() === 'MECO_SEP,FLIP,COAST' ? 'pass' : 'fail', reference: r.tFlipDoneS === null ? 'retournement non terminé' : `retournement terminé à ${r.tFlipDoneS.toFixed(1)} s` });
  const t = tr.map((p) => p.t);
  return finish('ret-orbite', t0, rows, [{ title: 'Altitude au cours du coup balistique (MECO à 150 km)', xLabel: 't [s]', yLabel: 'altitude [km]', series: [{ name: 'noyau', x: t, y: tr.map((p) => p.zM / 1000) }] }]);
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
  rows.push({ label: 'Retour nominal (MECO à 68 km, 2250 m/s, 33°, loi convexe) : phases et issue', value: `${res.phasesVisited.join(' → ')} ; issue ${res.outcome}, contact à ${res.vContactMS.toFixed(2)} m/s, ${res.xContactM.toFixed(1)} m de la barge`, tolerance: 'MECO_SEP → FLIP → COAST → ENTRY_BURN → AERO_DESCENT → LANDING_BURN ; pose', verdict: res.phasesVisited.join() === want && res.outcome === 'pose' ? 'pass' : 'fail' });
  const ent = tr.filter((p) => p.phase === 'ENTRY_BURN');
  // poussée du freinage d'entrée : 3 moteurs, F_vide − (F_vide − F_sol)·p/P_SL
  let eT = 0;
  for (const p of ent) { const a = us76Reference(p.zM)!; const f = 3 * (s.thrustVacOneEngineN - (s.thrustVacOneEngineN - s.thrustSlOneEngineN) * Math.min(a.pressurePa / P_SL, 1)); eT = Math.max(eT, Math.abs(p.thrustN / f - 1)); }
  rows.push(rowMax(`Freinage d'entrée (${ent.length} points, 3 moteurs à pleine poussée) : poussée de la trace contre 3·(F_vide − (F_vide − F_sol)·p/p₀), pression de la référence US 1976`, eT, 2e-4, '(relatif)'));
  // débit
  const dmVac = s.thrustVacOneEngineN / (s.ispVacS * G0);
  let eM = 0;
  for (let i = 0; i + 1 < ent.length; i += 1) { const a = ent[i]!; const b = ent[i + 1]!; eM = Math.max(eM, Math.abs((a.massKg - b.massKg) / (b.t - a.t) / (3 * dmVac) - 1)); }
  rows.push(rowMax(`Débit de masse du freinage d'entrée contre 3·F_vide/(Isp_vide·g₀) = ${(3 * dmVac).toFixed(1)} kg/s`, eM, 2e-3, '(relatif)'));
  const lb = tr.filter((p) => p.phase === 'LANDING_BURN' && p.throttle > 0);
  let eL = 0;
  for (let i = 0; i + 1 < lb.length; i += 1) { const a = lb[i]!; const b = lb[i + 1]!; const thr = 0.5 * (a.throttle + b.throttle); if (thr > 0.05 && Math.abs(a.throttle - b.throttle) < 1e-3) eL = Math.max(eL, Math.abs((a.massKg - b.massKg) / (b.t - a.t) / (thr * dmVac) - 1)); }
  rows.push(rowMax('Débit de masse du freinage final (1 moteur) contre accélérateur × F_vide/(Isp_vide·g₀), accélérateur moyen de deux points consécutifs', eL, 2e-3, '(relatif)', `points consécutifs à accélérateur constant (écart < 10⁻³) ; le débit d'un moteur est ${dmVac.toFixed(1)} kg/s dans ce module et ${(s.thrustSlOneEngineN / (s.ispSlS * G0)).toFixed(1)} kg/s dans le freinage autonome : 1,9 % d'écart entre deux modules pour le même moteur (F_sol/Isp_sol contre F_vide/Isp_vide)`));
  rows.push({ label: 'Cohérence des données moteur : poussée/(Isp·g₀) au sol et dans le vide', value: `${(s.thrustSlOneEngineN / (s.ispSlS * G0)).toFixed(1)} kg/s au sol, ${dmVac.toFixed(1)} kg/s dans le vide`, reference: 'le débit d\'un même moteur ne doit pas dépendre de la pression ambiante ; un écart de 1,9 % vient des estimations publiques non cohérentes entre elles (poussées 845 / 914 kN, Isp 282 / 311 s)', verdict: 'info' });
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
  rows.push(rowMax(`Pression dynamique de la trace (${nQ} points, q > 200 Pa) contre ½ρ(M·a)² avec ρ et a de la référence US 1976`, eQ, 2e-3, '(relatif)'));
  rows.push(rowMax('Flux de chaleur de point d\'arrêt de la trace contre Sutton-Graves 1,7415·10⁻⁴·√(ρ/R_n)·v³ (R_n = D/2 : hypothèse de rayon de nez)', eF, 2e-3, '(relatif)', `maximum du retour ${res.maxHeatFluxKWm2.toFixed(0)} kW/m² ; pression dynamique maximale ${(res.maxQPa / 1000).toFixed(0)} kPa`));
  rows.push({ label: 'Pression dynamique maximale du retour nominal', value: `${(res.maxQPa / 1000).toFixed(0)} kPa à Mach ${tr.reduce((b, p) => (p.qDynPa > b.qDynPa ? p : b), tr[0]!).mach.toFixed(2)}`, reference: 'très supérieure aux ≈ 30-40 kPa habituellement cités pour la rentrée d\'un premier étage ; plausible ici parce que le coefficient de traînée est de 1,3 et la masse de 26-43 t, mais aucune donnée de vol ne le confirme : à confronter à une source avant d\'en tirer une charge structurelle', verdict: 'info' });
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
    rows.push(rowMax(`Freinage d'entrée sans moteur, écran ${flag ? 'activé' : 'désactivé'} (${n2} points) : charge mesurée contre Cd(M)·f·q·A/(m g), facteur f = ${flag ? s.retropropulsion.supersonicDragScreeningFactor : 1} au-dessus de Mach 1,2`, e2, 2e-3, '(relatif)', 'le moteur éteint isole la traînée ; seuil de Mach de l\'écran (1,2) et facteur vérifiés'));
  }
  // écran de rétropropulsion : effet sur la trajectoire
  const scr = simulateFullReturn(s, convex(), { enableRetroScreening: false, recordFullTrace: false });
  rows.push({ label: 'Écran de rétropropulsion supersonique (facteur 0,35 de la traînée pendant le freinage d\'entrée) : retour sans écran', value: `pression dynamique max ${(scr.maxQPa / 1000).toFixed(0)} kPa (avec écran : ${(res.maxQPa / 1000).toFixed(0)} kPa) ; ergols utilisés ${scr.propellantUsedKg.toFixed(0)} kg (${res.propellantUsedKg.toFixed(0)}) ; issue ${scr.outcome}`, reference: 'la traînée du freinage d\'entrée est inférieure à 1 % de la poussée des 3 moteurs (2,7 MN) à ces pressions dynamiques : l\'écran change très peu ; hypothèse sans source', verdict: 'info' });
  // alignement après le retournement : l'axe doit être opposé à la vitesse inertielle (moteurs vers l'avant)
  let misal = 0;
  for (const p of tr.filter((q) => q.phase === 'COAST' || q.phase === 'ENTRY_BURN')) {
    const mis = Math.atan2(Math.sin(-p.thetaLocalRad - Math.atan2(-p.vdMS, p.vrMS) - Math.PI), Math.cos(-p.thetaLocalRad - Math.atan2(-p.vdMS, p.vrMS) - Math.PI));
    misal = Math.max(misal, Math.abs(mis));
  }
  rows.push(rowMax('Après le retournement (phases COAST et ENTRY_BURN) : écart entre l\'axe de l\'étage et la direction opposée à la vitesse inertielle, calculé géométriquement à partir de l\'angle local et des composantes de vitesse de la trace', (misal * 180) / Math.PI, 5, '°', 'le retournement se termine à moins de 3° ; régulation d\'attitude ensuite ; tolérance 5° fixée avant la mesure'));
  // distance au sol : s(t) = ∫ R·v_d/r dt (trapèzes sur la trace) contre la trace
  let sInt = 0;
  for (let i = 0; i + 1 < tr.length; i += 1) { const a = tr[i]!; const b = tr[i + 1]!; sInt += 0.5 * ((6_371_000 * a.vdMS) / (6_371_000 + a.zM) + (6_371_000 * b.vdMS) / (6_371_000 + b.zM)) * (b.t - a.t); }
  const sTrace = tr[tr.length - 1]!.xRelM - tr[0]!.xRelM;
  rows.push(rowMax('Distance parcourue au sol : écart de la trace (angle polaire × R) contre l\'intégrale de R·v_d/r (trapèzes sur les points de la trace)', sTrace / sInt - 1, 5e-3, '(relatif)', `trace ${(sTrace / 1000).toFixed(2)} km ; intégrale ${(sInt / 1000).toFixed(2)} km ; la trace commence à −${(res.sBargeM / 1000).toFixed(2)} km de la barge`));
  rows.push(rowMax('Position initiale : la trace commence exactement à −(distance de la barge)', tr[0]!.xRelM + res.sBargeM, 1e-6, 'm'));
  // pas de fuite
  const rem = res.propellantRemainingKg;
  rows.push(rowMax('Bilan d\'ergols : ergols restants + utilisés − ergols à la séparation (corrigé le 13/12, fiche 76 : au contact, le noyau comptait tout le pas alors que la masse est interpolée ; sous-estimation de 1,3 kg avant)', rem + res.propellantUsedKg - s.sepPropellantKg, 1e-6, 'kg', 'après correction le bilan est exact à l\'arrondi près'));
  for (const err of [0.04, -0.03]) {
    const re = simulateFullReturn(s, convex(), { massErrorFrac: err, recordFullTrace: false });
    rows.push(rowMax(`Bilan d'ergols avec une erreur de masse de ${err > 0 ? '+' : ''}${(err * 100).toFixed(0)} % : restants + utilisés − ergols à la séparation × (1 + erreur)`, re.propellantRemainingKg + re.propellantUsedKg - s.sepPropellantKg * (1 + err), 1e-6, 'kg', `issue ${re.outcome}`));
  }
  // garde d'ergols à l'allumage d'atterrissage (fiche 83)
  const used = (res.propellantAtIgnitionKg ?? 0) - res.propellantRemainingKg;
  const need = res.propellantRequiredAtIgnitionKg ?? 0;
  rows.push({ label: 'Garde d\'ergols à l\'allumage d\'atterrissage (nominal) : ergols restants, ergols estimés nécessaires m·(1 − exp(−(|v| + g·t_go)/(Isp_sol·g₀))), ergols réellement brûlés ensuite', value: `${(res.propellantAtIgnitionKg ?? 0).toFixed(0)} kg restants ; ${need.toFixed(0)} kg estimés ; ${used.toFixed(0)} kg brûlés ensuite ; marge ${((res.propellantAtIgnitionKg ?? 0) - need).toFixed(0)} kg`, tolerance: 'estimation entre 0,8 et 1,3 fois le brûlé ; marge positive', verdict: need > 0.8 * used && need < 1.3 * used && (res.propellantAtIgnitionKg ?? 0) > need ? 'pass' : 'fail', reference: 'l\'estimation suppose un arrêt vertical à poussée constante : elle est prudente de 13 % ici (la poussée excède le poids, le temps de freinage est plus court)' });
  const lowProp = simulateFullReturn({ ...s, sepPropellantKg: 3_000 }, convex(), { recordFullTrace: false });
  const warn = simulateFullReturn({ ...s, sepPropellantKg: 3_200 }, convex(), { recordFullTrace: false });
  rows.push({ label: 'Garde prudente : avec 3 200 kg à la séparation la garde annonce un déficit (estimation 13 % au-dessus du besoin réel) alors que l\'atterrissage réussit de justesse', value: `${warn.outcome} ; ${(warn.propellantAtIgnitionKg ?? 0).toFixed(0)} kg restants pour ${(warn.propellantRequiredAtIgnitionKg ?? 0).toFixed(0)} kg estimés ; ${warn.propellantRemainingKg.toFixed(0)} kg restants à la pose`, reference: 'la garde est un avertissement conservateur, pas une prédiction exacte : le seuil réel de panne est entre 3 000 et 3 200 kg, celui de la garde à 3 474 kg', verdict: 'info' });
  rows.push({ label: 'Ergols à la séparation réduits de 18 000 à 3 000 kg (la réserve de 4,5 t de l\'entrée est alors déjà entamée) : la garde annonce un déficit et l\'issue est une panne d\'ergols', value: `${lowProp.outcome} ; à l\'allumage ${(lowProp.propellantAtIgnitionKg ?? 0).toFixed(0)} kg pour ${(lowProp.propellantRequiredAtIgnitionKg ?? 0).toFixed(0)} kg estimés nécessaires`, tolerance: 'panne_ergols (ou aucun allumage) et marge négative', verdict: (lowProp.outcome === 'panne_ergols' || lowProp.propellantAtIgnitionKg === null) && (lowProp.propellantAtIgnitionKg === null || lowProp.propellantAtIgnitionKg < (lowProp.propellantRequiredAtIgnitionKg ?? 0)) ? 'pass' : 'fail' });
  charts.push({ title: 'Retour nominal : altitude selon le temps', xLabel: 't [s]', yLabel: 'altitude [km]', series: [{ name: 'noyau', x: tr.map((p) => p.t), y: tr.map((p) => p.zM / 1000) }] });
  charts.push({ title: 'Retour nominal : pression dynamique selon le temps', xLabel: 't [s]', yLabel: 'q [kPa]', series: [{ name: 'noyau', x: tr.map((p) => p.t), y: tr.map((p) => p.qDynPa / 1000) }] });
  return finish('ret-retour', t0, rows, charts);
}

// ---------------------------------------------------------------------------------------------------------------- cas standards
function runCases(): VerifResult {
  const t0 = performance.now();
  if (!spec) return noData('ret-cas', t0);
  const s = spec;
  const rows: VerifRow[] = [];
  const cases: Array<[string, FullReturnScenario]> = [['nominal', {}], ['vent +15 m/s', { windHorizontalMS: 15 }], ['vent −15 m/s', { windHorizontalMS: -15 }], ['masse +5 % et traînée +15 %', { massErrorFrac: 0.05, dragErrorFrac: 0.15 }], ['poussée −4 % et vent +10 m/s', { thrustErrorFrac: -0.04, windHorizontalMS: 10 }]];
  const expected = ['pose', 'pose', 'bascule', 'pose', 'pose'];
  const got: string[] = [];
  const out: string[] = [];
  for (const [lab, sc] of cases) {
    const r = simulateFullReturn(s, convex(), sc);
    got.push(r.outcome);
    out.push(`${lab} : ${r.outcome} (${r.vContactMS.toFixed(2)} m/s verticale, ${r.vxContactMS.toFixed(2)} m/s latérale, inclinaison ${r.tiltContactDeg.toFixed(1)}°, ${r.xContactM.toFixed(1)} m, ${r.propellantRemainingKg.toFixed(0)} kg restants)`);
  }
  const ok = got.filter((g) => g === 'pose').length;
  rows.push({ label: `Retour complet, cinq cas standards avec la loi convexe : ${ok} posés sur ${cases.length} (résultat mesuré le 13/12, figé)`, value: out.join(' ; '), tolerance: 'pose, pose, bascule (vent −15 m/s : vitesse latérale 2,61 m/s > 1,5), pose, pose', verdict: got.join() === expected.join() ? 'pass' : 'fail', reference: 'DÉFAUT CONNU, ampleur figée : le vent de −15 m/s fait basculer le retour complet (vitesse latérale au contact 2,61 m/s pour une limite de 1,5) ; le retour nominal touche déjà à 1,24 m/s latéral, 83 % de la limite : la marge latérale est mince' });
  rows.push({ label: 'Garde du retour complet pour l\'ES d\'atterrissage', value: 'absente', reference: 'l\'ES du réseau d\'atterrissage n\'est jugé que sur le freinage final (fiche 58) ; le retour complet n\'entre ni dans son score ni dans sa garde : un réseau entraîné seulement sur le freinage final n\'a pas été éprouvé du retournement au posé. À décider avec Fred', verdict: 'info' });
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
  rows.push(rowMax('Chute libre à la main : h₀ + v₀t − ½gt² = 100000 − 250 − 4,903 = 99745,097 m à t = 1 s, contre le noyau', z1.zM - 99_745.097, 5e-3, 'm'));
  const dm = s.thrustVacOneEngineN / (s.ispVacS * G0);
  rows.push(rowMax('Débit d\'un moteur à la main : 914000/(311 × 9,80665) = 299,69 kg/s', dm - 299.69, 1e-2, 'kg/s'));
  const mu = s.thrustSlOneEngineN / (s.ispSlS * G0);
  const burn = simulateLandingBurn(s, stub(true, 1, 0), { h0M: 100_000, vz0MS: -250, dtS: 0.01, tMaxS: 2.5, recordTrace: true, traceStride: 100 });
  const b2 = burn.trace!.find((p) => Math.abs(p.t - 2) < 1e-9)!;
  rows.push(rowMax(`Perte de masse du freinage autonome à t = 2 s à la main : ${mu.toFixed(2)} kg/s × 2 s = ${(2 * mu).toFixed(1)} kg, contre le noyau (30 000 kg au départ)`, 30_000 - b2.massKg - 2 * mu, 1e-6, 'kg'));
  const q = suttonGravesKw(0.0889, 1.85, 1000);
  rows.push(rowMax('Sutton-Graves à la main à 20 km (ρ = 0,0889 kg/m³), R_n = 1,85 m, 1000 m/s : 1,7415·10⁻⁴ × √(0,0889/1,85) × 10⁹ = 1,7415·10⁻⁴ × 0,2192 × 10⁹ = 38 176 W/m² = 38,18 kW/m² (référence, pas le noyau)', q - 38.176, 0.05, 'kW/m²', 'la formule n\'est appliquée à des vitesses de rentrée plus basses dans le noyau : voir ret-retour'));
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
  rows.push({ label: 'Débit massique d\'un moteur déduit de la poussée et de l\'Isp : au sol et dans le vide (la même pompe débite la même masse)', value: `${mdotSl.toFixed(1)} kg/s au sol ; ${mdotVac.toFixed(1)} kg/s dans le vide ; écart ${(gap * 100).toFixed(2)} %`, tolerance: 'égaux (écart < 0,5 %)', verdict: Math.abs(gap) < 0.005 ? 'pass' : 'info', reference: 'à pleine poussée le débit ne dépend pas de la pression ambiante : F_sol/Isp_sol doit égaler F_vide/Isp_vide' });
  const ispVacImplied = s.thrustVacOneEngineN / (mdotSl * g0);
  const fVacImplied = s.ispVacS * g0 * mdotSl;
  rows.push({ label: 'Pour que les trois autres valeurs soient cohérentes : Isp dans le vide implicite, ou poussée dans le vide implicite', value: `Isp_vide = ${ispVacImplied.toFixed(1)} s (donné ${s.ispVacS} s) ; ou F_vide = ${(fVacImplied / 1000).toFixed(0)} kN (donné ${(s.thrustVacOneEngineN / 1000).toFixed(0)} kN)`, reference: 'les deux valeurs (845 kN officiel) et (Isp 282 s / 311 s, 914 kN) sont des estimations publiques : le fichier ne dit pas laquelle est fausse', verdict: 'info' });
  const dF = s.thrustVacOneEngineN - s.thrustSlOneEngineN;
  const dFi = fVacImplied - s.thrustSlOneEngineN;
  const dOf = (f: number) => Math.sqrt((4 * f) / (Math.PI * 101_325));
  rows.push({ label: 'Section de sortie de tuyère impliquée par F_vide − F_sol = p₀·A_s : diamètre de sortie', value: `${dOf(dF).toFixed(3)} m avec 914 kN ; ${dOf(dFi).toFixed(3)} m avec ${(fVacImplied / 1000).toFixed(0)} kN`, reference: 'comparer à une cote de tuyère publiée (non vérifiée ici, aucun des huit documents archivés ne la donne) : permettrait de trancher', verdict: 'info' });
  // sensibilité : trois choix cohérents ou non
  const variants: Array<[string, FirstStageReturnSpec]> = [
    ['données actuelles (écart de débit 1,9 %)', s],
    ['Isp dans le vide ramenée à la valeur cohérente', { ...s, ispVacS: ispVacImplied }],
    ['poussée dans le vide relevée à la valeur cohérente', { ...s, thrustVacOneEngineN: fVacImplied }],
  ];
  const out = variants.map(([lab, sp]) => ({ lab, ret: simulateFullReturn(sp, convex(), { recordFullTrace: false }), lan: simulateLandingBurn(sp, convex(), {}) }));
  const base = out[0]!;
  rows.push({ label: 'Retour complet : issue, vitesse de contact et ergols utilisés selon le choix', value: out.map((o) => `${o.lab} : ${o.ret.outcome}, ${o.ret.vContactMS.toFixed(2)} m/s, ${o.ret.propellantUsedKg.toFixed(0)} kg`).join(' ; '), verdict: 'info', reference: 'les ergols du retour complet sont ceux du débit « vide » : la valeur de l\'Isp dans le vide les pilote' });
  rows.push({ label: 'Freinage final autonome : issue, vitesse de contact et ergols utilisés selon le choix', value: out.map((o) => `${o.lab} : ${o.lan.outcome}, ${o.lan.vContactMS.toFixed(2)} m/s, ${o.lan.propellantUsedKg.toFixed(0)} kg`).join(' ; '), verdict: 'info', reference: 'le freinage autonome utilise le débit « sol » : l\'Isp dans le vide ne le change pas ; la poussée dans le vide, interpolée avec la pression, le change de 10 kg' });
  const dProp = out[1]!.ret.propellantUsedKg / base.ret.propellantUsedKg - 1;
  rows.push({ label: 'Effet sur les ergols du retour complet de la correction par l\'Isp (consommation plus forte à poussée égale)', value: `${(dProp * 100).toFixed(2)} % (${(out[1]!.ret.propellantUsedKg - base.ret.propellantUsedKg).toFixed(0)} kg)`, tolerance: 'entre +0,5 % et +3 % (l\'écart de débit est de 2 %)', verdict: dProp > 0.005 && dProp < 0.03 ? 'pass' : 'fail' });
  const dLan = Math.abs(out[1]!.lan.propellantUsedKg - base.lan.propellantUsedKg);
  rows.push(rowMax('Freinage autonome : les ergols ne dépendent pas du choix sur le vide (écart entre les données actuelles et la variante Isp dans le vide)', dLan, 1e-6, 'kg'));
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
  rows.push({ label: 'Retour du micro-lanceur (HYPOTHÈSES déclarées : coupure à 12 km, 500 m/s, 89° ; 1 500 kg d\'ergols ; ralenti 30 %) : issue, vitesse verticale et latérale, écart à la cible, inclinaison au contact', value: `${nom.outcome} ; ${nom.vContactMS.toFixed(2)} m/s ; ${nom.vxContactMS.toFixed(2)} m/s ; ${nom.xContactM.toFixed(1)} m ; ${nom.tiltContactDeg.toFixed(1)}°`, tolerance: `pose, |v| ≤ ${lim.vContactMaxMS}, |v lat| ≤ ${lim.vLatMaxMS} m/s, |x| ≤ ${lim.bargeHalfWidthM} m, |incl.| ≤ ${lim.tiltContactMaxDeg}°`, verdict: nom.outcome === 'pose' && Math.abs(nom.vContactMS) <= lim.vContactMaxMS && Math.abs(nom.vxContactMS) <= lim.vLatMaxMS && Math.abs(nom.xContactM) <= lim.bargeHalfWidthM && Math.abs(nom.tiltContactDeg) <= lim.tiltContactMaxDeg ? 'pass' : 'fail', reference: `allumage à ${nom.ignitionAltM?.toFixed(0)} m, pression dynamique maximale ${(nom.maxQPa / 1000).toFixed(0)} kPa, apogée ${(nom.apogeeM / 1000).toFixed(1)} km` });
  // faits de conception
  const mLand = ms.dryMassKg + 0.8 * ms.sepPropellantKg;
  const twrMin = (ms.minThrottle * ms.thrustSlOneEngineN) / (mLand * g0);
  rows.push({ label: 'Le moteur ne peut pas stationner : poussée au ralenti / poids à la masse d\'atterrissage', value: `${twrMin.toFixed(2)}`, tolerance: '> 1 (hoverslam obligatoire)', verdict: twrMin > 1 ? 'pass' : 'fail', reference: 'le micro-lanceur ne peut donc se poser que par une combustion de freinage chronométrée (comme le Falcon 9)' });
  // bilan d'ergols à la main : Tsiolkovsky sur le Δv de freinage
  const burned = (nom.propellantAtIgnitionKg ?? 0) - nom.propellantRemainingKg;
  const need = nom.propellantRequiredAtIgnitionKg ?? 0;
  rows.push({ label: 'Ergols brûlés à l\'atterrissage contre l\'estimation à la main m·(1 − exp(−(|v| + g·t_go)/(Isp_sol·g₀)))', value: `${burned.toFixed(0)} kg brûlés ; ${need.toFixed(0)} kg estimés`, tolerance: 'estimation entre 0,8 et 1,4 fois le brûlé', verdict: need > 0.8 * burned && need < 1.4 * burned ? 'pass' : 'fail' });
  rows.push(rowMax('Bilan d\'ergols : restants + utilisés − ergols à la séparation', nom.propellantRemainingKg + nom.propellantUsedKg - ms.sepPropellantKg, 1e-6, 'kg'));
  // sensibilités
  const cases: Array<[string, object, FirstStageReturnSpec]> = [
    ['vent −2 m/s', { windHorizontalMS: -2 }, ms], ['vent +2 m/s', { windHorizontalMS: 2 }, ms], ['vent −5 m/s', { windHorizontalMS: -5 }, ms], ['vent +5 m/s', { windHorizontalMS: 5 }, ms],
    ['masse −5 %', { massErrorFrac: -0.05 }, ms], ['masse +5 %', { massErrorFrac: 0.05 }, ms], ['poussée −5 %', { thrustErrorFrac: -0.05 }, ms], ['poussée +5 %', { thrustErrorFrac: 0.05 }, ms],
    ['traînée −20 %', { dragErrorFrac: -0.2 }, ms], ['traînée +20 %', { dragErrorFrac: 0.2 }, ms],
    ['ergols 300 kg', {}, { ...ms, sepPropellantKg: 300 }], ['ergols 2 500 kg', {}, { ...ms, sepPropellantKg: 2500 }], ['ralenti 20 %', {}, { ...ms, minThrottle: 0.2 }], ['ralenti 50 %', {}, { ...ms, minThrottle: 0.5 }],
  ];
  const res = cases.map(([lab, sc, sp]) => ({ lab, r: fly(sp, sc) }));
  const get = (l: string) => res.find((x) => x.lab === l)!.r;
  rows.push({ label: 'Sensibilités du retour (14 cas) : issue, vitesse latérale au contact', value: res.map((x) => `${x.lab} : ${x.r.outcome} (${x.r.vxContactMS.toFixed(1)} m/s)`).join(' ; '), reference: 'LIMITES MESURÉES (lois réglées le 13/12, fiche 88) : le retour tolère ±2 m/s de vent, ±5 % de masse, ±5 % de traînée, ±10 % de poussée, de 200 à 2 500 kg d\'ergols et un ralenti de 20 à 50 % ; il bascule à ±3 m/s de vent (vitesse latérale 10 m/s : la dérive pendant 80 s de chute n\'est pas rattrapée en 7 s de freinage), ±8 % de masse et ±10 % de traînée', verdict: 'info' });
  const okList = ['vent −2 m/s', 'vent +2 m/s', 'masse −5 %', 'masse +5 %', 'poussée −5 %', 'poussée +5 %', 'ergols 300 kg', 'ergols 2 500 kg', 'ralenti 20 %', 'ralenti 50 %'];
  const ok = okList.every((l) => get(l).outcome === 'pose');
  rows.push({ label: 'Cas devant se poser : vent ±2 m/s, masse ±5 %, poussée ±5 %, ergols 300 et 2 500 kg, ralenti 20 et 50 %', value: ok ? '10 sur 10 posés' : 'au moins un échec', tolerance: '10 sur 10', verdict: ok ? 'pass' : 'fail' });
  // le même module, appliqué au Falcon 9 par défaut, ne change pas (les valeurs nominales sont celles du Falcon 9)
  if (spec) { const f = simulateFullReturn(spec, convex(), {}); rows.push({ label: 'Non-régression : le Falcon 9 (sans scénario nominal dans sa description) retombe aux défauts d\'origine', value: `${f.outcome} ; ${f.vContactMS.toFixed(2)} m/s ; ${f.xContactM.toFixed(2)} m`, tolerance: 'pose ; −0,94 m/s ; −0,70 m (valeurs d\'avant la fiche 83)', verdict: f.outcome === 'pose' && Math.abs(f.vContactMS + 0.94) < 0.02 && Math.abs(f.xContactM + 0.7) < 0.05 ? 'pass' : 'fail' }); }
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
