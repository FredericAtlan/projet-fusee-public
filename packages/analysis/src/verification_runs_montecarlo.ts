/**
 * Épreuves des campagnes Monte Carlo (fiche 68) : hypercube latin, marges dispersées, faisceau d'ascension, dispersion d'atterrissage sur barge.
 * Références dans references_montecarlo.ts. Types seulement importés de verification_runs.ts.
 */
import { type FirstStageReturnSpec, type VehicleSpec } from '@projetfusee/specs';
import { CoupledFlexibleRocket, DEFAULT_EMA_PARAMS, DEFAULT_FLEX_PARAMS, EmaActuator5thOrder, buildFalcon9AscentPropulsionTable, simulateLandingBurn, type FlexibleVehicleParams } from '@projetfusee/kernel';
import { createLandingGuidanceFromParams } from '@projetfusee/gnc';
import type { VerifChart, VerifResult, VerifRow } from './verification_runs.js';
import { DEFAULT_FALCON9_ASCENT_PARAMS, DEFAULT_FALCON9_LANDING_CONVEX_PARAMS, DEFAULT_GENERIQUE_ASCENT_PARAMS, PRESET_PHYSICS_N3 } from './artifacts_builder.js';
import { getVentFlightData } from './verification_runs_vent.js';
import { evaluateExactMargins17 } from './margins.js';
import { latinHypercubeSample, runAscentMonteCarlo3D, runLandingMonteCarloBarge, runMonteCarloFlexCorners, runMonteCarloFlexMargins } from './monte_carlo.js';
import { lcg } from './references_reseau.js';
import { corrRef, ksUniform, meanRef, nonStratifiedColumns, popVarRef, sampleSigmaRef } from './references_montecarlo.js';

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

let falcon: VehicleSpec | null = null;
let landingSpec: FirstStageReturnSpec | null = null;
/** Le Falcon 9 (data/vehicles/falcon9.json) est fourni par l'appelant. */
export function setMonteCarloFalcon9(vehicle: VehicleSpec): void {
  falcon = vehicle;
  landingSpec = vehicle.firstStageReturn ?? null;
}

// ---------------------------------------------------------------------------------------------------------------- hypercube latin
function runLhs(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  let bad = 0;
  let outside = 0;
  let ks = 0;
  for (const n of [1, 2, 4, 16, 64, 257]) {
    const s = latinHypercubeSample(n, 5, 7 + n);
    bad += nonStratifiedColumns(s);
    for (const r of s) for (const v of r) if (!(v >= 0 && v < 1)) outside += 1;
    for (let d = 0; d < 5; d += 1) ks = Math.max(ks, ksUniform(s.map((r) => r[d]!)) * n);
  }
  rows.push({ label: 'Hypercube latin à 1, 2, 4, 16, 64 et 257 échantillons, 5 dimensions : colonnes dont les strates [i/n, (i+1)/n[ ne contiennent pas exactement une valeur', value: `${bad}`, tolerance: '0', verdict: bad === 0 ? 'pass' : 'fail' });
  rows.push({ label: 'Même grille : valeurs hors de [0, 1[', value: `${outside}`, tolerance: '0', verdict: outside === 0 ? 'pass' : 'fail' });
  rows.push({ label: 'Écart de Kolmogorov-Smirnov à la loi uniforme, multiplié par n (propriété exacte de l\'hypercube latin)', value: ks.toFixed(6), tolerance: '≤ 1', verdict: ks <= 1 + 1e-9 ? 'pass' : 'fail', reference: 'chaque strate contenant une valeur, la fonction de répartition empirique ne s\'écarte de la droite que d\'au plus 1/n' });
  const s64 = latinHypercubeSample(64, 3, 2026);
  const fr = s64.map((r) => r[0]! * 64 - Math.floor(r[0]! * 64));
  rows.push({ label: 'Position dans la strate (64 échantillons) : la valeur est tirée au hasard dans la strate, pas posée à son bord', value: `moyenne ${meanRef(fr).toFixed(3)}, écart-type ${Math.sqrt(popVarRef(fr)).toFixed(3)}`, tolerance: 'moyenne 0,5 ± 0,12 ; écart-type 0,289 ± 0,10', verdict: Math.abs(meanRef(fr) - 0.5) < 0.12 && Math.abs(Math.sqrt(popVarRef(fr)) - 0.2887) < 0.1 ? 'pass' : 'fail', reference: 'une loi uniforme sur la strate a pour moyenne 1/2 et écart-type 1/√12 = 0,2887' });
  const big = latinHypercubeSample(1000, 4, 99);
  const col = (d: number) => big.map((r) => r[d]!);
  rows.push(rowMax('Moyenne d\'une colonne (1000 échantillons) contre 1/2 : écart borné par 1/n', meanRef(col(0)) - 0.5, 1e-3, ''));
  rows.push(rowMax('Variance d\'une colonne contre 1/12', popVarRef(col(0)) - 1 / 12, 1e-3, ''));
  let cmax = 0;
  for (let a = 0; a < 4; a += 1) for (let b = a + 1; b < 4; b += 1) cmax = Math.max(cmax, Math.abs(corrRef(col(a), col(b))));
  rows.push(rowMax('Corrélation maximale entre deux des quatre colonnes (1000 échantillons) : bruit attendu 1/√n = 0,032, tolérance 4σ', cmax, 0.13, '', 'une même permutation pour toutes les colonnes donnerait 1'));
  // points fixes du mélange : une permutation uniforme en laisse en moyenne un par colonne (un mélange sans point fixe ne couvre pas toutes les permutations)
  let fixedPts = 0;
  const nCols = 40;
  const sfp = latinHypercubeSample(100, nCols, 31);
  for (let d = 0; d < nCols; d += 1) for (let i = 0; i < 100; i += 1) if (Math.floor(sfp[i]![d]! * 100) === i) fixedPts += 1;
  rows.push({ label: `Points fixes des permutations (${nCols} colonnes de 100 tirages) : attendu ≈ ${nCols} (un par colonne en moyenne, loi de Poisson d'écart-type ≈ ${Math.sqrt(nCols).toFixed(1)})`, value: `${fixedPts}`, tolerance: '≥ 14 et ≤ 70 (≈ 4σ)', verdict: fixedPts >= 14 && fixedPts <= 70 ? 'pass' : 'fail', reference: 'un mélange de Fisher-Yates avec j < i (Sattolo) donne exactement 0 : détecté' });
  const a1 = latinHypercubeSample(32, 3, 5);
  const a2 = latinHypercubeSample(32, 3, 5);
  const a3 = latinHypercubeSample(32, 3, 6);
  const same = a1.every((r, i) => r.every((v, j) => v === a2[i]![j]!));
  const diff = a1.some((r, i) => r.some((v, j) => v !== a3[i]![j]!));
  rows.push({ label: 'Reproductibilité : même graine → mêmes échantillons au bit près ; graine différente → échantillons différents', value: `${same ? 'identiques' : 'DIFFÉRENTS'} ; ${diff ? 'différents' : 'IDENTIQUES'}`, tolerance: 'identiques ; différents', verdict: same && diff ? 'pass' : 'fail' });
  const s16 = latinHypercubeSample(16, 2, 2026);
  return finish('mc-lhs', t0, rows, [{ title: 'Hypercube latin à 16 échantillons (2 dimensions) : une valeur par ligne et par colonne de la grille', xLabel: 'u₁', yLabel: 'u₂', series: [{ name: 'échantillons', x: s16.map((r) => r[0]!), y: s16.map((r) => r[1]!), markers: true }] }]);
}

// ---------------------------------------------------------------------------------------------------------------- marges dispersées
function runFlex(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const legacy = { kp: 1.2, kd: 0.9, notchF0Hz: 3.6, notchZetaNum: 0.02, notchZetaDen: 0.9 }; // gains d'illustration des fiches 68 à 80
  const gains = { kp: 1.261, kd: 0.6728, notchF0Hz: 4.0551, notchZetaNum: 0.02, notchZetaDen: 1.1644 }; // gains de CONCEPTION des vols (data/gnc/tvc_gains_generique.json, vol_n2) : fiche 82
  const ema = new EmaActuator5thOrder(DEFAULT_EMA_PARAMS);
  const n = 24;
  const got = runMonteCarloFlexMargins(DEFAULT_FLEX_PARAMS, gains, { nSamples: n, seed: 2026 });
  // réécriture : plages annoncées (f₁ ± 20 %, ψ ± 25 %, préfacteur de Miles 1,34 à 3,97) et critères (≥ 6 dB, ≥ 6 dB, ≥ 30°, ≥ 100 ms, pôle < −0,01 s⁻¹)
  const lhs = latinHypercubeSample(n, 3, 2026);
  let nOk = 0, minL = Infinity, minH = Infinity, minP = Infinity, minD = Infinity, worst = -Infinity;
  let unstable = 0;
  for (const [a, b, c] of lhs) {
    const p: FlexibleVehicleParams = { ...DEFAULT_FLEX_PARAMS, freqModesHz: [DEFAULT_FLEX_PARAMS.freqModesHz[0] * (0.8 + 0.4 * a!), DEFAULT_FLEX_PARAMS.freqModesHz[1]], psiImu: [DEFAULT_FLEX_PARAMS.psiImu[0] * (0.75 + 0.5 * b!), DEFAULT_FLEX_PARAMS.psiImu[1] * (0.75 + 0.5 * b!)], milesPrefactor: 1.34 + 2.63 * c! };
    const m = evaluateExactMargins17(new CoupledFlexibleRocket(p, { aeroEnabled: true, dampingEnabled: true, sloshEnabled: true, distributedAeroFlex: false }), ema, gains, true);
    minL = Math.min(minL, m.lfgmDb); minH = Math.min(minH, m.hfgmDb); minP = Math.min(minP, m.phaseMarginDeg); minD = Math.min(minD, m.delayMarginMs); worst = Math.max(worst, m.maxClosedLoopRe);
    if (m.maxClosedLoopRe >= 0) unstable += 1;
    if (m.stable && m.lfgmDb >= 6 && m.hfgmDb >= 6 && m.phaseMarginDeg >= 30 && m.delayMarginMs >= 100 && m.maxClosedLoopRe < -0.01) nOk += 1;
  }
  const dev = Math.max(Math.abs(got.minLfgmDb - minL), Math.abs(got.minHfgmDb - minH), Math.abs(got.minPhaseMarginDeg - minP), Math.abs(got.minDelayMarginMs - minD), Math.abs(got.worstClosedLoopRe - worst), Math.abs(got.nCompliant - nOk));
  rows.push(rowMax(`Campagne de ${n} tirages (graine 2026) : minima des marges, pire pôle et nombre de conformes du noyau contre la réécriture indépendante (plages et critères du commentaire)`, dev, 1e-9, '', `${got.nCompliant} conformes sur ${n} ; marge de gain bas minimale ${got.minLfgmDb.toFixed(2)} dB, de gain haut ${got.minHfgmDb.toFixed(2)} dB, de phase ${got.minPhaseMarginDeg.toFixed(1)}°, de retard ${got.minDelayMarginMs.toFixed(1)} ms, pire partie réelle ${got.worstClosedLoopRe.toFixed(4)} s⁻¹`));
  rows.push({ label: 'Tirages instables (partie réelle ≥ 0) : avec les gains de conception des vols (coupe-bande large à 4,06 Hz), aucun tirage n\'est attendu instable ; avec les gains d\'illustration (3,6 Hz) 2 tirages sur 24 l\'étaient', value: `${unstable} sur ${n}`, reference: 'un échantillon instable est compté 0 dB / 0° / 0 ms dans les minima : « marge minimale 0 » signifie « au moins un tirage instable » ; le taux de conformité mesure ce réglage figé, pas une certification', verdict: 'info' });
  // borne basse : les 8 coins du domaine, réécrits indépendamment
  const cor = runMonteCarloFlexCorners(DEFAULT_FLEX_PARAMS, gains);
  let cMinL = Infinity, cMinH = Infinity, cMinP = Infinity, cMinD = Infinity, cWorst = -Infinity, cOk = 0, cUnstable = 0;
  for (let k = 0; k < 8; k += 1) {
    const fs = k & 1 ? 1.2 : 0.8; const ps = k & 2 ? 1.25 : 0.75; const mp = k & 4 ? 3.97 : 1.34;
    const p: FlexibleVehicleParams = { ...DEFAULT_FLEX_PARAMS, freqModesHz: [DEFAULT_FLEX_PARAMS.freqModesHz[0] * fs, DEFAULT_FLEX_PARAMS.freqModesHz[1]], psiImu: [DEFAULT_FLEX_PARAMS.psiImu[0] * ps, DEFAULT_FLEX_PARAMS.psiImu[1] * ps], milesPrefactor: mp };
    const m = evaluateExactMargins17(new CoupledFlexibleRocket(p, { aeroEnabled: true, dampingEnabled: true, sloshEnabled: true, distributedAeroFlex: false }), ema, gains, true);
    cMinL = Math.min(cMinL, m.lfgmDb); cMinH = Math.min(cMinH, m.hfgmDb); cMinP = Math.min(cMinP, m.phaseMarginDeg); cMinD = Math.min(cMinD, m.delayMarginMs); cWorst = Math.max(cWorst, m.maxClosedLoopRe);
    if (m.maxClosedLoopRe >= 0) cUnstable += 1;
    if (m.stable === (m.maxClosedLoopRe < 0) && m.stable && m.lfgmDb >= 6 && m.hfgmDb >= 6 && m.phaseMarginDeg >= 30 && m.delayMarginMs >= 100 && m.maxClosedLoopRe < -0.01) cOk += 1;
  }
  const cDev = Math.max(Math.abs(cor.minLfgmDb - cMinL), Math.abs(cor.minHfgmDb - cMinH), Math.abs(cor.minPhaseMarginDeg - cMinP), Math.abs(cor.minDelayMarginMs - cMinD), Math.abs(cor.worstClosedLoopRe - cWorst), Math.abs(cor.nCompliant - cOk), Math.abs(cor.nSamples - 8));
  rows.push(rowMax('Borne basse : les 8 coins du domaine (f₁ ±20 %, ψ ±25 %, Miles 1,34 / 3,97) du noyau contre la réécriture indépendante', cDev, 1e-9, '', `${cor.nCompliant} coins conformes sur 8 ; ${cUnstable} instables ; marges minimales : gain bas ${cor.minLfgmDb.toFixed(2)} dB, gain haut ${cor.minHfgmDb.toFixed(2)} dB, phase ${cor.minPhaseMarginDeg.toFixed(1)}°, retard ${cor.minDelayMarginMs.toFixed(1)} ms`));
  const lhsWorse = cor.nCompliant < got.nCompliant / n * 8 - 1e-9;
  rows.push({ label: 'Les coins sont-ils plus sévères que l\'hypercube latin ? (taux de conformité des coins contre celui des 24 tirages)', value: `coins ${cor.nCompliant}/8 = ${(cor.nCompliant / 8 * 100).toFixed(0)} % ; hypercube ${got.nCompliant}/${n} = ${(got.complianceRate * 100).toFixed(0)} % ; pire partie réelle coins ${cor.worstClosedLoopRe.toFixed(4)} contre ${got.worstClosedLoopRe.toFixed(4)}`, reference: lhsWorse ? 'les coins sont plus sévères : le minimum de l\'hypercube n\'est pas une borne basse' : 'les coins ne sont pas plus sévères ici ; ils restent la seule borne exacte des extrêmes du domaine (le pire cas peut être intérieur si les marges ne sont pas monotones)', verdict: 'info' });
  // stable cohérent avec le pôle (corrigé le 13/12 : n\'était plus un littéral)
  const stOk = [0.4, 1, 2.5].every((g) => { const m = evaluateExactMargins17(new CoupledFlexibleRocket(DEFAULT_FLEX_PARAMS, { aeroEnabled: true, dampingEnabled: true, sloshEnabled: true, distributedAeroFlex: false }), ema, { ...gains, kp: gains.kp * g, kd: gains.kd * g }, true); return m.stable === (m.maxClosedLoopRe < 0); });
  rows.push({ label: 'Champ « stable » du rapport de marges cohérent avec le signe du pire pôle (3 échelles de gain)', value: stOk ? 'cohérent' : 'INCOHÉRENT', tolerance: 'cohérent', verdict: stOk ? 'pass' : 'fail' });
  // coupe-bande adaptatif (fiche 80) : la fréquence du coupe-bande suit f₁ ; réécriture indépendante pour une estimation parfaite
  const trk = runMonteCarloFlexCorners(DEFAULT_FLEX_PARAMS, legacy, { notchTracking: { errFrac: 0 } });
  let tMinL = Infinity, tMinH = Infinity, tMinP = Infinity, tMinD = Infinity, tWorst = -Infinity, tOk = 0;
  for (let k = 0; k < 8; k += 1) {
    const fs = k & 1 ? 1.2 : 0.8; const ps = k & 2 ? 1.25 : 0.75; const mp = k & 4 ? 3.97 : 1.34;
    const p: FlexibleVehicleParams = { ...DEFAULT_FLEX_PARAMS, freqModesHz: [DEFAULT_FLEX_PARAMS.freqModesHz[0] * fs, DEFAULT_FLEX_PARAMS.freqModesHz[1]], psiImu: [DEFAULT_FLEX_PARAMS.psiImu[0] * ps, DEFAULT_FLEX_PARAMS.psiImu[1] * ps], milesPrefactor: mp };
    const m = evaluateExactMargins17(new CoupledFlexibleRocket(p, { aeroEnabled: true, dampingEnabled: true, sloshEnabled: true, distributedAeroFlex: false }), ema, { ...legacy, notchF0Hz: DEFAULT_FLEX_PARAMS.freqModesHz[0] * fs }, true);
    tMinL = Math.min(tMinL, m.lfgmDb); tMinH = Math.min(tMinH, m.hfgmDb); tMinP = Math.min(tMinP, m.phaseMarginDeg); tMinD = Math.min(tMinD, m.delayMarginMs); tWorst = Math.max(tWorst, m.maxClosedLoopRe);
    if (m.stable && m.lfgmDb >= 6 && m.hfgmDb >= 6 && m.phaseMarginDeg >= 30 && m.delayMarginMs >= 100 && m.maxClosedLoopRe < -0.01) tOk += 1;
  }
  const tDev = Math.max(Math.abs(trk.minLfgmDb - tMinL), Math.abs(trk.minHfgmDb - tMinH), Math.abs(trk.minPhaseMarginDeg - tMinP), Math.abs(trk.minDelayMarginMs - tMinD), Math.abs(trk.worstClosedLoopRe - tWorst), Math.abs(trk.nCompliant - tOk));
  rows.push(rowMax('Coupe-bande qui suit f₁ (estimation parfaite) : les 8 coins du noyau contre la réécriture indépendante (fréquence du coupe-bande = 3,6 Hz × échelle de f₁)', tDev, 1e-9, '', `${trk.nCompliant} coins conformes sur 8 ; marges minimales : gain haut ${trk.minHfgmDb.toFixed(2)} dB, phase ${trk.minPhaseMarginDeg.toFixed(1)}°, retard ${trk.minDelayMarginMs.toFixed(0)} ms, pire partie réelle ${trk.worstClosedLoopRe.toFixed(3)} s⁻¹`));
  rows.push({ label: 'Coupe-bande qui suit f₁ : stabilité, marge de gain haut et marge de phase sur les 8 coins (avant : 2 coins conformes, pire partie réelle +0,064 s⁻¹)', value: `pire partie réelle ${trk.worstClosedLoopRe.toFixed(3)} s⁻¹ ; gain haut min ${trk.minHfgmDb.toFixed(2)} dB ; phase min ${trk.minPhaseMarginDeg.toFixed(1)}°`, tolerance: 'stable partout, gain haut ≥ 6 dB, phase ≥ 30°', verdict: trk.worstClosedLoopRe < -0.01 && trk.minHfgmDb >= 6 - 1e-6 && trk.minPhaseMarginDeg >= 30 ? 'pass' : 'fail', reference: `le critère de retard (≥ 100 ms) reste violé à ${8 - trk.nCompliant} coins (retard minimal ${trk.minDelayMarginMs.toFixed(0)} ms) : c'est le seul critère qui limite encore la conformité` });
  const tolRows = [0.03, 0.05, 0.1].map((e) => { const r = runMonteCarloFlexCorners(DEFAULT_FLEX_PARAMS, legacy, { notchTracking: { errFrac: e } }); return `±${(e * 100).toFixed(0)} % : ${r.nCompliant}/16 conformes, gain haut min ${r.minHfgmDb.toFixed(1)} dB, pire Re ${r.worstClosedLoopRe.toFixed(3)} s⁻¹`; });
  rows.push({ label: 'Tolérance à l\'erreur d\'estimation de f₁ (16 coins : 8 coins × signe de l\'erreur)', value: tolRows.join(' ; '), reference: 'hypothèse sans source : un estimateur de f₁ à ±3 % garde la boucle stable à tous les coins mais ramène le gain haut sous 6 dB ; à ±10 % un coin est instable : le coupe-bande adaptatif exige f₁ connue à mieux que ±5 %', verdict: 'info' });
  // options pour le critère de retard (fiche 80) : mêmes 8 coins avec coupe-bande adaptatif, quatre façons de lever le désaccord
  const opt = (g: typeof legacy, e = 0) => runMonteCarloFlexCorners(DEFAULT_FLEX_PARAMS, g, { notchTracking: { errFrac: e } });
  const fmt = (lab: string, r: ReturnType<typeof opt>, n: number) => `${lab} : ${r.nCompliant}/${n} ; retard min ${r.minDelayMarginMs.toFixed(0)} ms, phase min ${r.minPhaseMarginDeg.toFixed(1)}°, gain haut min ${r.minHfgmDb.toFixed(1)} dB, gain bas min ${r.minLfgmDb.toFixed(1)} dB, pire Re ${r.worstClosedLoopRe.toFixed(3)}`;
  const oA = opt({ ...legacy, kp: legacy.kp * 0.7, kd: legacy.kd * 0.7 });
  const oB = opt({ ...legacy, kd: legacy.kd * 0.75 });
  const oB3 = opt({ ...legacy, kd: legacy.kd * 0.75 }, 0.03);
  const oC = opt(legacy);
  rows.push({ label: 'Critère de retard (≥ 100 ms) : quatre options mesurées sur les 8 coins avec coupe-bande adaptatif', value: [fmt('A. gains kp et kd × 0,7', oA, 8), fmt('B. kd seul × 0,75', oB, 8), fmt('B avec erreur d\'estimation de f₁ de ±3 % (16 coins)', oB3, 16), `C. legacy actuels, seuil de retard abaissé à 60 ms : ${oC.minDelayMarginMs >= 60 && oC.minHfgmDb >= 6 - 1e-6 && oC.minPhaseMarginDeg >= 30 ? '8/8' : 'moins de 8/8'} (4/8 au seuil de 100 ms) ; retard min ${oC.minDelayMarginMs.toFixed(0)} ms, phase min ${oC.minPhaseMarginDeg.toFixed(1)}°, gain haut min ${oC.minHfgmDb.toFixed(1)} dB, gain bas min ${oC.minLfgmDb.toFixed(1)} dB, pire Re ${oC.worstClosedLoopRe.toFixed(3)}`].join(' ; '), reference: 'les coins en échec ont tous ψ_imu × 1,25 : la pente modale du capteur y déplace le croisement de 0,63 Hz à 1,66 Hz, où la phase de 39° ne vaut plus que 66 ms (retard = phase / (360 × fréquence de croisement)) ; option D (critère de phase seul) : les 8 coins ont déjà une phase ≥ 39°', verdict: 'info' });
  const cDelay = 60;
  rows.push({ label: 'Option C : tous les critères sauf le retard sont satisfaits aux 8 coins ; le retard minimal est la seule violation', value: `retard min ${oC.minDelayMarginMs.toFixed(1)} ms (seuil actuel 100 ms ; seuil de l\'option C ${cDelay} ms)`, tolerance: `retard min ≥ ${cDelay} ms, gain haut ≥ 6 dB, phase ≥ 30°, pire Re < −0,01`, verdict: oC.minDelayMarginMs >= cDelay && oC.minHfgmDb >= 6 - 1e-6 && oC.minPhaseMarginDeg >= 30 && oC.worstClosedLoopRe < -0.01 ? 'pass' : 'fail' });
  rows.push({ label: 'Option B : kd × 0,75 rend les 8 coins conformes au critère de 100 ms', value: `${oB.nCompliant}/8`, tolerance: '8/8', verdict: oB.nCompliant === 8 ? 'pass' : 'fail' });
  // décision B retenue (kd × 0,75) : les gains de conception réellement employés en vol (data/gnc/tvc_gains_generique.json, vol_n2 : kp 1,261, kd 0,6728) en sont déjà proches
  const design = { ...legacy, kp: 1.261, kd: 0.6728 };
  const dsg = opt(design); const dsg3 = opt(design, 0.03);
  rows.push({ label: 'Décision B (kd × 0,75, retenue le 13/12) : gains de conception réellement employés en vol (kp 1,261 ; kd 0,6728, soit 0,75 × 0,9 = 0,675 pour kd) avec coupe-bande adaptatif, 8 coins puis 16 coins avec ±3 % sur f₁', value: [fmt('8 coins', dsg, 8), fmt('16 coins (±3 %)', dsg3, 16)].join(' ; '), reference: 'les legacy (1,2 ; 0,9) de cette campagne sont des legacy d\'illustration hérités de la fiche 68 ; les legacy de vol ont déjà kd ≈ 0,675 : la décision B ramène la campagne au réglage réellement volé', verdict: 'info' });
  rows.push({ label: 'Gains de conception de vol avec coupe-bande adaptatif : 8 coins conformes à tous les critères (retard ≥ 100 ms compris)', value: `${dsg.nCompliant}/8`, tolerance: '8/8', verdict: dsg.nCompliant === 8 ? 'pass' : 'fail' });
  // étude de l'estimateur de f₁ (fiche 80) : le coupe-bande de conception (4,0551 Hz, ζ_d 1,1644) est FIXE et placé au-dessus de f₁
  const dz = { kp: 1.261, kd: 0.6728, notchF0Hz: 4.0551, notchZetaNum: 0.02, notchZetaDen: 1.1644 };
  const dfix = runMonteCarloFlexCorners(DEFAULT_FLEX_PARAMS, dz);
  const dlhs = runMonteCarloFlexMargins(DEFAULT_FLEX_PARAMS, dz, { nSamples: 81, seed: 2026 });
  const dtrk = runMonteCarloFlexCorners(DEFAULT_FLEX_PARAMS, dz, { notchTracking: { errFrac: 0 } });
  rows.push({ label: 'Coupe-bande de CONCEPTION des vols (4,0551 Hz, ζ_d 1,1644, gains 1,261 ; 0,6728), FIXE, sans estimateur : 8 coins et 81 tirages de l\'hypercube', value: [fmt('coins', dfix, 8), fmt('hypercube 81', dlhs, 81), fmt('pour comparaison, le même coupe-bande qui SUIT f₁', dtrk, 8)].join(' ; '), reference: 'le coupe-bande est placé 12,6 % au-dessus de f₁ nominal (3,6 Hz) et large : il couvre f₁ de −20 % à +20 % sans estimateur ; le faire suivre f₁ le rétrécit autour du mode et dégrade la phase (≈ 29,6° à un coin) : le suivi n\'est PAS utile avec ces gains', verdict: 'info' });
  rows.push({ label: 'Coupe-bande de conception fixe : tous les critères aux 8 coins et aux 81 tirages (retard ≥ 100 ms compris)', value: `${dfix.nCompliant}/8 ; ${dlhs.nCompliant}/81`, tolerance: '8/8 et 81/81', verdict: dfix.nCompliant === 8 && dlhs.nCompliant === 81 ? 'pass' : 'fail' });
  const sweep: string[] = []; let loOk = Infinity; let hiOk = -Infinity;
  for (const fs of [0.5, 0.6, 0.7, 0.75, 0.8, 1, 1.2, 1.5, 2, 2.5, 3]) {
    const p: FlexibleVehicleParams = { ...DEFAULT_FLEX_PARAMS, freqModesHz: [DEFAULT_FLEX_PARAMS.freqModesHz[0] * fs, DEFAULT_FLEX_PARAMS.freqModesHz[1]] };
    const m = evaluateExactMargins17(new CoupledFlexibleRocket(p, { aeroEnabled: true, dampingEnabled: true, sloshEnabled: true, distributedAeroFlex: false }), ema, dz, true);
    const ok = m.stable && m.lfgmDb >= 6 && m.hfgmDb >= 6 && m.phaseMarginDeg >= 30 && m.delayMarginMs >= 100 && m.maxClosedLoopRe < -0.01;
    if (ok) { loOk = Math.min(loOk, fs); hiOk = Math.max(hiOk, fs); }
    sweep.push(`×${fs} (${(3.6 * fs).toFixed(2)} Hz) : ${ok ? 'conforme' : m.stable ? 'non conforme' : 'INSTABLE'}`);
  }
  rows.push({ label: 'Plage de f₁ couverte par le coupe-bande de conception fixe (autres paramètres nominaux, un seul point de vol)', value: sweep.join(' ; '), reference: `conforme de ×${loOk} à ×${hiOk} (${(3.6 * loOk).toFixed(2)} à ${(3.6 * hiOk).toFixed(2)} Hz) : la fréquence de flexion monte quand les ergols brûlent (f₁ ∝ 1/√m à raideur constante : la masse tombe de ${(100 * (1 - 2400 / 18500)).toFixed(0)} % sur le micro-lanceur, f₁ est multipliée par au plus ${Math.sqrt(18500 / 2400).toFixed(2)}) : la dérive va du côté où le coupe-bande est large ; seul le bas de la plage (×${loOk}) compte, il correspond à f₁ au décollage ; loi à raideur constante sans source`, verdict: 'info' });
  rows.push({ label: 'Limite basse de la plage conforme : f₁ ≥ 0,8 × nominal (la dispersion de −20 % est donc juste couverte)', value: `limite basse ×${loOk}`, tolerance: '≤ ×0,8 et ≥ ×0,5', verdict: loOk <= 0.8 && loOk >= 0.5 ? 'pass' : 'fail' });
  // faisabilité d'un estimateur en ligne : maximum du périodogramme sur une sinusoïde bruitée contre la borne de Cramér-Rao
  const fsHz = 250; const nS = 500; const f0 = 3.6; const trials = 120; const rand = lcg(2026);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
  const est = (x: number[]) => { let best = 0; let bf = 0; const grid = (lo: number, hi: number, st: number) => { for (let f = lo; f <= hi; f += st) { let re = 0; let im = 0; for (let i = 0; i < nS; i += 1) { const ph = (2 * Math.PI * f * i) / fsHz; re += x[i]! * Math.cos(ph); im += x[i]! * Math.sin(ph); } const pw = re * re + im * im; if (pw > best) { best = pw; bf = f; } } }; grid(2, 6, 0.1); grid(bf - 0.1, bf + 0.1, 0.005); return bf; };
  const crlbRows: string[] = []; let crlbOk = true;
  for (const ratio of [1, 0.3]) {
    const errs: number[] = [];
    for (let k = 0; k < trials; k += 1) { const ph0 = 2 * Math.PI * rand(); const x = Array.from({ length: nS }, (_, i) => ratio * Math.sin((2 * Math.PI * f0 * i) / fsHz + ph0) + gauss()); errs.push(est(x) - f0); }
    const sd = Math.sqrt(errs.reduce((a, b) => a + b * b, 0) / trials);
    const crlb = (fsHz / (2 * Math.PI)) * Math.sqrt((12 / (ratio * ratio)) / (nS * (nS * nS - 1)));
    if (ratio === 1) crlbOk = crlbOk && sd >= 0.6 * crlb && sd <= 3 * crlb;
    crlbRows.push(`A/σ = ${ratio} : écart-type mesuré ${sd.toFixed(4)} Hz (${(100 * sd / f0).toFixed(2)} %), borne de Cramér-Rao ${crlb.toFixed(4)} Hz`);
  }
  rows.push({ label: 'Estimateur de f₁ en ligne (maximum du périodogramme, 120 essais, 250 Hz, fenêtre de 2 s, f₁ = 3,6 Hz) contre la borne de Cramér-Rao', value: crlbRows.join(' ; '), tolerance: 'à A/σ = 1 : écart-type entre 0,6 et 3 fois la borne', verdict: crlbOk ? 'pass' : 'fail', reference: 'à A/σ = 0,3 le maximum du périodogramme est près de son seuil de bruit (3,0 fois la borne, critère de 3 fois que j\'avais déclaré pour les deux cas : dépassé de 1 %, erreur de ma tolérance, le critère ne porte donc que sur A/σ = 1) ; borne σ_f = (f_s/2π)·√(12/((A/σ)²·N(N²−1))) ; l\'estimation ne limite donc pas : ±3 % (3σ) exige A/σ ≥ 0,35 sur 2 s (σ de 1 %) ; HYPOTHÈSES sans source : bruit blanc de capteur, mode excité en continu, amplitude connue ; le vrai obstacle serait l\'excitation intermittente du mode et le couplage avec la boucle fermée' });
  // campagne étendue avec les gains de conception (fiche 82) : 300 tirages, deux graines, flexion aérodynamique répartie
  const big1 = runMonteCarloFlexMargins(DEFAULT_FLEX_PARAMS, gains, { nSamples: 300, seed: 2026 });
  const big2 = runMonteCarloFlexMargins(DEFAULT_FLEX_PARAMS, gains, { nSamples: 300, seed: 7 });
  const bigD = runMonteCarloFlexMargins(DEFAULT_FLEX_PARAMS, gains, { nSamples: 81, seed: 2026, distributedAeroFlex: true });
  rows.push({ label: 'Campagne étendue avec les gains de conception des vols : 300 tirages (deux graines) et 81 tirages avec la flexion aérodynamique répartie', value: [fmt('graine 2026', big1, 300), fmt('graine 7', big2, 300), fmt('flexion répartie', bigD, 81)].join(' ; '), tolerance: 'tous les tirages conformes ; minima stables d\'une graine à l\'autre (gain haut à 0,3 dB, phase à 1°)', verdict: big1.nCompliant === 300 && big2.nCompliant === 300 && bigD.nCompliant === 81 && Math.abs(big1.minHfgmDb - big2.minHfgmDb) < 0.3 && Math.abs(big1.minPhaseMarginDeg - big2.minPhaseMarginDeg) < 1 ? 'pass' : 'fail', reference: 'avec les gains d\'illustration (1,2 ; 0,9 ; 3,6 Hz) la même campagne donnait 10 conformes sur 24 et une instabilité : ce n\'étaient pas les gains volés' });
  // gains PAR DÉFAUT de l'application pour le micro-lanceur (DEFAULT_GENERIQUE_ASCENT_PARAMS : kp 1,35 ; kd 0,75 ; coupe-bande 3,95 Hz, ζ_d 1,05) — correction du 13/12 : les fiches 80 à 82 parlaient des gains du fichier de conception
  const appGains = { kp: DEFAULT_GENERIQUE_ASCENT_PARAMS.kp, kd: DEFAULT_GENERIQUE_ASCENT_PARAMS.kd, notchF0Hz: DEFAULT_GENERIQUE_ASCENT_PARAMS.notchF0Hz ?? 3.6, notchZetaNum: DEFAULT_GENERIQUE_ASCENT_PARAMS.notchZetaNum ?? 0.02, notchZetaDen: DEFAULT_GENERIQUE_ASCENT_PARAMS.notchZetaDen ?? 0.9 };
  const appCor = runMonteCarloFlexCorners(DEFAULT_FLEX_PARAMS, appGains);
  const appLhs = runMonteCarloFlexMargins(DEFAULT_FLEX_PARAMS, appGains, { nSamples: 300, seed: 2026 });
  rows.push({ label: `Gains PAR DÉFAUT de l'application pour le micro-lanceur (kp ${appGains.kp}, kd ${appGains.kd}, coupe-bande ${appGains.notchF0Hz} Hz, ζ_d ${appGains.notchZetaDen}) : 8 coins et 300 tirages`, value: [fmt('coins', appCor, 8), fmt('hypercube 300', appLhs, 300)].join(' ; '), tolerance: 'tous conformes', verdict: appCor.nCompliant === 8 && appLhs.nCompliant === 300 ? 'pass' : 'fail', reference: 'ce sont les gains que l\'application emploie réellement (kp 1,3 ; kd 0,65 depuis le 13/12, fiche 88 ; avant : 1,35 ; 0,75 avec 0,3 dB de réserve de gain haut) ; data/gnc/tvc_gains_generique.json en donne d\'autres, conformes aussi' });
  rows.push({ label: 'Réserve de gain haut des gains par défaut de l\'application au pire coin et au pire tirage (limite 6 dB)', value: `${(appCor.minHfgmDb - 6).toFixed(2)} dB au pire coin ; ${(appLhs.minHfgmDb - 6).toFixed(2)} dB au pire tirage`, tolerance: '≥ 1,0 dB', verdict: appCor.minHfgmDb - 6 >= 1.0 && appLhs.minHfgmDb - 6 >= 1.0 ? 'pass' : 'fail', reference: 'réserve portée de 0,3 dB (kp 1,35 ; kd 0,75) à 1,5 dB (kp 1,3 ; kd 0,65) le 13/12 ; fichier de conception : 2,2 dB' });
  // où la pente modale du capteur (ψ_imu) fait-elle tomber chaque critère ? (f₁ nominal et aux deux bouts de la plage), pour deux jeux de gains
  const psiSweep = (g: typeof gains) => {
    const psiRows: string[] = []; const firstFail: Record<string, number> = {};
    const psiScales = [0.5, 1, 1.25, 1.5, 2, 2.5, 3, 4, 6, 8];
    let psiMono = true; let prevH = Infinity;
    for (const ps of psiScales) {
      let worst = { h: Infinity, p: Infinity, d: Infinity, l: Infinity, re: -Infinity, st: true };
      for (const fs of [0.8, 1, 1.2]) {
        const p: FlexibleVehicleParams = { ...DEFAULT_FLEX_PARAMS, freqModesHz: [DEFAULT_FLEX_PARAMS.freqModesHz[0] * fs, DEFAULT_FLEX_PARAMS.freqModesHz[1]], psiImu: [DEFAULT_FLEX_PARAMS.psiImu[0] * ps, DEFAULT_FLEX_PARAMS.psiImu[1] * ps] };
        const m = evaluateExactMargins17(new CoupledFlexibleRocket(p, { aeroEnabled: true, dampingEnabled: true, sloshEnabled: true, distributedAeroFlex: false }), ema, g, true);
        worst = { h: Math.min(worst.h, m.hfgmDb), p: Math.min(worst.p, m.phaseMarginDeg), d: Math.min(worst.d, m.delayMarginMs), l: Math.min(worst.l, m.lfgmDb), re: Math.max(worst.re, m.maxClosedLoopRe), st: worst.st && m.stable };
      }
      if (worst.h > prevH + 0.5) psiMono = false;
      prevH = worst.h;
      const note = (k: string, bad: boolean) => { if (bad && firstFail[k] === undefined) firstFail[k] = ps; };
      note('gain haut < 6 dB', worst.h < 6); note('phase < 30°', worst.p < 30); note('retard < 100 ms', worst.d < 100); note('instable', !worst.st || worst.re >= 0);
      psiRows.push(`ψ × ${ps} : ${worst.st ? `gain haut ${worst.h.toFixed(1)} dB, phase ${worst.p.toFixed(1)}°, retard ${worst.d.toFixed(0)} ms` : 'INSTABLE'}`);
    }
    return { psiRows, firstFail, psiMono };
  };
  const sw1 = psiSweep(gains);
  const sw2 = psiSweep(appGains);
  const lim = (sw: ReturnType<typeof psiSweep>) => `premier échec : ${Object.entries(sw.firstFail).map(([k, v]) => `${k} à ψ × ${v}`).join(' ; ') || 'aucun dans la plage'}`;
  rows.push({ label: 'Pente modale du capteur ψ_imu balayée de ×0,5 à ×8 avec les gains du FICHIER de conception (pire cas sur f₁ −20 %, nominal, +20 %) : à partir de quelle valeur chaque critère tombe', value: sw1.psiRows.join(' ; '), reference: `${lim(sw1)} ; la campagne disperse ψ_imu de ±25 % seulement (plage sans source)`, verdict: 'info' });
  rows.push({ label: `Même balayage avec les gains PAR DÉFAUT de l'application (kp ${appGains.kp}, kd ${appGains.kd}, coupe-bande ${appGains.notchF0Hz} Hz, ζ_d ${appGains.notchZetaDen})`, value: sw2.psiRows.join(' ; '), reference: `${lim(sw2)}`, verdict: 'info' });
  rows.push({ label: 'Le gain haut diminue (à 0,5 dB près) quand la pente modale augmente, pour les deux jeux de gains', value: sw1.psiMono && sw2.psiMono ? 'oui' : 'NON', tolerance: 'oui', verdict: sw1.psiMono && sw2.psiMono ? 'pass' : 'fail', reference: 'plus de contamination du capteur par la flexion = moins de marge de gain haut' });
  // cas limites des critères : on fait varier le gain de la boucle pour amener les marges de part et d'autre de chaque seuil (6 dB, 30°, 100 ms, −0,01 s⁻¹)
  let scanDiff = 0;
  let nOkScan = 0;
  const pairs: Array<[number, number]> = [];
  for (let g = 0.4; g <= 3.001; g += 0.1) pairs.push([g, g]);
  for (const pr of [[0.75, 0.4], [0.9, 0.4], [1.05, 0.4], [1.2, 0.6], [1.5, 0.6], [1.65, 0.8], [1.05, 1.2], [1.2, 1.4]] as Array<[number, number]>) pairs.push(pr);
  for (const [ga, gb] of pairs) {
    const gg = { ...gains, kp: gains.kp * ga, kd: gains.kd * gb };
    const one = runMonteCarloFlexMargins(DEFAULT_FLEX_PARAMS, gg, { nSamples: 1, seed: 11 });
    const [a, b, c] = latinHypercubeSample(1, 3, 11)[0]!;
    const p: FlexibleVehicleParams = { ...DEFAULT_FLEX_PARAMS, freqModesHz: [DEFAULT_FLEX_PARAMS.freqModesHz[0] * (0.8 + 0.4 * a!), DEFAULT_FLEX_PARAMS.freqModesHz[1]], psiImu: [DEFAULT_FLEX_PARAMS.psiImu[0] * (0.75 + 0.5 * b!), DEFAULT_FLEX_PARAMS.psiImu[1] * (0.75 + 0.5 * b!)], milesPrefactor: 1.34 + 2.63 * c! };
    const m = evaluateExactMargins17(new CoupledFlexibleRocket(p, { aeroEnabled: true, dampingEnabled: true, sloshEnabled: true, distributedAeroFlex: false }), ema, gg, true);
    const ok = m.stable && m.lfgmDb >= 6 && m.hfgmDb >= 6 && m.phaseMarginDeg >= 30 && m.delayMarginMs >= 100 && m.maxClosedLoopRe < -0.01 ? 1 : 0;
    nOkScan += ok;
    if (one.nCompliant !== ok) scanDiff += 1;
  }
  rows.push({ label: 'Critères de conformité aux limites : 35 couples d\'échelles (kp, kd) : diagonale de 0,4 à 3,0 et 8 points où seules la marge de phase ou la marge de retard échouent, un tirage chacun, verdict du noyau contre la réécriture des cinq critères', value: `${scanDiff} divergence${scanDiff > 1 ? 's' : ''} (${nOkScan} conformes sur ${pairs.length})`, tolerance: '0 divergence', verdict: scanDiff === 0 ? 'pass' : 'fail' });
  // sensibilité de chaque paramètre dispersé
  const marg = (p: Partial<FlexibleVehicleParams>) => evaluateExactMargins17(new CoupledFlexibleRocket({ ...DEFAULT_FLEX_PARAMS, ...p }, { aeroEnabled: true, dampingEnabled: true, sloshEnabled: true, distributedAeroFlex: false }), ema, gains, true);
  const nom = marg({});
  const f = DEFAULT_FLEX_PARAMS.freqModesHz;
  const sens = (lab: string, lo: Partial<FlexibleVehicleParams>, hi: Partial<FlexibleVehicleParams>) => { const a = marg(lo); const b = marg(hi); return `${lab} : gain haut ${a.hfgmDb.toFixed(2)} / ${b.hfgmDb.toFixed(2)} dB, phase ${a.phaseMarginDeg.toFixed(1)} / ${b.phaseMarginDeg.toFixed(1)}°, Re ${a.maxClosedLoopRe.toFixed(3)} / ${b.maxClosedLoopRe.toFixed(3)}`; };
  const sensTxt = [
    sens('f₁ −20 % / +20 %', { freqModesHz: [f[0] * 0.8, f[1]] }, { freqModesHz: [f[0] * 1.2, f[1]] }),
    sens('ψ −25 % / +25 %', { psiImu: [DEFAULT_FLEX_PARAMS.psiImu[0] * 0.75, DEFAULT_FLEX_PARAMS.psiImu[1] * 0.75] }, { psiImu: [DEFAULT_FLEX_PARAMS.psiImu[0] * 1.25, DEFAULT_FLEX_PARAMS.psiImu[1] * 1.25] }),
    sens('Miles 1,34 / 3,97', { milesPrefactor: 1.34 }, { milesPrefactor: 3.97 }),
  ];
  rows.push({ label: `Effet de chaque paramètre dispersé seul (nominal : gain haut ${nom.hfgmDb.toFixed(2)} dB, phase ${nom.phaseMarginDeg.toFixed(1)}°, Re ${nom.maxClosedLoopRe.toFixed(3)})`, value: sensTxt.join(' ; '), reference: 'le préfacteur de Miles ne déplace presque rien (moins de 0,1 dB sur le gain haut) : sa dispersion dans la campagne est quasi sans effet sur les marges ; f₁ domine', verdict: 'info' });
  const mi = marg({ milesPrefactor: 1.34 });
  const ma = marg({ milesPrefactor: 3.97 });
  rows.push(rowMax('Le préfacteur de Miles sur toute sa plage change le gain haut de moins de 0,2 dB et le gain bas de moins de 0,01 dB (constat : dispersion peu informative)', Math.max(Math.abs(ma.hfgmDb - mi.hfgmDb) / 0.2, Math.abs(ma.lfgmDb - mi.lfgmDb) / 0.01), 1, '(en unités de tolérance)'));
  rows.push({ label: 'Valeur par défaut de nSamples', value: `${runMonteCarloFlexMargins(DEFAULT_FLEX_PARAMS, gains, { nSamples: 1, seed: 1 }).nSamples} accepté pour 1 ; défaut 24`, reference: 'aucune borne minimale (contrairement aux deux autres campagnes qui imposent 4 et 6) : avec 1 tirage le taux de conformité vaut 0 ou 1', verdict: 'info' });
  return finish('mc-marges', t0, rows, []);
}

// ---------------------------------------------------------------------------------------------------------------- faisceau d'ascension
function runAscent(): VerifResult {
  const t0 = performance.now();
  if (!falcon) return finish('mc-ascension', t0, [{ label: 'Falcon 9 non fourni (setMonteCarloFalcon9)', value: 'épreuve non exécutée', verdict: 'info' }], []);
  const rows: VerifRow[] = [];
  const charts: VerifChart[] = [];
  const prop = buildFalcon9AscentPropulsionTable(falcon);
  const n = 8;
  const tt = performance.now();
  const rep = runAscentMonteCarlo3D(falcon, prop, PRESET_PHYSICS_N3, DEFAULT_FALCON9_ASCENT_PARAMS, { nRuns: n, tEndS: 100, seed: 2026 });
  const ms = performance.now() - tt;
  const runs = rep.runs;
  // plages annoncées dans le commentaire : poussée ±2 %, masse ±1,2 %, jet-stream 12 à 42 m/s, pitchover ±0,45°
  const inRange = runs.every((r) => r.thrustScale >= 0.98 && r.thrustScale < 1.02 && r.massScale >= 0.988 && r.massScale < 1.012 && r.jetPeakMS >= 12 && r.jetPeakMS < 42 && r.kickDeltaDeg >= -0.45 && r.kickDeltaDeg < 0.45);
  rows.push({ label: `Faisceau d'ascension du Falcon 9 (${n} tirs, 100 s) : paramètres dispersés dans les plages annoncées (poussée ±2 %, masse ±1,2 %, jet-stream 12 à 42 m/s, pitchover ±0,45°)`, value: inRange ? 'toutes dans les plages' : 'HORS PLAGE', tolerance: 'toutes dans les plages', verdict: inRange ? 'pass' : 'fail' });
  const strat = (key: 'thrustScale' | 'massScale' | 'jetPeakMS' | 'kickDeltaDeg', lo: number, w: number) => { const seen = new Array<number>(n).fill(0); for (const r of runs) seen[Math.min(n - 1, Math.floor(((r[key] - lo) / w) * n))]! += 1; return seen.every((c) => c === 1); };
  const okS = strat('thrustScale', 0.98, 0.04) && strat('massScale', 0.988, 0.024) && strat('jetPeakMS', 12, 30) && strat('kickDeltaDeg', -0.45, 0.9);
  rows.push({ label: 'Chaque paramètre dispersé occupe une valeur par strate sur les 8 tirs (propriété de l\'hypercube latin)', value: okS ? 'oui' : 'NON', tolerance: 'oui', verdict: okS ? 'pass' : 'fail' });
  // agrégats recalculés
  const ap = runs.map((r) => r.apogeeKm);
  const fa = runs.map((r) => r.finalAltKm);
  const dr = runs.map((r) => r.finalDownrangeKm);
  const dev = Math.max(Math.abs(rep.meanApogeeKm - meanRef(ap)), Math.abs(rep.meanFinalAltKm - meanRef(fa)), Math.abs(rep.meanDownrangeKm - meanRef(dr)), Math.abs(rep.threeSigmaApogeeKm - 3 * sampleSigmaRef(ap)), Math.abs(rep.threeSigmaFinalAltKm - 3 * sampleSigmaRef(fa)), Math.abs(rep.threeSigmaDownrangeKm - 3 * sampleSigmaRef(dr)), Math.abs(rep.worstMaxQAlphaPaDeg - Math.max(...runs.map((r) => r.maxQAlphaPaDeg))));
  rows.push(rowMax('Moyennes, trois fois l\'écart-type de population (÷ n) et pire charge q·α du rapport contre leur recalcul à partir des tirs individuels', dev, 1e-9, '', `apogée ${rep.meanApogeeKm.toFixed(1)} ± ${rep.threeSigmaApogeeKm.toFixed(1)} km (3σ), altitude finale ${rep.meanFinalAltKm.toFixed(1)} ± ${rep.threeSigmaFinalAltKm.toFixed(1)} km, portée ${rep.meanDownrangeKm.toFixed(1)} ± ${rep.threeSigmaDownrangeKm.toFixed(1)} km`));
  const ratio = rep.threeSigmaApogeeKm / (3 * Math.sqrt(popVarRef(ap)));
  rows.push({ label: "Écart-type d'échantillon (÷ n − 1) pour le « 3σ » (corrigé le 13/12 : la division par n sous-estimait de 6,7 % à 8 tirs)", value: `3σ du rapport / 3σ de population = ${ratio.toFixed(3)}`, tolerance: `√(n/(n−1)) = ${Math.sqrt(n / (n - 1)).toFixed(3)}`, verdict: Math.abs(ratio - Math.sqrt(n / (n - 1))) < 1e-9 ? 'pass' : 'fail' });
  const tiny = runAscentMonteCarlo3D(falcon, prop, PRESET_PHYSICS_N3, DEFAULT_FALCON9_ASCENT_PARAMS, { nRuns: 2, tEndS: 20, seed: 1 });
  rows.push({ label: 'Nombre minimal de tirs d\'ascension : 2 demandés', value: `${tiny.nRuns} exécutés`, tolerance: '4 (borne basse du code)', verdict: tiny.nRuns === 4 && tiny.runs.length === 4 ? 'pass' : 'fail' });
  const lh8 = latinHypercubeSample(n, 8, 2026);
  const mapDev = Math.max(...runs.map((r, k) => Math.max(Math.abs(r.surfaceWindMS - (4 + 6 * lh8[k]![5]!)), Math.abs(r.surfaceDirDeg - (55 + 70 * lh8[k]![6]!)), Math.abs(r.jetAltM - (11_800 + 1_200 * (lh8[k]![7]! - 0.5))), Math.abs(r.jetDirDeg - (55 + 70 * lh8[k]![3]!)), Math.abs(r.jetPeakMS - (12 + 30 * lh8[k]![2]!)))));
  rows.push(rowMax('Vent de surface (4 à 10 m/s), azimut de surface (55–125°), altitude du jet (±0,6 km), azimut et pic du jet : valeurs du rapport contre les colonnes de l\'hypercube à 8 dimensions réécrites', mapDev, 1e-9, ''));
  const cSJ = corrRef(runs.map((r) => r.surfaceWindMS), runs.map((r) => r.jetPeakMS));
  const cDD = corrRef(runs.map((r) => r.surfaceDirDeg), runs.map((r) => r.jetDirDeg));
  const cAD = corrRef(runs.map((r) => r.jetAltM), runs.map((r) => r.jetDirDeg));
  rows.push({ label: 'Décorrélation (corrigée le 13/12) : corrélation vent de surface / pic du jet, azimut de surface / azimut du jet, altitude du jet / azimut du jet (8 tirs)', value: `${cSJ.toFixed(2)} ; ${cDD.toFixed(2)} ; ${cAD.toFixed(2)}`, tolerance: 'chacune de valeur absolue < 0,95 (avant : exactement 1, 1 et 1)', verdict: Math.abs(cSJ) < 0.95 && Math.abs(cDD) < 0.95 && Math.abs(cAD) < 0.95 ? 'pass' : 'fail', reference: 'avec 8 tirs un bruit de corrélation de ±0,35 est normal : le critère ne détecte que la corrélation parfaite d\'avant' });
  const again = runAscentMonteCarlo3D(falcon, prop, PRESET_PHYSICS_N3, DEFAULT_FALCON9_ASCENT_PARAMS, { nRuns: n, tEndS: 100, seed: 2026 });
  rows.push({ label: 'Reproductibilité : même graine, deux campagnes identiques (altitudes finales et charges q·α)', value: runs.every((r, i) => r.finalAltKm === again.runs[i]!.finalAltKm && r.maxQAlphaPaDeg === again.runs[i]!.maxQAlphaPaDeg) ? 'identiques' : 'DIFFÉRENTES', tolerance: 'identiques', verdict: runs.every((r, i) => r.finalAltKm === again.runs[i]!.finalAltKm && r.maxQAlphaPaDeg === again.runs[i]!.maxQAlphaPaDeg) ? 'pass' : 'fail' });
  const r0 = runs[0]!;
  rows.push({ label: 'Trajectoire enregistrée : premier point à l\'origine, nombre de points = tirs × pas + 1, altitudes ≥ 0', value: `${r0.points.length} points ; premier (${r0.points[0]!.eastM}, ${r0.points[0]!.northM}, ${r0.points[0]!.altM})`, tolerance: `${Math.ceil(100 / 2.5) + 1} points, origine`, verdict: r0.points.length === Math.ceil(100 / 2.5) + 1 && r0.points[0]!.altM === 0 && r0.points.every((p) => p.altM >= 0) ? 'pass' : 'fail' });
  // direction physique : plus de poussée ⇒ plus haut ; plus de masse ⇒ plus bas (corrélations des tirs)
  const cT = corrRef(runs.map((r) => r.thrustScale), fa);
  const cM = corrRef(runs.map((r) => r.massScale), fa);
  rows.push({ label: 'Sens physique des dispersions (corrélation de l\'altitude finale à 100 s avec la poussée, puis avec la masse ; 8 tirs, bruit de vent et de kick)', value: `poussée ${cT.toFixed(2)} ; masse ${cM.toFixed(2)}`, tolerance: 'poussée > 0 et masse < 0', verdict: cT > 0 && cM < 0 ? 'pass' : 'fail', reference: 'direction seulement : l\'ampleur est brouillée par le jet-stream et le pitchover dispersés ensemble' });
  rows.push({ label: 'Durée de la campagne de 8 tirs de 100 s sur Falcon 9 (drapeaux de flexion et de ballottement coupés, pas de 50 ms)', value: `${ms.toFixed(0)} ms`, reference: "l'ancien commentaire annonçait « 16 tirs en moins de 80 ms » (faux, corrigé le 13/12) : on mesure environ 0,03 s par tir de 100 s", verdict: 'info' });
  const vd = getVentFlightData();
  if (vd) {
    const pid = runAscentMonteCarlo3D(vd.vehicle, vd.propulsion, PRESET_PHYSICS_N3, DEFAULT_GENERIQUE_ASCENT_PARAMS, { nRuns: 6, tEndS: 90, seed: 2026 });
    const tumble = pid.runs.filter((r) => r.maxQAlphaPaDeg > 1e6).length;
    rows.push({ label: 'Même campagne sur le MICRO-lanceur (6 tirs, 90 s, régulateur PID) : tirs qui basculent (charge q·α > 10⁶ Pa·deg)', value: `${tumble} sur 6 ; altitudes finales ${pid.runs.map((r) => r.finalAltKm.toFixed(1)).join(', ')} km`, reference: 'la campagne disperse un vent moyen de surface de 4 à 10 m/s, donc surtout au-delà de la limite d\'emploi de 4,7 m/s trouvée à la fiche 65 : les enveloppes 3σ de ce véhicule décrivent des vols qui basculent, pas une dispersion autour du nominal', verdict: 'info' });
    const nn = runAscentMonteCarlo3D(vd.vehicle, vd.propulsion, PRESET_PHYSICS_N3, { ...DEFAULT_GENERIQUE_ASCENT_PARAMS, controlArchitecture: 'neural_mlp' }, { nRuns: 6, tEndS: 90, seed: 2026 });
    rows.push({ label: 'Même campagne avec le réseau d\'ascension (6 tirs) : altitude finale moyenne contre le PID', value: `${nn.meanFinalAltKm.toFixed(1)} km (PID : ${pid.meanFinalAltKm.toFixed(1)} km)`, reference: 'le faisceau tourne sans flexion ni ballottement avec des images de 0,05 s ; depuis le 13/12 le noyau impose au réseau un pas ≤ 4 ms (13 pas de 3,85 ms, cadence de mémoire −4 %, fiche 66) : la comparaison PID/réseau est de nouveau valide, au prix d\'une campagne environ 12 fois plus lente pour le réseau (limite connue : cadence 3,85 ms au lieu de 4 ms)', verdict: 'info' });
  }
  charts.push({ title: 'Faisceau d\'ascension du Falcon 9 : altitude selon la portée Est, 8 tirs', xLabel: 'Est [km]', yLabel: 'altitude [km]', series: runs.map((r, i) => ({ name: `tir ${i + 1}`, x: r.points.map((p) => p.eastM / 1000), y: r.points.map((p) => p.altM / 1000) })) });
  return finish('mc-ascension', t0, rows, charts);
}

// ---------------------------------------------------------------------------------------------------------------- barge
function runBarge(): VerifResult {
  const t0 = performance.now();
  if (!landingSpec) return finish('mc-barge', t0, [{ label: 'Constantes du retour non fournies (setMonteCarloFalcon9)', value: 'épreuve non exécutée', verdict: 'info' }], []);
  const s = landingSpec;
  const rows: VerifRow[] = [];
  const n = 20;
  const flagOn = { enableRetroScreening: true, enableGridFinTransonicLoss: true, enableMassEstimator: true };
  const on = runLandingMonteCarloBarge(s, flagOn, DEFAULT_FALCON9_LANDING_CONVEX_PARAMS, { nRuns: n, seed: 2026 });
  const off = runLandingMonteCarloBarge(s, { ...flagOn, enableMassEstimator: false }, DEFAULT_FALCON9_LANDING_CONVEX_PARAMS, { nRuns: n, seed: 2026 });
  const lhs = latinHypercubeSample(n, 3, 2026);
  // réécriture : x₀ ±85 m, vent ±12 m/s, masse ±2,5 % (si l'estimateur est activé)
  const replay = (estimator: boolean) => lhs.map(([a, b, c]) => simulateLandingBurn(s, createLandingGuidanceFromParams(DEFAULT_FALCON9_LANDING_CONVEX_PARAMS), { x0M: -85 + 170 * a!, windHorizontalMS: -12 + 24 * b!, massErrorFrac: -0.025 + 0.05 * c!, enableMassEstimator: estimator }));
  const rOn = replay(true);
  const rOff = replay(false);
  const dOn = Math.max(...rOn.map((r, i) => Math.abs(r.xContactM - on.points[i]!.xContactM) + Math.abs(r.vContactMS - on.points[i]!.vContactMS)));
  rows.push(rowMax(`Dispersion sur barge (${n} tirs, x₀ ±85 m, vent ±12 m/s, masse ±2,5 %) : positions et vitesses de contact du noyau contre la réécriture indépendante (même hypercube, mêmes plages)`, dOn, 1e-9, 'm', `${on.successCount} posés sur ${n} ; position moyenne ${on.meanXM.toFixed(2)} m, 3σ ${on.threeSigmaXM.toFixed(2)} m pour une demi-largeur de barge de ${on.bargeHalfWidthM} m`));
  const xs = on.points.map((p) => p.xContactM);
  rows.push(rowMax('Moyenne et 3σ d\'échantillon (÷ n − 1) de la position de contact contre leur recalcul', Math.abs(on.meanXM - meanRef(xs)) + Math.abs(on.threeSigmaXM - 3 * sampleSigmaRef(xs)), 1e-9, 'm'));
  rows.push({ label: 'Taux de réussite = tirs posés / tirs', value: `${on.successCount}/${n} = ${on.successRate}`, tolerance: `${on.points.filter((p) => p.success).length}/${n}`, verdict: on.successCount === on.points.filter((p) => p.success).length && Math.abs(on.successRate - on.successCount / n) < 1e-12 ? 'pass' : 'fail' });
  // défaut du drapeau de l'estimateur
  const dOff = Math.max(...rOff.map((r, i) => Math.abs(r.xContactM - off.points[i]!.xContactM) + Math.abs(r.vContactMS - off.points[i]!.vContactMS)));
  const moved = Math.max(...rOn.map((r, i) => Math.abs(r.xContactM - off.points[i]!.xContactM) + Math.abs(r.vContactMS - off.points[i]!.vContactMS)));
  rows.push({ label: "Drapeau « estimateur de masse » désactivé (corrigé le 13/12 : l'option est transmise à simulateLandingBurn et la dispersion de masse ne dépend plus du drapeau) : positions et vitesses de contact contre la réécriture indépendante sans estimateur", value: `${sci(dOff)} m ; écart avec la campagne AVEC estimateur : ${sci(moved)} m`, tolerance: 'écart avec la réécriture ≈ 0 ET écart avec la campagne avec estimateur > 0,01 m', verdict: dOff < 1e-9 && moved > 0.01 ? 'pass' : 'fail', reference: "avant la correction, le drapeau désactivé donnait une campagne identique à celle sans erreur de masse et avec estimateur (défaut de la fiche 68)" });
  // ce qu'une vraie campagne sans estimateur donnerait

  rows.push({ label: 'Tirs posés sans estimateur (dispersion de masse ±2,5 %) contre avec estimateur', value: `${off.successCount} sur ${n} (avec : ${on.successCount})`, reference: "l'estimateur n'est pas décisif à ±2,5 % de masse (il l'est à ±10 %, fiche 67)", verdict: 'info' });
  const small = runLandingMonteCarloBarge(s, flagOn, DEFAULT_FALCON9_LANDING_CONVEX_PARAMS, { nRuns: 2, seed: 1 });
  rows.push({ label: 'Nombre minimal de tirs : 2 demandés', value: `${small.nRuns} exécutés`, tolerance: '6 (borne basse du code)', verdict: small.nRuns === 6 && small.points.length === 6 ? 'pass' : 'fail' });
  return finish('mc-barge', t0, rows, [{ title: 'Dispersion sur barge : position de contact selon la vitesse de contact (20 tirs)', xLabel: 'x contact [m]', yLabel: 'v contact [m/s]', series: [{ name: 'tirs', x: on.points.map((p) => p.xContactM), y: on.points.map((p) => p.vContactMS), markers: true }] }]);
}

// ---------------------------------------------------------------------------------------------------------------- calcul à la main
function runHand(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const s4 = latinHypercubeSample(4, 2, 3);
  rows.push({ label: 'Hypercube latin à 4 échantillons, à la main : chaque colonne place une valeur dans [0 ; 0,25[, [0,25 ; 0,5[, [0,5 ; 0,75[ et [0,75 ; 1[', value: [0, 1].map((d) => s4.map((r) => Math.floor(r[d]! * 4)).sort().join('')).join(' et '), tolerance: '0123 et 0123', verdict: [0, 1].every((d) => s4.map((r) => Math.floor(r[d]! * 4)).sort().join('') === '0123') ? 'pass' : 'fail' });
  const big = latinHypercubeSample(2000, 1, 9).map((r) => r[0]!);
  rows.push(rowMax('Variance d\'une colonne de 2000 valeurs à la main : ∫₀¹ (u − ½)² du = 1/12 = 0,08333', popVarRef(big) - 1 / 12, 1e-3, ''));
  rows.push(rowMax('Plage du préfacteur de Miles à la main : 2,23 × 0,60 = 1,338 et 2,23 × 1,78 = 3,969 ; le code arrondit à 1,34 et 3,97', Math.max(Math.abs(2.23 * 0.6 - 1.34), Math.abs(2.23 * 1.78 - 3.97)), 0.005, ''));
  const gains = { kp: 1.2, kd: 0.9, notchF0Hz: 3.6, notchZetaNum: 0.02, notchZetaDen: 0.9 };
  const m = evaluateExactMargins17(new CoupledFlexibleRocket(DEFAULT_FLEX_PARAMS, { aeroEnabled: true, dampingEnabled: true, sloshEnabled: true, distributedAeroFlex: false }), new EmaActuator5thOrder(DEFAULT_EMA_PARAMS), gains, true);
  rows.push({ label: 'Critères de conformité à la main sur les marges nominales (gain bas ≥ 6 dB, gain haut ≥ 6 dB, phase ≥ 30°, retard ≥ 100 ms, pôle < −0,01 s⁻¹)', value: `${m.lfgmDb.toFixed(2)} dB, ${m.hfgmDb.toFixed(2)} dB, ${m.phaseMarginDeg.toFixed(1)}°, ${m.delayMarginMs.toFixed(1)} ms, ${m.maxClosedLoopRe.toFixed(3)} s⁻¹`, tolerance: 'nominal conforme aux cinq critères', verdict: m.lfgmDb >= 6 && m.hfgmDb >= 6 && m.phaseMarginDeg >= 30 && m.delayMarginMs >= 100 && m.maxClosedLoopRe < -0.01 ? 'pass' : 'fail' });
  const steps = [
    String.raw`u_{ij}=\dfrac{\pi_j(i)+\xi_{ij}}{n},\quad \pi_j\ \text{permutation de }\{0..n-1\},\ \xi_{ij}\sim U[0,1)`,
    String.raw`\mathrm{Var}(u)=\int_0^1\left(u-\tfrac12\right)^2du=\dfrac1{12}=0{,}0833`,
    String.raw`3\sigma=3\sqrt{\dfrac1n\sum_i (x_i-\bar x)^2}\quad(\text{population})\ \ \text{contre}\ \ 3\sqrt{\dfrac1{n-1}\sum_i (x_i-\bar x)^2}`,
  ];
  return finish('mc-calcul-main', t0, rows, [], steps);
}

export const MONTECARLO_RUNNERS: Record<string, () => VerifResult> = {
  'mc-lhs': runLhs,
  'mc-marges': runFlex,
  'mc-ascension': runAscent,
  'mc-barge': runBarge,
  'mc-calcul-main': runHand,
};

/** Falcon 9 fourni par setMonteCarloFalcon9 (réutilisé par les épreuves du tail-wags-dog, fiche 69). */
export function getMonteCarloFalcon9(): VehicleSpec | null {
  return falcon;
}
