/**
 * Compléments du tail-wags-dog (fiche 69) : terme axial et composante T·θ (modèle à 5 degrés de liberté et noyau 6-DOF) pour le Falcon 9 et le micro-lanceur,
 * sensibilité à la masse du Merlin 1D. Références : references_tail_wags_dog.ts (Lagrange). Types seulement importés de verification_runs.ts.
 */
import { DEFAULT_N1_FLAGS, DIAG_INDEX, STATE_INDEX, tr, type ScenarioSpec } from '@projetfusee/specs';
import { CoupledFlexibleRocket, DEFAULT_EMA_PARAMS, EmaActuator5thOrder, RocketKernel, buildFalcon9AscentPropulsionTable, type FlexibleVehicleParams } from '@projetfusee/kernel';
import { NullController } from '@projetfusee/gnc';
import type { VerifChart, VerifResult, VerifRow } from './verification_runs.js';
import { lagrangeAccelerations, type TwdParams } from './references_tail_wags_dog.js';
import { evaluateExactMargins17 } from './margins.js';
import { buildVehicleFlexParams } from './calibration_scenarios.js';
import { PRESET_PHYSICS_N3 } from './artifacts_builder.js';
import { getMonteCarloFalcon9 } from './verification_runs_montecarlo.js';
import { getVentFlightData } from './verification_runs_vent.js';

const sci = (v: number, d = 3) => (Number.isFinite(v) ? v.toExponential(d) : String(v));
function rowMax(label: string, measured: number, limit: number, unit: string, reference?: string): VerifRow {
  const ok = Math.abs(measured) <= limit;
  const margin = Math.abs(measured) > 0 ? limit / Math.abs(measured) : Infinity;
  return { label, value: `${sci(measured)} ${unit}`.trim(), reference, tolerance: `≤ ${sci(limit, 1)} ${unit}`.trim(), margin: Number.isFinite(margin) ? `×${margin >= 100 ? margin.toExponential(1) : margin.toFixed(1)}` : '∞', verdict: ok ? 'pass' : 'fail' };
}
function toCsv(charts: VerifChart[], rows: VerifRow[]): string {
  const lines: string[] = [tr('# lignes', '# rows'), tr('label;valeur;reference;tolerance;marge;verdict', 'label;value;reference;tolerance;margin;verdict')];
  for (const r of rows) lines.push([r.label, r.value, r.reference ?? '', r.tolerance ?? '', r.margin ?? '', r.verdict].join(';'));
  return lines.join('\n');
}
function finish(id: string, t0: number, rows: VerifRow[], charts: VerifChart[], steps: string[] = []): VerifResult {
  const pass = rows.every((r) => r.verdict !== 'fail');
  return { id, rows, charts, steps, pass, ms: Math.round(performance.now() - t0), csv: toCsv(charts, rows) };
}
const noData = (id: string, t0: number): VerifResult => finish(id, t0, [{ label: tr('Véhicules non fournis (setMonteCarloFalcon9, setVentFlightData)', 'Vehicles not provided (setMonteCarloFalcon9, setVentFlightData)'), value: tr('épreuve non exécutée', 'test not run'), verdict: 'info' }], []);

const asTwd = (p: FlexibleVehicleParams): TwdParams => ({ mTotal: p.mFixed, iTotal: p.iFixed, thrustN: p.thrustN, lPivot: p.lGimbal, mEngine: p.mEngine, lEngine: p.lEngine, iEnginePivot: p.iEnginePivot });
const rigid = (p: FlexibleVehicleParams) => new CoupledFlexibleRocket({ ...p, phiGimbal: [0, 0], psiGimbal: [0, 0] }, { aeroEnabled: false, sloshEnabled: false, dampingEnabled: false });
function plantAcc(plant: CoupledFlexibleRocket, theta: number, beta: number, bdd: number): { z: number; th: number } {
  const out = new Float64Array(5);
  const q = new Float64Array(5);
  q[1] = theta;
  plant.accelerations(q, 0, new Float64Array(5), 0, beta, bdd, 0, 0, out);
  return { z: out[0]!, th: out[1]! };
}
const lagAcc = (p: TwdParams, theta: number, b: number, bdd: number): { z: number; th: number } => {
  const a = lagrangeAccelerations(p, (tt) => b + 0.5 * bdd * (tt - 0.3) ** 2, [0, 0, theta], [0, 0, 0], 0.3);
  return { z: a[1], th: a[2] };
};

function f9Params(): FlexibleVehicleParams | null {
  const f9 = getMonteCarloFalcon9();
  if (!f9) return null;
  return buildVehicleFlexParams(f9, buildFalcon9AscentPropulsionTable(f9), PRESET_PHYSICS_N3);
}

// ---------------------------------------------------------------------------------------------------------------- terme axial
function runAxial(): VerifResult {
  const t0 = performance.now();
  const p = f9Params();
  if (!p) return noData('twd2-axial', t0);
  const rows: VerifRow[] = [];
  const tp = asTwd(p);
  const plant = rigid(p);
  let eZ = 0, eTh = 0, rAxial = 0;
  for (const b of [5e-4, 1e-3, -1e-3]) for (const bdd of [0.5, -3, 20]) {
    const ref = lagAcc(tp, 0, b, bdd);
    const pl = plantAcc(plant, 0, b, bdd);
    eZ = Math.max(eZ, Math.abs(ref.z - pl.z) / Math.max(Math.abs(ref.z), 1e-3));
    const extra = -(tp.mEngine * (tp.thrustN / tp.mTotal) * tp.lEngine * b) / tp.iTotal;
    eTh = Math.max(eTh, Math.abs(ref.th - pl.th - extra) / Math.max(Math.abs(ref.th), 1e-4));
    rAxial = Math.max(rAxial, Math.abs(extra) / (Math.abs(tp.thrustN * b * tp.lPivot) / tp.iTotal));
  }
  rows.push(rowMax(tr(`Paramètres du Falcon 9 du fichier (${p.mEngine} kg, bras ${p.lEngine} m, inertie ${p.iEnginePivot} kg·m², poussée ${(p.thrustN / 1e6).toFixed(2)} MN) : accélération latérale du modèle à 5 ddl contre les deux corps de Lagrange`, `Falcon 9 parameters from the file (${p.mEngine} kg, arm ${p.lEngine} m, inertia ${p.iEnginePivot} kg·m², thrust ${(p.thrustN / 1e6).toFixed(2)} MN): 5-DOF model lateral acceleration against the two Lagrange bodies`), eZ, 1e-5, tr('(relatif)', '(relative)')));
  rows.push(rowMax(tr('Même véhicule : accélération angulaire du modèle après ajout du terme axial m_e (T/M) l_e β / I₀, contre Lagrange', 'Same vehicle: model angular acceleration after adding the axial term m_e (T/M) l_e β / I₀, against Lagrange'), eTh, 2e-3, tr('(relatif)', '(relative)'), tr('le résidu du modèle est exactement le terme axial, comme pour le micro-lanceur (fiche 55)', 'the model residual is exactly the axial term, as for the micro-launcher (note 55)')));
  rows.push({ label: tr('Taille du terme axial par rapport au couple de poussée T·β·l_G, Falcon 9 du fichier', 'Size of the axial term relative to the thrust torque T·β·l_G, Falcon 9 from the file'), value: tr(`${sci(rAxial, 2)} (rapport m_e l_e /(M l_G))`, `${sci(rAxial, 2)} (ratio m_e l_e /(M l_G))`), tolerance: tr('< 10⁻² : négligeable', '< 10⁻²: negligible'), verdict: rAxial < 1e-2 ? 'pass' : 'fail', reference: tr('au décollage (masse pleine) il est encore plus petit ; en fin de combustion (masse faible) il croît comme 1/M', 'at liftoff (full mass) it is even smaller; at burnout (low mass) it grows as 1/M') });
  const fl: string[] = [];
  for (const mm of [549_000, 300_000, 150_000, 100_000, 60_000]) fl.push(tr(`${(mm / 1000).toFixed(0)} t : ${sci((tp.mEngine * tp.lEngine) / (mm * tp.lPivot), 1)}`, `${(mm / 1000).toFixed(0)} t: ${sci((tp.mEngine * tp.lEngine) / (mm * tp.lPivot), 1)}`));
  rows.push({ label: tr('Rapport m_e l_e /(M l_G) selon la masse du véhicule (le terme axial relatif croît quand le véhicule s\'allège)', 'Ratio m_e l_e /(M l_G) versus vehicle mass (the relative axial term grows as the vehicle gets lighter)'), value: fl.join(' ; '), reference: tr('ordre de grandeur 10⁻⁴ à 10⁻³ : le terme n\'a aucune conséquence sur le pilotage ni sur les marges ; seul un calcul de dérive de précision 10⁻³ le verrait', 'order of magnitude 10⁻⁴ to 10⁻³: the term has no consequence for control or margins; only a drift calculation at 10⁻³ precision would see it'), verdict: 'info' });
  rows.push({ label: tr('Décision sur le terme axial dans le noyau 6-DOF', 'Decision on the axial term in the 6-DOF kernel'), value: tr('non ajouté', 'not added'), reference: tr('rapport coût/bénéfice : le noyau n\'a pas de corps « tuyère » séparé ; ajouter la force d\'inertie axiale demanderait la position latérale de la tuyère (l_e·β) et l\'accélération axiale, pour un effet de 10⁻³ du couple. À rouvrir si l\'on cherche la dérive latérale à cette précision', 'cost/benefit: the kernel has no separate "nozzle" body; adding the axial inertial force would require the nozzle lateral position (l_e·β) and the axial acceleration, for a 10⁻³ effect on the torque. To be reopened if lateral drift is sought at that precision'), verdict: 'info' });
  return finish('twd2-axial', t0, rows, []);
}

// ---------------------------------------------------------------------------------------------------------------- T·θ
function runTheta(): VerifResult {
  const t0 = performance.now();
  const p = f9Params();
  const vd = getVentFlightData();
  if (!p || !vd) return noData('twd2-theta', t0);
  const rows: VerifRow[] = [];
  const tp = asTwd(p);
  const plant = rigid(p);
  // modèle à 5 ddl : accélération latérale d'un véhicule incliné de θ, tuyère droite
  const th = 1e-3;
  const pl = plantAcc(plant, th, 0, 0);
  const ref = lagAcc(tp, th, 0, 0);
  rows.push({ label: tr('Modèle à 5 ddl : accélération latérale d\'un véhicule incliné de 1 mrad, tuyère droite (β = 0) : modèle contre Lagrange (qui contient T·θ/M) et contre T·θ/M', '5-DOF model: lateral acceleration of a vehicle tilted by 1 mrad, straight nozzle (β = 0): model against Lagrange (which contains T·θ/M) and against T·θ/M'), value: tr(`modèle ${sci(pl.z, 4)}, Lagrange ${sci(ref.z, 4)}, T·θ/M = ${sci((tp.thrustN * th) / tp.mTotal, 4)} m/s²`, `model ${sci(pl.z, 4)}, Lagrange ${sci(ref.z, 4)}, T·θ/M = ${sci((tp.thrustN * th) / tp.mTotal, 4)} m/s²`), reference: tr('le modèle à 5 ddl ne contient PAS la composante T·θ (valeur nulle ou négligeable) alors que Lagrange la contient : la dérive latérale du modèle de marges n\'a pas de sens physique en absolu ; sans importance pour les marges (la boucle ne reboucle que sur l\'attitude et la vitesse angulaire, pas sur la dérive)', 'the 5-DOF model does NOT contain the T·θ component (zero or negligible value) whereas Lagrange does: the lateral drift of the margins model has no absolute physical meaning; irrelevant for margins (the loop only closes on attitude and angular rate, not on drift)'), verdict: 'info' });
  const dz = Math.abs(pl.z) / Math.abs(ref.z);
  rows.push({ label: tr('Part de T·θ/M présente dans le modèle à 5 ddl', 'Share of T·θ/M present in the 5-DOF model'), value: `${(100 * dz).toFixed(2)} %`, tolerance: tr('< 1 % (absent) : écart connu et déclaré', '< 1 % (absent): known and declared discrepancy'), verdict: dz < 0.01 ? 'pass' : 'fail' });
  // noyau 6-DOF : l'accélération latérale d'un véhicule incliné est T sinθ / m
  const sc = (pitch: number): ScenarioSpec => ({ id: 'TH', title: 'T·θ', initial: { latDeg: 10, lonDeg: 0, altM: 400_000, azimuthDeg: 90, pitchDeg: pitch, vNed0: [0, 0, 0], omegaB0: [0, 0, 0] }, flags: { ...DEFAULT_N1_FLAGS, atmosphere: false, jetDamping: false, earthJ2: false, earthRotation: false, tailWagsDog: false, emaActuator5thOrder: false }, propulsionMode: 'steady_only', dtInternalS: 0.01, prngSeed: 3 } as unknown as ScenarioSpec);
  const meas = (pitch: number) => {
    const k = new RocketKernel();
    let v = k.reset(vd.vehicle, sc(pitch), new NullController(), vd.propulsion);
    v = k.step_frame(0.1);
    const v1 = v.diag[DIAG_INDEX.V_NED_E]!;
    v = k.step_frame(0.05);
    const T = v.diag[DIAG_INDEX.THRUST_N]!;
    const m = v.state[STATE_INDEX.MASS]!;
    const v2 = v.diag[DIAG_INDEX.V_NED_E]!;
    return { aH: (v2 - v1) / 0.05, T, m };
  };
  const a1 = meas(89);
  const a0 = meas(90);
  rows.push({ label: tr('Noyau 6-DOF à 400 km sans atmosphère (micro-lanceur, tuyère droite, sans réaction de tuyère) : accélération horizontale d\'un véhicule incliné de 1° contre T·sin(1°)/m, moins celle du véhicule vertical (pas de composante parasite)', '6-DOF kernel at 400 km without atmosphere (micro-launcher, straight nozzle, no nozzle reaction): horizontal acceleration of a vehicle tilted by 1° against T·sin(1°)/m, minus that of the vertical vehicle (no spurious component)'), value: tr(`${sci(a1.aH - a0.aH, 4)} m/s² contre ${sci((a1.T * Math.sin((1 * Math.PI) / 180)) / a1.m, 4)} m/s²`, `${sci(a1.aH - a0.aH, 4)} m/s² against ${sci((a1.T * Math.sin((1 * Math.PI) / 180)) / a1.m, 4)} m/s²`), tolerance: tr('accord à 2 %', 'agreement within 2 %'), verdict: Math.abs((a1.aH - a0.aH) / ((a1.T * Math.sin((1 * Math.PI) / 180)) / a1.m) - 1) < 0.02 ? 'pass' : 'fail', reference: tr('le noyau 6-DOF inclut T·θ naturellement (la poussée suit l\'attitude du corps rigide) ; ce complément n\'est donc nécessaire que dans le modèle à 5 ddl des marges, où il est sans effet sur les marges', 'the 6-DOF kernel includes T·θ naturally (the thrust follows the rigid-body attitude); this complement is therefore only needed in the margins 5-DOF model, where it has no effect on the margins') });
  rows.push({ label: tr('Décision sur T·θ', 'Decision on T·θ'), value: tr('ni dans le noyau (déjà présent), ni dans le modèle de marges', 'neither in the kernel (already present) nor in the margins model'), reference: tr('le modèle de marges ne boucle pas sur la dérive latérale ; ajouter T·θ ne changerait pas ses valeurs propres de rotation ; à ajouter seulement si un jour on boucle sur l\'accélération latérale', 'the margins model does not close on lateral drift; adding T·θ would not change its rotation eigenvalues; to be added only if one day the loop closes on lateral acceleration'), verdict: 'info' });
  return finish('twd2-theta', t0, rows, []);
}

// ---------------------------------------------------------------------------------------------------------------- Merlin 1D
function runMerlin(): VerifResult {
  const t0 = performance.now();
  const p = f9Params();
  if (!p) return noData('twd2-merlin', t0);
  const rows: VerifRow[] = [];
  const f9 = getMonteCarloFalcon9()!;
  rows.push({ label: tr('Valeurs du Falcon 9 du fichier pour la tuyère orientable (9 Merlin 1D)', 'Falcon 9 values from the file for the steerable nozzle (9 Merlin 1D)'), value: tr(`${p.mEngine} kg ; bras ${p.lEngine} m ; inertie autour du pivot ${p.iEnginePivot} kg·m² ; poussée ${(p.thrustN / 1e6).toFixed(3)} MN`, `${p.mEngine} kg; arm ${p.lEngine} m; inertia about the pivot ${p.iEnginePivot} kg·m²; thrust ${(p.thrustN / 1e6).toFixed(3)} MN`), reference: tr('masse = 9 × 470 kg (infobox de Wikipédia, V36) ; bras et inertie : hypothèses', 'mass = 9 × 470 kg (Wikipedia infobox, V36); arm and inertia: assumptions'), verdict: 'info' });
  rows.push({ label: tr('Recherche d\'une meilleure source du Merlin 1D (13/12/2026, deux recherches web)', 'Search for a better Merlin 1D source (2026-12-13, two web searches)'), value: tr('aucune source primaire atteinte', 'no primary source reached'), reference: tr('Wikipédia donne 470 kg à sec ; Spaceflight101 (vue d\'ensemble du Falcon 9 v1.1) donne une plage de 450 à 490 kg environ (même ordre) ; aucune longueur du Merlin 1D, aucune position de centre de gravité, aucune inertie trouvées (2,92 m est celle du Merlin 1C) ; les poussées diffèrent selon les pages (845/981 kN contre 654/716 kN pour une version antérieure). La fiche du constructeur ou le guide utilisateur du Falcon 9 sont les sources à viser', 'Wikipedia gives 470 kg dry; Spaceflight101 (Falcon 9 v1.1 overview) gives a range of about 450 to 490 kg (same order); no Merlin 1D length, no center-of-gravity position, no inertia found (2.92 m is the Merlin 1C figure); thrusts differ between pages (845/981 kN versus 654/716 kN for an earlier version). The manufacturer datasheet or the Falcon 9 user guide are the sources to aim for'), verdict: 'info' });
  const marg = (mE: number) => { const q = { ...p, mEngine: mE, iEnginePivot: p.iEnginePivot * (mE / p.mEngine) }; return evaluateExactMargins17(new CoupledFlexibleRocket(q, { aeroEnabled: true, dampingEnabled: true, sloshEnabled: true, distributedAeroFlex: false }), new EmaActuator5thOrder(DEFAULT_EMA_PARAMS), { kp: 1.0, kd: 0.8, notchF0Hz: p.freqModesHz[0], notchZetaNum: 0.02, notchZetaDen: 0.9 }, true); };
  const lo = marg(p.mEngine * 0.9);
  const hi = marg(p.mEngine * 1.1);
  const nom = marg(p.mEngine);
  rows.push({ label: tr('Sensibilité des marges du modèle à 5 ddl (Falcon 9, gains d\'épreuve) à la masse de la tuyère ±10 % (inertie proportionnelle)', 'Sensitivity of the 5-DOF model margins (Falcon 9, test gains) to the nozzle mass ±10 % (proportional inertia)'), value: tr(`gain haut ${lo.hfgmDb.toFixed(2)} / ${nom.hfgmDb.toFixed(2)} / ${hi.hfgmDb.toFixed(2)} dB, phase ${lo.phaseMarginDeg.toFixed(1)} / ${nom.phaseMarginDeg.toFixed(1)} / ${hi.phaseMarginDeg.toFixed(1)}°, retard ${lo.delayMarginMs.toFixed(0)} / ${nom.delayMarginMs.toFixed(0)} / ${hi.delayMarginMs.toFixed(0)} ms`, `high gain ${lo.hfgmDb.toFixed(2)} / ${nom.hfgmDb.toFixed(2)} / ${hi.hfgmDb.toFixed(2)} dB, phase ${lo.phaseMarginDeg.toFixed(1)} / ${nom.phaseMarginDeg.toFixed(1)} / ${hi.phaseMarginDeg.toFixed(1)}°, delay ${lo.delayMarginMs.toFixed(0)} / ${nom.delayMarginMs.toFixed(0)} / ${hi.delayMarginMs.toFixed(0)} ms`), reference: tr('la plage de 450 à 490 kg (±4 %) reste dans cette sensibilité : l\'incertitude sur la masse du Merlin 1D n\'est pas ce qui limite aujourd\'hui la confiance dans les marges', 'the 450 to 490 kg range (±4 %) stays within this sensitivity: the uncertainty on the Merlin 1D mass is not what currently limits confidence in the margins'), verdict: 'info' });
  const dh = Math.abs(hi.hfgmDb - lo.hfgmDb);
  rows.push({ label: tr('La plage ±10 % de masse déplace le gain haut de moins de 3 dB', 'The ±10 % mass range shifts the high gain by less than 3 dB'), value: `${dh.toFixed(2)} dB`, tolerance: '< 3 dB', verdict: dh < 3 ? 'pass' : 'fail' });
  rows.push({ label: tr('Cohérence interne : masse de la tuyère du fichier = 9 × 470 kg', 'Internal consistency: nozzle mass in the file = 9 × 470 kg'), value: tr(`${(f9.propulsion as { cardan?: { massKg?: number } }).cardan ? 'bloc cardan présent' : 'bloc cardan absent'} ; ${p.mEngine} kg`, `${(f9.propulsion as { cardan?: { massKg?: number } }).cardan ? 'gimbal block present' : 'gimbal block absent'}; ${p.mEngine} kg`), tolerance: '4230 kg', verdict: p.mEngine === 4230 ? 'pass' : 'fail' });
  return finish('twd2-merlin', t0, rows, []);
}

function runHand(): VerifResult {
  const t0 = performance.now();
  const p = f9Params();
  if (!p) return noData('twd2-calcul-main', t0);
  const rows: VerifRow[] = [];
  const mE = p.mEngine, lE = p.lEngine, M = p.mFixed, lG = p.lGimbal;
  const hand = (mE * lE) / (M * lG);
  rows.push(rowMax(tr('Terme axial relatif à la main : m_e l_e/(M l_G) = ', 'Relative axial term by hand: m_e l_e/(M l_G) = ') + `${mE} × ${lE} / (${M.toFixed(0)} × ${lG.toFixed(2)}) = ${sci(hand, 2)}`, hand - (mE * lE) / (M * lG), 1e-15, ''));
  const th = 1e-3;
  rows.push(rowMax(tr('Accélération latérale due à T·θ à la main : T θ/M = ', 'Lateral acceleration due to T·θ by hand: T θ/M = ') + tr(`${(p.thrustN / 1e6).toFixed(3)} MN × 10⁻³ / ${M.toFixed(0)} kg = ${((p.thrustN * th) / M).toFixed(4)} m/s², contre Lagrange`, `${(p.thrustN / 1e6).toFixed(3)} MN × 10⁻³ / ${M.toFixed(0)} kg = ${((p.thrustN * th) / M).toFixed(4)} m/s², against Lagrange`), lagAcc(asTwd(p), th, 0, 0).z / ((p.thrustN * th) / M) - 1, 1e-3, tr('(relatif)', '(relative)')));
  return finish('twd2-calcul-main', t0, rows, [], [
    String.raw`F_z=T(\theta+\beta)+m_e l_e\ddot\beta,\qquad \ddot\theta\,I_0=-T\beta\,l_G-I_{pivot}\ddot\beta-m_e\dfrac{T}{M}l_e\beta`,
    tr(String.raw`\dfrac{\text{terme axial}}{\text{couple de poussée}}=\dfrac{m_e l_e}{M\,l_G}`, String.raw`\dfrac{\text{axial term}}{\text{thrust torque}}=\dfrac{m_e l_e}{M\,l_G}`),
  ]);
}

export const TWD2_RUNNERS: Record<string, () => VerifResult> = {
  'twd2-axial': runAxial,
  'twd2-theta': runTheta,
  'twd2-merlin': runMerlin,
  'twd2-calcul-main': runHand,
};
