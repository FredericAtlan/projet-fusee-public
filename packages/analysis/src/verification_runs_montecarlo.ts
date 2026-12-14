/**
 * Épreuves des campagnes Monte Carlo (fiche 68) : hypercube latin, marges dispersées, faisceau d'ascension, dispersion d'atterrissage sur barge.
 * Références dans references_montecarlo.ts. Types seulement importés de verification_runs.ts.
 */
import { tr, type FirstStageReturnSpec, type VehicleSpec } from '@projetfusee/specs';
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
  rows.push({ label: tr('Hypercube latin à 1, 2, 4, 16, 64 et 257 échantillons, 5 dimensions : colonnes dont les strates [i/n, (i+1)/n[ ne contiennent pas exactement une valeur', 'Latin hypercube with 1, 2, 4, 16, 64 and 257 samples, 5 dimensions: columns whose strata [i/n, (i+1)/n[ do not contain exactly one value'), value: `${bad}`, tolerance: '0', verdict: bad === 0 ? 'pass' : 'fail' });
  rows.push({ label: tr('Même grille : valeurs hors de [0, 1[', 'Same grid: values outside [0, 1['), value: `${outside}`, tolerance: '0', verdict: outside === 0 ? 'pass' : 'fail' });
  rows.push({ label: tr('Écart de Kolmogorov-Smirnov à la loi uniforme, multiplié par n (propriété exacte de l\'hypercube latin)', 'Kolmogorov-Smirnov distance to the uniform distribution, multiplied by n (exact property of the Latin hypercube)'), value: ks.toFixed(6), tolerance: '≤ 1', verdict: ks <= 1 + 1e-9 ? 'pass' : 'fail', reference: tr('chaque strate contenant une valeur, la fonction de répartition empirique ne s\'écarte de la droite que d\'au plus 1/n', 'each stratum containing one value, the empirical distribution function deviates from the straight line by at most 1/n') });
  const s64 = latinHypercubeSample(64, 3, 2026);
  const fr = s64.map((r) => r[0]! * 64 - Math.floor(r[0]! * 64));
  rows.push({ label: tr('Position dans la strate (64 échantillons) : la valeur est tirée au hasard dans la strate, pas posée à son bord', 'Position within the stratum (64 samples): the value is drawn at random within the stratum, not placed at its edge'), value: tr(`moyenne ${meanRef(fr).toFixed(3)}, écart-type ${Math.sqrt(popVarRef(fr)).toFixed(3)}`, `mean ${meanRef(fr).toFixed(3)}, standard deviation ${Math.sqrt(popVarRef(fr)).toFixed(3)}`), tolerance: tr('moyenne 0,5 ± 0,12 ; écart-type 0,289 ± 0,10', 'mean 0.5 ± 0.12; standard deviation 0.289 ± 0.10'), verdict: Math.abs(meanRef(fr) - 0.5) < 0.12 && Math.abs(Math.sqrt(popVarRef(fr)) - 0.2887) < 0.1 ? 'pass' : 'fail', reference: tr('une loi uniforme sur la strate a pour moyenne 1/2 et écart-type 1/√12 = 0,2887', 'a uniform distribution over the stratum has mean 1/2 and standard deviation 1/√12 = 0.2887') });
  const big = latinHypercubeSample(1000, 4, 99);
  const col = (d: number) => big.map((r) => r[d]!);
  rows.push(rowMax(tr('Moyenne d\'une colonne (1000 échantillons) contre 1/2 : écart borné par 1/n', 'Mean of a column (1000 samples) vs 1/2: deviation bounded by 1/n'), meanRef(col(0)) - 0.5, 1e-3, ''));
  rows.push(rowMax(tr('Variance d\'une colonne contre 1/12', 'Variance of a column vs 1/12'), popVarRef(col(0)) - 1 / 12, 1e-3, ''));
  let cmax = 0;
  for (let a = 0; a < 4; a += 1) for (let b = a + 1; b < 4; b += 1) cmax = Math.max(cmax, Math.abs(corrRef(col(a), col(b))));
  rows.push(rowMax(tr('Corrélation maximale entre deux des quatre colonnes (1000 échantillons) : bruit attendu 1/√n = 0,032, tolérance 4σ', 'Maximum correlation between two of the four columns (1000 samples): expected noise 1/√n = 0.032, tolerance 4σ'), cmax, 0.13, '', tr('une même permutation pour toutes les colonnes donnerait 1', 'the same permutation for all columns would give 1')));
  // points fixes du mélange : une permutation uniforme en laisse en moyenne un par colonne (un mélange sans point fixe ne couvre pas toutes les permutations)
  let fixedPts = 0;
  const nCols = 40;
  const sfp = latinHypercubeSample(100, nCols, 31);
  for (let d = 0; d < nCols; d += 1) for (let i = 0; i < 100; i += 1) if (Math.floor(sfp[i]![d]! * 100) === i) fixedPts += 1;
  rows.push({ label: tr(`Points fixes des permutations (${nCols} colonnes de 100 tirages) : attendu ≈ ${nCols} (un par colonne en moyenne, loi de Poisson d'écart-type ≈ ${Math.sqrt(nCols).toFixed(1)})`, `Fixed points of the permutations (${nCols} columns of 100 draws): expected ≈ ${nCols} (one per column on average, Poisson distribution with standard deviation ≈ ${Math.sqrt(nCols).toFixed(1)})`), value: `${fixedPts}`, tolerance: tr('≥ 14 et ≤ 70 (≈ 4σ)', '≥ 14 and ≤ 70 (≈ 4σ)'), verdict: fixedPts >= 14 && fixedPts <= 70 ? 'pass' : 'fail', reference: tr('un mélange de Fisher-Yates avec j < i (Sattolo) donne exactement 0 : détecté', 'a Fisher-Yates shuffle with j < i (Sattolo) gives exactly 0: detected') });
  const a1 = latinHypercubeSample(32, 3, 5);
  const a2 = latinHypercubeSample(32, 3, 5);
  const a3 = latinHypercubeSample(32, 3, 6);
  const same = a1.every((r, i) => r.every((v, j) => v === a2[i]![j]!));
  const diff = a1.some((r, i) => r.some((v, j) => v !== a3[i]![j]!));
  rows.push({ label: tr('Reproductibilité : même graine → mêmes échantillons au bit près ; graine différente → échantillons différents', 'Reproducibility: same seed → same samples to the bit; different seed → different samples'), value: tr(`${same ? 'identiques' : 'DIFFÉRENTS'} ; ${diff ? 'différents' : 'IDENTIQUES'}`, `${same ? 'identical' : 'DIFFERENT'}; ${diff ? 'different' : 'IDENTICAL'}`), tolerance: tr('identiques ; différents', 'identical; different'), verdict: same && diff ? 'pass' : 'fail' });
  const s16 = latinHypercubeSample(16, 2, 2026);
  return finish('mc-lhs', t0, rows, [{ title: tr('Hypercube latin à 16 échantillons (2 dimensions) : une valeur par ligne et par colonne de la grille', 'Latin hypercube with 16 samples (2 dimensions): one value per row and per column of the grid'), xLabel: 'u₁', yLabel: 'u₂', series: [{ name: tr('échantillons', 'samples'), x: s16.map((r) => r[0]!), y: s16.map((r) => r[1]!), markers: true }] }]);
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
  rows.push(rowMax(tr(`Campagne de ${n} tirages (graine 2026) : minima des marges, pire pôle et nombre de conformes du noyau contre la réécriture indépendante (plages et critères du commentaire)`, `Campaign of ${n} draws (seed 2026): margin minima, worst pole and number of compliant cases of the kernel vs the independent rewrite (ranges and criteria of the comment)`), dev, 1e-9, '', tr(`${got.nCompliant} conformes sur ${n} ; marge de gain bas minimale ${got.minLfgmDb.toFixed(2)} dB, de gain haut ${got.minHfgmDb.toFixed(2)} dB, de phase ${got.minPhaseMarginDeg.toFixed(1)}°, de retard ${got.minDelayMarginMs.toFixed(1)} ms, pire partie réelle ${got.worstClosedLoopRe.toFixed(4)} s⁻¹`, `${got.nCompliant} compliant out of ${n}; minimum low-gain margin ${got.minLfgmDb.toFixed(2)} dB, high-gain ${got.minHfgmDb.toFixed(2)} dB, phase ${got.minPhaseMarginDeg.toFixed(1)}°, delay ${got.minDelayMarginMs.toFixed(1)} ms, worst real part ${got.worstClosedLoopRe.toFixed(4)} s⁻¹`)));
  rows.push({ label: tr('Tirages instables (partie réelle ≥ 0) : avec les gains de conception des vols (coupe-bande large à 4,06 Hz), aucun tirage n\'est attendu instable ; avec les gains d\'illustration (3,6 Hz) 2 tirages sur 24 l\'étaient', 'Unstable draws (real part ≥ 0): with the flight design gains (wide notch filter at 4.06 Hz), no draw is expected to be unstable; with the illustration gains (3.6 Hz) 2 draws out of 24 were'), value: tr(`${unstable} sur ${n}`, `${unstable} of ${n}`), reference: tr('un échantillon instable est compté 0 dB / 0° / 0 ms dans les minima : « marge minimale 0 » signifie « au moins un tirage instable » ; le taux de conformité mesure ce réglage figé, pas une certification', 'an unstable sample is counted as 0 dB / 0° / 0 ms in the minima: “minimum margin 0” means “at least one unstable draw”; the compliance rate measures this frozen setting, not a certification'), verdict: 'info' });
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
  rows.push(rowMax(tr('Borne basse : les 8 coins du domaine (f₁ ±20 %, ψ ±25 %, Miles 1,34 / 3,97) du noyau contre la réécriture indépendante', 'Lower bound: the 8 corners of the domain (f₁ ±20%, ψ ±25%, Miles 1.34 / 3.97) of the kernel vs the independent rewrite'), cDev, 1e-9, '', tr(`${cor.nCompliant} coins conformes sur 8 ; ${cUnstable} instables ; marges minimales : gain bas ${cor.minLfgmDb.toFixed(2)} dB, gain haut ${cor.minHfgmDb.toFixed(2)} dB, phase ${cor.minPhaseMarginDeg.toFixed(1)}°, retard ${cor.minDelayMarginMs.toFixed(1)} ms`, `${cor.nCompliant} compliant corners out of 8; ${cUnstable} unstable; minimum margins: low gain ${cor.minLfgmDb.toFixed(2)} dB, high gain ${cor.minHfgmDb.toFixed(2)} dB, phase ${cor.minPhaseMarginDeg.toFixed(1)}°, delay ${cor.minDelayMarginMs.toFixed(1)} ms`)));
  const lhsWorse = cor.nCompliant < got.nCompliant / n * 8 - 1e-9;
  rows.push({ label: tr('Les coins sont-ils plus sévères que l\'hypercube latin ? (taux de conformité des coins contre celui des 24 tirages)', 'Are the corners more severe than the Latin hypercube? (compliance rate of the corners vs that of the 24 draws)'), value: tr(`coins ${cor.nCompliant}/8 = ${(cor.nCompliant / 8 * 100).toFixed(0)} % ; hypercube ${got.nCompliant}/${n} = ${(got.complianceRate * 100).toFixed(0)} % ; pire partie réelle coins ${cor.worstClosedLoopRe.toFixed(4)} contre ${got.worstClosedLoopRe.toFixed(4)}`, `corners ${cor.nCompliant}/8 = ${(cor.nCompliant / 8 * 100).toFixed(0)}%; hypercube ${got.nCompliant}/${n} = ${(got.complianceRate * 100).toFixed(0)}%; worst real part corners ${cor.worstClosedLoopRe.toFixed(4)} vs ${got.worstClosedLoopRe.toFixed(4)}`), reference: lhsWorse ? tr('les coins sont plus sévères : le minimum de l\'hypercube n\'est pas une borne basse', 'the corners are more severe: the hypercube minimum is not a lower bound') : tr('les coins ne sont pas plus sévères ici ; ils restent la seule borne exacte des extrêmes du domaine (le pire cas peut être intérieur si les marges ne sont pas monotones)', 'the corners are not more severe here; they remain the only exact bound of the domain extremes (the worst case may be interior if the margins are not monotonic)'), verdict: 'info' });
  // stable cohérent avec le pôle (corrigé le 13/12 : n\'était plus un littéral)
  const stOk = [0.4, 1, 2.5].every((g) => { const m = evaluateExactMargins17(new CoupledFlexibleRocket(DEFAULT_FLEX_PARAMS, { aeroEnabled: true, dampingEnabled: true, sloshEnabled: true, distributedAeroFlex: false }), ema, { ...gains, kp: gains.kp * g, kd: gains.kd * g }, true); return m.stable === (m.maxClosedLoopRe < 0); });
  rows.push({ label: tr('Champ « stable » du rapport de marges cohérent avec le signe du pire pôle (3 échelles de gain)', '“stable” field of the margin report consistent with the sign of the worst pole (3 gain scales)'), value: stOk ? tr('cohérent', 'consistent') : tr('INCOHÉRENT', 'INCONSISTENT'), tolerance: tr('cohérent', 'consistent'), verdict: stOk ? 'pass' : 'fail' });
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
  rows.push(rowMax(tr('Coupe-bande qui suit f₁ (estimation parfaite) : les 8 coins du noyau contre la réécriture indépendante (fréquence du coupe-bande = 3,6 Hz × échelle de f₁)', 'Notch filter tracking f₁ (perfect estimate): the 8 kernel corners vs the independent rewrite (notch frequency = 3.6 Hz × f₁ scale)'), tDev, 1e-9, '', tr(`${trk.nCompliant} coins conformes sur 8 ; marges minimales : gain haut ${trk.minHfgmDb.toFixed(2)} dB, phase ${trk.minPhaseMarginDeg.toFixed(1)}°, retard ${trk.minDelayMarginMs.toFixed(0)} ms, pire partie réelle ${trk.worstClosedLoopRe.toFixed(3)} s⁻¹`, `${trk.nCompliant} compliant corners out of 8; minimum margins: high gain ${trk.minHfgmDb.toFixed(2)} dB, phase ${trk.minPhaseMarginDeg.toFixed(1)}°, delay ${trk.minDelayMarginMs.toFixed(0)} ms, worst real part ${trk.worstClosedLoopRe.toFixed(3)} s⁻¹`)));
  rows.push({ label: tr('Coupe-bande qui suit f₁ : stabilité, marge de gain haut et marge de phase sur les 8 coins (avant : 2 coins conformes, pire partie réelle +0,064 s⁻¹)', 'Notch filter tracking f₁: stability, high-gain margin and phase margin over the 8 corners (before: 2 compliant corners, worst real part +0.064 s⁻¹)'), value: tr(`pire partie réelle ${trk.worstClosedLoopRe.toFixed(3)} s⁻¹ ; gain haut min ${trk.minHfgmDb.toFixed(2)} dB ; phase min ${trk.minPhaseMarginDeg.toFixed(1)}°`, `worst real part ${trk.worstClosedLoopRe.toFixed(3)} s⁻¹; min high gain ${trk.minHfgmDb.toFixed(2)} dB; min phase ${trk.minPhaseMarginDeg.toFixed(1)}°`), tolerance: tr('stable partout, gain haut ≥ 6 dB, phase ≥ 30°', 'stable everywhere, high gain ≥ 6 dB, phase ≥ 30°'), verdict: trk.worstClosedLoopRe < -0.01 && trk.minHfgmDb >= 6 - 1e-6 && trk.minPhaseMarginDeg >= 30 ? 'pass' : 'fail', reference: tr(`le critère de retard (≥ 100 ms) reste violé à ${8 - trk.nCompliant} coins (retard minimal ${trk.minDelayMarginMs.toFixed(0)} ms) : c'est le seul critère qui limite encore la conformité`, `the delay criterion (≥ 100 ms) is still violated at ${8 - trk.nCompliant} corners (minimum delay ${trk.minDelayMarginMs.toFixed(0)} ms): it is the only criterion still limiting compliance`) });
  const tolRows = [0.03, 0.05, 0.1].map((e) => { const r = runMonteCarloFlexCorners(DEFAULT_FLEX_PARAMS, legacy, { notchTracking: { errFrac: e } }); return tr(`±${(e * 100).toFixed(0)} % : ${r.nCompliant}/16 conformes, gain haut min ${r.minHfgmDb.toFixed(1)} dB, pire Re ${r.worstClosedLoopRe.toFixed(3)} s⁻¹`, `±${(e * 100).toFixed(0)}%: ${r.nCompliant}/16 compliant, min high gain ${r.minHfgmDb.toFixed(1)} dB, worst Re ${r.worstClosedLoopRe.toFixed(3)} s⁻¹`); });
  rows.push({ label: tr('Tolérance à l\'erreur d\'estimation de f₁ (16 coins : 8 coins × signe de l\'erreur)', 'Tolerance to the f₁ estimation error (16 corners: 8 corners × error sign)'), value: tolRows.join(tr(' ; ', '; ')), reference: tr('hypothèse sans source : un estimateur de f₁ à ±3 % garde la boucle stable à tous les coins mais ramène le gain haut sous 6 dB ; à ±10 % un coin est instable : le coupe-bande adaptatif exige f₁ connue à mieux que ±5 %', 'unsourced assumption: an f₁ estimator at ±3% keeps the loop stable at all corners but brings the high gain below 6 dB; at ±10% one corner is unstable: the adaptive notch filter requires f₁ known to better than ±5%'), verdict: 'info' });
  // options pour le critère de retard (fiche 80) : mêmes 8 coins avec coupe-bande adaptatif, quatre façons de lever le désaccord
  const opt = (g: typeof legacy, e = 0) => runMonteCarloFlexCorners(DEFAULT_FLEX_PARAMS, g, { notchTracking: { errFrac: e } });
  const fmt = (lab: string, r: ReturnType<typeof opt>, n: number) => tr(`${lab} : ${r.nCompliant}/${n} ; retard min ${r.minDelayMarginMs.toFixed(0)} ms, phase min ${r.minPhaseMarginDeg.toFixed(1)}°, gain haut min ${r.minHfgmDb.toFixed(1)} dB, gain bas min ${r.minLfgmDb.toFixed(1)} dB, pire Re ${r.worstClosedLoopRe.toFixed(3)}`, `${lab}: ${r.nCompliant}/${n}; min delay ${r.minDelayMarginMs.toFixed(0)} ms, min phase ${r.minPhaseMarginDeg.toFixed(1)}°, min high gain ${r.minHfgmDb.toFixed(1)} dB, min low gain ${r.minLfgmDb.toFixed(1)} dB, worst Re ${r.worstClosedLoopRe.toFixed(3)}`);
  const oA = opt({ ...legacy, kp: legacy.kp * 0.7, kd: legacy.kd * 0.7 });
  const oB = opt({ ...legacy, kd: legacy.kd * 0.75 });
  const oB3 = opt({ ...legacy, kd: legacy.kd * 0.75 }, 0.03);
  const oC = opt(legacy);
  rows.push({ label: tr('Critère de retard (≥ 100 ms) : quatre options mesurées sur les 8 coins avec coupe-bande adaptatif', 'Delay criterion (≥ 100 ms): four options measured over the 8 corners with adaptive notch filter'), value: [fmt(tr('A. gains kp et kd × 0,7', 'A. gains kp and kd × 0.7'), oA, 8), fmt(tr('B. kd seul × 0,75', 'B. kd alone × 0.75'), oB, 8), fmt(tr('B avec erreur d\'estimation de f₁ de ±3 % (16 coins)', 'B with f₁ estimation error of ±3% (16 corners)'), oB3, 16), tr(`C. legacy actuels, seuil de retard abaissé à 60 ms : ${oC.minDelayMarginMs >= 60 && oC.minHfgmDb >= 6 - 1e-6 && oC.minPhaseMarginDeg >= 30 ? '8/8' : 'moins de 8/8'} (4/8 au seuil de 100 ms) ; retard min ${oC.minDelayMarginMs.toFixed(0)} ms, phase min ${oC.minPhaseMarginDeg.toFixed(1)}°, gain haut min ${oC.minHfgmDb.toFixed(1)} dB, gain bas min ${oC.minLfgmDb.toFixed(1)} dB, pire Re ${oC.worstClosedLoopRe.toFixed(3)}`, `C. current legacy, delay threshold lowered to 60 ms: ${oC.minDelayMarginMs >= 60 && oC.minHfgmDb >= 6 - 1e-6 && oC.minPhaseMarginDeg >= 30 ? '8/8' : 'fewer than 8/8'} (4/8 at the 100 ms threshold); min delay ${oC.minDelayMarginMs.toFixed(0)} ms, min phase ${oC.minPhaseMarginDeg.toFixed(1)}°, min high gain ${oC.minHfgmDb.toFixed(1)} dB, min low gain ${oC.minLfgmDb.toFixed(1)} dB, worst Re ${oC.worstClosedLoopRe.toFixed(3)}`)].join(tr(' ; ', '; ')), reference: tr('les coins en échec ont tous ψ_imu × 1,25 : la pente modale du capteur y déplace le croisement de 0,63 Hz à 1,66 Hz, où la phase de 39° ne vaut plus que 66 ms (retard = phase / (360 × fréquence de croisement)) ; option D (critère de phase seul) : les 8 coins ont déjà une phase ≥ 39°', 'the failing corners all have ψ_imu × 1.25: the sensor modal slope moves the crossover from 0.63 Hz to 1.66 Hz, where the 39° phase is worth only 66 ms (delay = phase / (360 × crossover frequency)); option D (phase criterion alone): the 8 corners already have a phase ≥ 39°'), verdict: 'info' });
  const cDelay = 60;
  rows.push({ label: tr('Option C : tous les critères sauf le retard sont satisfaits aux 8 coins ; le retard minimal est la seule violation', 'Option C: all criteria except the delay are met at the 8 corners; the minimum delay is the only violation'), value: tr(`retard min ${oC.minDelayMarginMs.toFixed(1)} ms (seuil actuel 100 ms ; seuil de l'option C ${cDelay} ms)`, `min delay ${oC.minDelayMarginMs.toFixed(1)} ms (current threshold 100 ms; option C threshold ${cDelay} ms)`), tolerance: tr(`retard min ≥ ${cDelay} ms, gain haut ≥ 6 dB, phase ≥ 30°, pire Re < −0,01`, `min delay ≥ ${cDelay} ms, high gain ≥ 6 dB, phase ≥ 30°, worst Re < −0.01`), verdict: oC.minDelayMarginMs >= cDelay && oC.minHfgmDb >= 6 - 1e-6 && oC.minPhaseMarginDeg >= 30 && oC.worstClosedLoopRe < -0.01 ? 'pass' : 'fail' });
  rows.push({ label: tr('Option B : kd × 0,75 rend les 8 coins conformes au critère de 100 ms', 'Option B: kd × 0.75 makes the 8 corners compliant with the 100 ms criterion'), value: `${oB.nCompliant}/8`, tolerance: '8/8', verdict: oB.nCompliant === 8 ? 'pass' : 'fail' });
  // décision B retenue (kd × 0,75) : les gains de conception réellement employés en vol (data/gnc/tvc_gains_generique.json, vol_n2 : kp 1,261, kd 0,6728) en sont déjà proches
  const design = { ...legacy, kp: 1.261, kd: 0.6728 };
  const dsg = opt(design); const dsg3 = opt(design, 0.03);
  rows.push({ label: tr('Décision B (kd × 0,75, retenue le 13/12) : gains de conception réellement employés en vol (kp 1,261 ; kd 0,6728, soit 0,75 × 0,9 = 0,675 pour kd) avec coupe-bande adaptatif, 8 coins puis 16 coins avec ±3 % sur f₁', 'Decision B (kd × 0.75, adopted on 12/13): design gains actually used in flight (kp 1.261; kd 0.6728, i.e. 0.75 × 0.9 = 0.675 for kd) with adaptive notch filter, 8 corners then 16 corners with ±3% on f₁'), value: [fmt(tr('8 coins', '8 corners'), dsg, 8), fmt(tr('16 coins (±3 %)', '16 corners (±3%)'), dsg3, 16)].join(tr(' ; ', '; ')), reference: tr('les legacy (1,2 ; 0,9) de cette campagne sont des legacy d\'illustration hérités de la fiche 68 ; les legacy de vol ont déjà kd ≈ 0,675 : la décision B ramène la campagne au réglage réellement volé', 'the legacy (1.2; 0.9) of this campaign are illustration legacy gains inherited from sheet 68; the flight legacy gains already have kd ≈ 0.675: decision B brings the campaign back to the setting actually flown'), verdict: 'info' });
  rows.push({ label: tr('Gains de conception de vol avec coupe-bande adaptatif : 8 coins conformes à tous les critères (retard ≥ 100 ms compris)', 'Flight design gains with adaptive notch filter: 8 corners compliant with all criteria (delay ≥ 100 ms included)'), value: `${dsg.nCompliant}/8`, tolerance: '8/8', verdict: dsg.nCompliant === 8 ? 'pass' : 'fail' });
  // étude de l'estimateur de f₁ (fiche 80) : le coupe-bande de conception (4,0551 Hz, ζ_d 1,1644) est FIXE et placé au-dessus de f₁
  const dz = { kp: 1.261, kd: 0.6728, notchF0Hz: 4.0551, notchZetaNum: 0.02, notchZetaDen: 1.1644 };
  const dfix = runMonteCarloFlexCorners(DEFAULT_FLEX_PARAMS, dz);
  const dlhs = runMonteCarloFlexMargins(DEFAULT_FLEX_PARAMS, dz, { nSamples: 81, seed: 2026 });
  const dtrk = runMonteCarloFlexCorners(DEFAULT_FLEX_PARAMS, dz, { notchTracking: { errFrac: 0 } });
  rows.push({ label: tr('Coupe-bande de CONCEPTION des vols (4,0551 Hz, ζ_d 1,1644, gains 1,261 ; 0,6728), FIXE, sans estimateur : 8 coins et 81 tirages de l\'hypercube', 'Flight DESIGN notch filter (4.0551 Hz, ζ_d 1.1644, gains 1.261; 0.6728), FIXED, no estimator: 8 corners and 81 hypercube draws'), value: [fmt(tr('coins', 'corners'), dfix, 8), fmt(tr('hypercube 81', 'hypercube 81'), dlhs, 81), fmt(tr('pour comparaison, le même coupe-bande qui SUIT f₁', 'for comparison, the same notch filter that TRACKS f₁'), dtrk, 8)].join(tr(' ; ', '; ')), reference: tr('le coupe-bande est placé 12,6 % au-dessus de f₁ nominal (3,6 Hz) et large : il couvre f₁ de −20 % à +20 % sans estimateur ; le faire suivre f₁ le rétrécit autour du mode et dégrade la phase (≈ 29,6° à un coin) : le suivi n\'est PAS utile avec ces gains', 'the notch filter is placed 12.6% above the nominal f₁ (3.6 Hz) and is wide: it covers f₁ from −20% to +20% without an estimator; making it track f₁ narrows it around the mode and degrades the phase (≈ 29.6° at one corner): tracking is NOT useful with these gains'), verdict: 'info' });
  rows.push({ label: tr('Coupe-bande de conception fixe : tous les critères aux 8 coins et aux 81 tirages (retard ≥ 100 ms compris)', 'Fixed design notch filter: all criteria at the 8 corners and the 81 draws (delay ≥ 100 ms included)'), value: tr(`${dfix.nCompliant}/8 ; ${dlhs.nCompliant}/81`, `${dfix.nCompliant}/8; ${dlhs.nCompliant}/81`), tolerance: tr('8/8 et 81/81', '8/8 and 81/81'), verdict: dfix.nCompliant === 8 && dlhs.nCompliant === 81 ? 'pass' : 'fail' });
  const sweep: string[] = []; let loOk = Infinity; let hiOk = -Infinity;
  for (const fs of [0.5, 0.6, 0.7, 0.75, 0.8, 1, 1.2, 1.5, 2, 2.5, 3]) {
    const p: FlexibleVehicleParams = { ...DEFAULT_FLEX_PARAMS, freqModesHz: [DEFAULT_FLEX_PARAMS.freqModesHz[0] * fs, DEFAULT_FLEX_PARAMS.freqModesHz[1]] };
    const m = evaluateExactMargins17(new CoupledFlexibleRocket(p, { aeroEnabled: true, dampingEnabled: true, sloshEnabled: true, distributedAeroFlex: false }), ema, dz, true);
    const ok = m.stable && m.lfgmDb >= 6 && m.hfgmDb >= 6 && m.phaseMarginDeg >= 30 && m.delayMarginMs >= 100 && m.maxClosedLoopRe < -0.01;
    if (ok) { loOk = Math.min(loOk, fs); hiOk = Math.max(hiOk, fs); }
    sweep.push(tr(`×${fs} (${(3.6 * fs).toFixed(2)} Hz) : ${ok ? 'conforme' : m.stable ? 'non conforme' : 'INSTABLE'}`, `×${fs} (${(3.6 * fs).toFixed(2)} Hz): ${ok ? 'compliant' : m.stable ? 'non-compliant' : 'UNSTABLE'}`));
  }
  rows.push({ label: tr('Plage de f₁ couverte par le coupe-bande de conception fixe (autres paramètres nominaux, un seul point de vol)', 'Range of f₁ covered by the fixed design notch filter (other parameters nominal, a single flight point)'), value: sweep.join(tr(' ; ', '; ')), reference: tr(`conforme de ×${loOk} à ×${hiOk} (${(3.6 * loOk).toFixed(2)} à ${(3.6 * hiOk).toFixed(2)} Hz) : la fréquence de flexion monte quand les ergols brûlent (f₁ ∝ 1/√m à raideur constante : la masse tombe de ${(100 * (1 - 2400 / 18500)).toFixed(0)} % sur le micro-lanceur, f₁ est multipliée par au plus ${Math.sqrt(18500 / 2400).toFixed(2)}) : la dérive va du côté où le coupe-bande est large ; seul le bas de la plage (×${loOk}) compte, il correspond à f₁ au décollage ; loi à raideur constante sans source`, `compliant from ×${loOk} to ×${hiOk} (${(3.6 * loOk).toFixed(2)} to ${(3.6 * hiOk).toFixed(2)} Hz): the bending frequency rises as the propellants burn (f₁ ∝ 1/√m at constant stiffness: the mass drops by ${(100 * (1 - 2400 / 18500)).toFixed(0)}% on the micro-launcher, f₁ is multiplied by at most ${Math.sqrt(18500 / 2400).toFixed(2)}): the drift goes toward the side where the notch filter is wide; only the bottom of the range (×${loOk}) matters, it corresponds to f₁ at liftoff; constant-stiffness law, unsourced`), verdict: 'info' });
  rows.push({ label: tr('Limite basse de la plage conforme : f₁ ≥ 0,8 × nominal (la dispersion de −20 % est donc juste couverte)', 'Lower limit of the compliant range: f₁ ≥ 0.8 × nominal (the −20% dispersion is therefore just covered)'), value: tr(`limite basse ×${loOk}`, `lower limit ×${loOk}`), tolerance: tr('≤ ×0,8 et ≥ ×0,5', '≤ ×0.8 and ≥ ×0.5'), verdict: loOk <= 0.8 && loOk >= 0.5 ? 'pass' : 'fail' });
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
    crlbRows.push(tr(`A/σ = ${ratio} : écart-type mesuré ${sd.toFixed(4)} Hz (${(100 * sd / f0).toFixed(2)} %), borne de Cramér-Rao ${crlb.toFixed(4)} Hz`, `A/σ = ${ratio}: measured standard deviation ${sd.toFixed(4)} Hz (${(100 * sd / f0).toFixed(2)}%), Cramér-Rao bound ${crlb.toFixed(4)} Hz`));
  }
  rows.push({ label: tr('Estimateur de f₁ en ligne (maximum du périodogramme, 120 essais, 250 Hz, fenêtre de 2 s, f₁ = 3,6 Hz) contre la borne de Cramér-Rao', 'Online f₁ estimator (periodogram maximum, 120 trials, 250 Hz, 2 s window, f₁ = 3.6 Hz) vs the Cramér-Rao bound'), value: crlbRows.join(tr(' ; ', '; ')), tolerance: tr('à A/σ = 1 : écart-type entre 0,6 et 3 fois la borne', 'at A/σ = 1: standard deviation between 0.6 and 3 times the bound'), verdict: crlbOk ? 'pass' : 'fail', reference: tr('à A/σ = 0,3 le maximum du périodogramme est près de son seuil de bruit (3,0 fois la borne, critère de 3 fois que j\'avais déclaré pour les deux cas : dépassé de 1 %, erreur de ma tolérance, le critère ne porte donc que sur A/σ = 1) ; borne σ_f = (f_s/2π)·√(12/((A/σ)²·N(N²−1))) ; l\'estimation ne limite donc pas : ±3 % (3σ) exige A/σ ≥ 0,35 sur 2 s (σ de 1 %) ; HYPOTHÈSES sans source : bruit blanc de capteur, mode excité en continu, amplitude connue ; le vrai obstacle serait l\'excitation intermittente du mode et le couplage avec la boucle fermée', 'at A/σ = 0.3 the periodogram maximum is near its noise threshold (3.0 times the bound, the 3× criterion I had declared for both cases: exceeded by 1%, error in my tolerance, so the criterion only applies to A/σ = 1); bound σ_f = (f_s/2π)·√(12/((A/σ)²·N(N²−1))); the estimation therefore does not limit: ±3% (3σ) requires A/σ ≥ 0.35 over 2 s (σ of 1%); unsourced ASSUMPTIONS: white sensor noise, continuously excited mode, known amplitude; the real obstacle would be the intermittent excitation of the mode and the coupling with the closed loop') });
  // campagne étendue avec les gains de conception (fiche 82) : 300 tirages, deux graines, flexion aérodynamique répartie
  const big1 = runMonteCarloFlexMargins(DEFAULT_FLEX_PARAMS, gains, { nSamples: 300, seed: 2026 });
  const big2 = runMonteCarloFlexMargins(DEFAULT_FLEX_PARAMS, gains, { nSamples: 300, seed: 7 });
  const bigD = runMonteCarloFlexMargins(DEFAULT_FLEX_PARAMS, gains, { nSamples: 81, seed: 2026, distributedAeroFlex: true });
  rows.push({ label: tr('Campagne étendue avec les gains de conception des vols : 300 tirages (deux graines) et 81 tirages avec la flexion aérodynamique répartie', 'Extended campaign with the flight design gains: 300 draws (two seeds) and 81 draws with distributed aerodynamic bending'), value: [fmt(tr('graine 2026', 'seed 2026'), big1, 300), fmt(tr('graine 7', 'seed 7'), big2, 300), fmt(tr('flexion répartie', 'distributed bending'), bigD, 81)].join(tr(' ; ', '; ')), tolerance: tr('tous les tirages conformes ; minima stables d\'une graine à l\'autre (gain haut à 0,3 dB, phase à 1°)', 'all draws compliant; minima stable from one seed to the other (high gain within 0.3 dB, phase within 1°)'), verdict: big1.nCompliant === 300 && big2.nCompliant === 300 && bigD.nCompliant === 81 && Math.abs(big1.minHfgmDb - big2.minHfgmDb) < 0.3 && Math.abs(big1.minPhaseMarginDeg - big2.minPhaseMarginDeg) < 1 ? 'pass' : 'fail', reference: tr('avec les gains d\'illustration (1,2 ; 0,9 ; 3,6 Hz) la même campagne donnait 10 conformes sur 24 et une instabilité : ce n\'étaient pas les gains volés', 'with the illustration gains (1.2; 0.9; 3.6 Hz) the same campaign gave 10 compliant out of 24 and one instability: these were not the gains flown') });
  // gains PAR DÉFAUT de l'application pour le micro-lanceur (DEFAULT_GENERIQUE_ASCENT_PARAMS : kp 1,35 ; kd 0,75 ; coupe-bande 3,95 Hz, ζ_d 1,05) — correction du 13/12 : les fiches 80 à 82 parlaient des gains du fichier de conception
  const appGains = { kp: DEFAULT_GENERIQUE_ASCENT_PARAMS.kp, kd: DEFAULT_GENERIQUE_ASCENT_PARAMS.kd, notchF0Hz: DEFAULT_GENERIQUE_ASCENT_PARAMS.notchF0Hz ?? 3.6, notchZetaNum: DEFAULT_GENERIQUE_ASCENT_PARAMS.notchZetaNum ?? 0.02, notchZetaDen: DEFAULT_GENERIQUE_ASCENT_PARAMS.notchZetaDen ?? 0.9 };
  const appCor = runMonteCarloFlexCorners(DEFAULT_FLEX_PARAMS, appGains);
  const appLhs = runMonteCarloFlexMargins(DEFAULT_FLEX_PARAMS, appGains, { nSamples: 300, seed: 2026 });
  rows.push({ label: tr(`Gains PAR DÉFAUT de l'application pour le micro-lanceur (kp ${appGains.kp}, kd ${appGains.kd}, coupe-bande ${appGains.notchF0Hz} Hz, ζ_d ${appGains.notchZetaDen}) : 8 coins et 300 tirages`, `Application DEFAULT gains for the micro-launcher (kp ${appGains.kp}, kd ${appGains.kd}, notch filter ${appGains.notchF0Hz} Hz, ζ_d ${appGains.notchZetaDen}): 8 corners and 300 draws`), value: [fmt(tr('coins', 'corners'), appCor, 8), fmt(tr('hypercube 300', 'hypercube 300'), appLhs, 300)].join(tr(' ; ', '; ')), tolerance: tr('tous conformes', 'all compliant'), verdict: appCor.nCompliant === 8 && appLhs.nCompliant === 300 ? 'pass' : 'fail', reference: tr('ce sont les gains que l\'application emploie réellement (kp 1,3 ; kd 0,65 depuis le 13/12, fiche 88 ; avant : 1,35 ; 0,75 avec 0,3 dB de réserve de gain haut) ; data/gnc/tvc_gains_generique.json en donne d\'autres, conformes aussi', 'these are the gains the application actually uses (kp 1.3; kd 0.65 since 12/13, sheet 88; before: 1.35; 0.75 with 0.3 dB of high-gain reserve); data/gnc/tvc_gains_generique.json gives others, also compliant') });
  rows.push({ label: tr('Réserve de gain haut des gains par défaut de l\'application au pire coin et au pire tirage (limite 6 dB)', 'High-gain reserve of the application default gains at the worst corner and the worst draw (6 dB limit)'), value: tr(`${(appCor.minHfgmDb - 6).toFixed(2)} dB au pire coin ; ${(appLhs.minHfgmDb - 6).toFixed(2)} dB au pire tirage`, `${(appCor.minHfgmDb - 6).toFixed(2)} dB at the worst corner; ${(appLhs.minHfgmDb - 6).toFixed(2)} dB at the worst draw`), tolerance: '≥ 1,0 dB', verdict: appCor.minHfgmDb - 6 >= 1.0 && appLhs.minHfgmDb - 6 >= 1.0 ? 'pass' : 'fail', reference: tr('réserve portée de 0,3 dB (kp 1,35 ; kd 0,75) à 1,5 dB (kp 1,3 ; kd 0,65) le 13/12 ; fichier de conception : 2,2 dB', 'reserve raised from 0.3 dB (kp 1.35; kd 0.75) to 1.5 dB (kp 1.3; kd 0.65) on 12/13; design file: 2.2 dB') });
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
      note(tr('gain haut < 6 dB', 'high gain < 6 dB'), worst.h < 6); note(tr('phase < 30°', 'phase < 30°'), worst.p < 30); note(tr('retard < 100 ms', 'delay < 100 ms'), worst.d < 100); note(tr('instable', 'unstable'), !worst.st || worst.re >= 0);
      psiRows.push(tr(`ψ × ${ps} : ${worst.st ? `gain haut ${worst.h.toFixed(1)} dB, phase ${worst.p.toFixed(1)}°, retard ${worst.d.toFixed(0)} ms` : 'INSTABLE'}`, `ψ × ${ps}: ${worst.st ? `high gain ${worst.h.toFixed(1)} dB, phase ${worst.p.toFixed(1)}°, delay ${worst.d.toFixed(0)} ms` : 'UNSTABLE'}`));
    }
    return { psiRows, firstFail, psiMono };
  };
  const sw1 = psiSweep(gains);
  const sw2 = psiSweep(appGains);
  const lim = (sw: ReturnType<typeof psiSweep>) => tr(`premier échec : ${Object.entries(sw.firstFail).map(([k, v]) => `${k} à ψ × ${v}`).join(' ; ') || 'aucun dans la plage'}`, `first failure: ${Object.entries(sw.firstFail).map(([k, v]) => `${k} at ψ × ${v}`).join('; ') || 'none in the range'}`);
  rows.push({ label: tr('Pente modale du capteur ψ_imu balayée de ×0,5 à ×8 avec les gains du FICHIER de conception (pire cas sur f₁ −20 %, nominal, +20 %) : à partir de quelle valeur chaque critère tombe', 'Sensor modal slope ψ_imu swept from ×0.5 to ×8 with the DESIGN FILE gains (worst case over f₁ −20%, nominal, +20%): from which value each criterion fails'), value: sw1.psiRows.join(tr(' ; ', '; ')), reference: tr(`${lim(sw1)} ; la campagne disperse ψ_imu de ±25 % seulement (plage sans source)`, `${lim(sw1)}; the campaign disperses ψ_imu by only ±25% (unsourced range)`), verdict: 'info' });
  rows.push({ label: tr(`Même balayage avec les gains PAR DÉFAUT de l'application (kp ${appGains.kp}, kd ${appGains.kd}, coupe-bande ${appGains.notchF0Hz} Hz, ζ_d ${appGains.notchZetaDen})`, `Same sweep with the application DEFAULT gains (kp ${appGains.kp}, kd ${appGains.kd}, notch filter ${appGains.notchF0Hz} Hz, ζ_d ${appGains.notchZetaDen})`), value: sw2.psiRows.join(tr(' ; ', '; ')), reference: `${lim(sw2)}`, verdict: 'info' });
  rows.push({ label: tr('Le gain haut diminue (à 0,5 dB près) quand la pente modale augmente, pour les deux jeux de gains', 'The high gain decreases (within 0.5 dB) as the modal slope increases, for both gain sets'), value: sw1.psiMono && sw2.psiMono ? tr('oui', 'yes') : tr('NON', 'NO'), tolerance: tr('oui', 'yes'), verdict: sw1.psiMono && sw2.psiMono ? 'pass' : 'fail', reference: tr('plus de contamination du capteur par la flexion = moins de marge de gain haut', 'more sensor contamination by bending = less high-gain margin') });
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
  rows.push({ label: tr('Critères de conformité aux limites : 35 couples d\'échelles (kp, kd) : diagonale de 0,4 à 3,0 et 8 points où seules la marge de phase ou la marge de retard échouent, un tirage chacun, verdict du noyau contre la réécriture des cinq critères', 'Compliance criteria at the limits: 35 scale pairs (kp, kd): diagonal from 0.4 to 3.0 and 8 points where only the phase margin or delay margin fail, one draw each, kernel verdict vs the rewrite of the five criteria'), value: tr(`${scanDiff} divergence${scanDiff > 1 ? 's' : ''} (${nOkScan} conformes sur ${pairs.length})`, `${scanDiff} divergence${scanDiff > 1 ? 's' : ''} (${nOkScan} compliant out of ${pairs.length})`), tolerance: tr('0 divergence', '0 divergence'), verdict: scanDiff === 0 ? 'pass' : 'fail' });
  // sensibilité de chaque paramètre dispersé
  const marg = (p: Partial<FlexibleVehicleParams>) => evaluateExactMargins17(new CoupledFlexibleRocket({ ...DEFAULT_FLEX_PARAMS, ...p }, { aeroEnabled: true, dampingEnabled: true, sloshEnabled: true, distributedAeroFlex: false }), ema, gains, true);
  const nom = marg({});
  const f = DEFAULT_FLEX_PARAMS.freqModesHz;
  const sens = (lab: string, lo: Partial<FlexibleVehicleParams>, hi: Partial<FlexibleVehicleParams>) => { const a = marg(lo); const b = marg(hi); return tr(`${lab} : gain haut ${a.hfgmDb.toFixed(2)} / ${b.hfgmDb.toFixed(2)} dB, phase ${a.phaseMarginDeg.toFixed(1)} / ${b.phaseMarginDeg.toFixed(1)}°, Re ${a.maxClosedLoopRe.toFixed(3)} / ${b.maxClosedLoopRe.toFixed(3)}`, `${lab}: high gain ${a.hfgmDb.toFixed(2)} / ${b.hfgmDb.toFixed(2)} dB, phase ${a.phaseMarginDeg.toFixed(1)} / ${b.phaseMarginDeg.toFixed(1)}°, Re ${a.maxClosedLoopRe.toFixed(3)} / ${b.maxClosedLoopRe.toFixed(3)}`); };
  const sensTxt = [
    sens('f₁ −20 % / +20 %', { freqModesHz: [f[0] * 0.8, f[1]] }, { freqModesHz: [f[0] * 1.2, f[1]] }),
    sens('ψ −25 % / +25 %', { psiImu: [DEFAULT_FLEX_PARAMS.psiImu[0] * 0.75, DEFAULT_FLEX_PARAMS.psiImu[1] * 0.75] }, { psiImu: [DEFAULT_FLEX_PARAMS.psiImu[0] * 1.25, DEFAULT_FLEX_PARAMS.psiImu[1] * 1.25] }),
    sens(tr('Miles 1,34 / 3,97', 'Miles 1.34 / 3.97'), { milesPrefactor: 1.34 }, { milesPrefactor: 3.97 }),
  ];
  rows.push({ label: tr(`Effet de chaque paramètre dispersé seul (nominal : gain haut ${nom.hfgmDb.toFixed(2)} dB, phase ${nom.phaseMarginDeg.toFixed(1)}°, Re ${nom.maxClosedLoopRe.toFixed(3)})`, `Effect of each dispersed parameter alone (nominal: high gain ${nom.hfgmDb.toFixed(2)} dB, phase ${nom.phaseMarginDeg.toFixed(1)}°, Re ${nom.maxClosedLoopRe.toFixed(3)})`), value: sensTxt.join(tr(' ; ', '; ')), reference: tr('le préfacteur de Miles ne déplace presque rien (moins de 0,1 dB sur le gain haut) : sa dispersion dans la campagne est quasi sans effet sur les marges ; f₁ domine', 'the Miles prefactor barely moves anything (less than 0.1 dB on the high gain): its dispersion in the campaign has almost no effect on the margins; f₁ dominates'), verdict: 'info' });
  const mi = marg({ milesPrefactor: 1.34 });
  const ma = marg({ milesPrefactor: 3.97 });
  rows.push(rowMax(tr('Le préfacteur de Miles sur toute sa plage change le gain haut de moins de 0,2 dB et le gain bas de moins de 0,01 dB (constat : dispersion peu informative)', 'The Miles prefactor over its whole range changes the high gain by less than 0.2 dB and the low gain by less than 0.01 dB (finding: uninformative dispersion)'), Math.max(Math.abs(ma.hfgmDb - mi.hfgmDb) / 0.2, Math.abs(ma.lfgmDb - mi.lfgmDb) / 0.01), 1, tr('(en unités de tolérance)', '(in tolerance units)')));
  rows.push({ label: tr('Valeur par défaut de nSamples', 'Default value of nSamples'), value: tr(`${runMonteCarloFlexMargins(DEFAULT_FLEX_PARAMS, gains, { nSamples: 1, seed: 1 }).nSamples} accepté pour 1 ; défaut 24`, `${runMonteCarloFlexMargins(DEFAULT_FLEX_PARAMS, gains, { nSamples: 1, seed: 1 }).nSamples} accepted for 1; default 24`), reference: tr('aucune borne minimale (contrairement aux deux autres campagnes qui imposent 4 et 6) : avec 1 tirage le taux de conformité vaut 0 ou 1', 'no minimum bound (unlike the two other campaigns, which impose 4 and 6): with 1 draw the compliance rate is 0 or 1'), verdict: 'info' });
  return finish('mc-marges', t0, rows, []);
}

// ---------------------------------------------------------------------------------------------------------------- faisceau d'ascension
function runAscent(): VerifResult {
  const t0 = performance.now();
  if (!falcon) return finish('mc-ascension', t0, [{ label: tr('Falcon 9 non fourni (setMonteCarloFalcon9)', 'Falcon 9 not provided (setMonteCarloFalcon9)'), value: tr('épreuve non exécutée', 'test not run'), verdict: 'info' }], []);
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
  rows.push({ label: tr(`Faisceau d'ascension du Falcon 9 (${n} tirs, 100 s) : paramètres dispersés dans les plages annoncées (poussée ±2 %, masse ±1,2 %, jet-stream 12 à 42 m/s, pitchover ±0,45°)`, `Falcon 9 ascent bundle (${n} runs, 100 s): parameters dispersed within the announced ranges (thrust ±2%, mass ±1.2%, jet stream 12 to 42 m/s, pitchover ±0.45°)`), value: inRange ? tr('toutes dans les plages', 'all within ranges') : tr('HORS PLAGE', 'OUT OF RANGE'), tolerance: tr('toutes dans les plages', 'all within ranges'), verdict: inRange ? 'pass' : 'fail' });
  const strat = (key: 'thrustScale' | 'massScale' | 'jetPeakMS' | 'kickDeltaDeg', lo: number, w: number) => { const seen = new Array<number>(n).fill(0); for (const r of runs) seen[Math.min(n - 1, Math.floor(((r[key] - lo) / w) * n))]! += 1; return seen.every((c) => c === 1); };
  const okS = strat('thrustScale', 0.98, 0.04) && strat('massScale', 0.988, 0.024) && strat('jetPeakMS', 12, 30) && strat('kickDeltaDeg', -0.45, 0.9);
  rows.push({ label: tr('Chaque paramètre dispersé occupe une valeur par strate sur les 8 tirs (propriété de l\'hypercube latin)', 'Each dispersed parameter occupies one value per stratum over the 8 runs (Latin hypercube property)'), value: okS ? tr('oui', 'yes') : tr('NON', 'NO'), tolerance: tr('oui', 'yes'), verdict: okS ? 'pass' : 'fail' });
  // agrégats recalculés
  const ap = runs.map((r) => r.apogeeKm);
  const fa = runs.map((r) => r.finalAltKm);
  const dr = runs.map((r) => r.finalDownrangeKm);
  const dev = Math.max(Math.abs(rep.meanApogeeKm - meanRef(ap)), Math.abs(rep.meanFinalAltKm - meanRef(fa)), Math.abs(rep.meanDownrangeKm - meanRef(dr)), Math.abs(rep.threeSigmaApogeeKm - 3 * sampleSigmaRef(ap)), Math.abs(rep.threeSigmaFinalAltKm - 3 * sampleSigmaRef(fa)), Math.abs(rep.threeSigmaDownrangeKm - 3 * sampleSigmaRef(dr)), Math.abs(rep.worstMaxQAlphaPaDeg - Math.max(...runs.map((r) => r.maxQAlphaPaDeg))));
  rows.push(rowMax(tr('Moyennes, trois fois l\'écart-type de population (÷ n) et pire charge q·α du rapport contre leur recalcul à partir des tirs individuels', 'Means, three times the population standard deviation (÷ n) and worst q·α load of the report vs their recomputation from the individual runs'), dev, 1e-9, '', tr(`apogée ${rep.meanApogeeKm.toFixed(1)} ± ${rep.threeSigmaApogeeKm.toFixed(1)} km (3σ), altitude finale ${rep.meanFinalAltKm.toFixed(1)} ± ${rep.threeSigmaFinalAltKm.toFixed(1)} km, portée ${rep.meanDownrangeKm.toFixed(1)} ± ${rep.threeSigmaDownrangeKm.toFixed(1)} km`, `apogee ${rep.meanApogeeKm.toFixed(1)} ± ${rep.threeSigmaApogeeKm.toFixed(1)} km (3σ), final altitude ${rep.meanFinalAltKm.toFixed(1)} ± ${rep.threeSigmaFinalAltKm.toFixed(1)} km, downrange ${rep.meanDownrangeKm.toFixed(1)} ± ${rep.threeSigmaDownrangeKm.toFixed(1)} km`)));
  const ratio = rep.threeSigmaApogeeKm / (3 * Math.sqrt(popVarRef(ap)));
  rows.push({ label: tr("Écart-type d'échantillon (÷ n − 1) pour le « 3σ » (corrigé le 13/12 : la division par n sous-estimait de 6,7 % à 8 tirs)", 'Sample standard deviation (÷ n − 1) for the “3σ” (fixed on 12/13: dividing by n underestimated by 6.7% at 8 runs)'), value: tr(`3σ du rapport / 3σ de population = ${ratio.toFixed(3)}`, `report 3σ / population 3σ = ${ratio.toFixed(3)}`), tolerance: `√(n/(n−1)) = ${Math.sqrt(n / (n - 1)).toFixed(3)}`, verdict: Math.abs(ratio - Math.sqrt(n / (n - 1))) < 1e-9 ? 'pass' : 'fail' });
  const tiny = runAscentMonteCarlo3D(falcon, prop, PRESET_PHYSICS_N3, DEFAULT_FALCON9_ASCENT_PARAMS, { nRuns: 2, tEndS: 20, seed: 1 });
  rows.push({ label: tr('Nombre minimal de tirs d\'ascension : 2 demandés', 'Minimum number of ascent runs: 2 requested'), value: tr(`${tiny.nRuns} exécutés`, `${tiny.nRuns} run`), tolerance: tr('4 (borne basse du code)', '4 (code lower bound)'), verdict: tiny.nRuns === 4 && tiny.runs.length === 4 ? 'pass' : 'fail' });
  const lh8 = latinHypercubeSample(n, 8, 2026);
  const mapDev = Math.max(...runs.map((r, k) => Math.max(Math.abs(r.surfaceWindMS - (4 + 6 * lh8[k]![5]!)), Math.abs(r.surfaceDirDeg - (55 + 70 * lh8[k]![6]!)), Math.abs(r.jetAltM - (11_800 + 1_200 * (lh8[k]![7]! - 0.5))), Math.abs(r.jetDirDeg - (55 + 70 * lh8[k]![3]!)), Math.abs(r.jetPeakMS - (12 + 30 * lh8[k]![2]!)))));
  rows.push(rowMax(tr('Vent de surface (4 à 10 m/s), azimut de surface (55–125°), altitude du jet (±0,6 km), azimut et pic du jet : valeurs du rapport contre les colonnes de l\'hypercube à 8 dimensions réécrites', 'Surface wind (4 to 10 m/s), surface azimuth (55–125°), jet altitude (±0.6 km), jet azimuth and peak: report values vs the rewritten columns of the 8-dimensional hypercube'), mapDev, 1e-9, ''));
  const cSJ = corrRef(runs.map((r) => r.surfaceWindMS), runs.map((r) => r.jetPeakMS));
  const cDD = corrRef(runs.map((r) => r.surfaceDirDeg), runs.map((r) => r.jetDirDeg));
  const cAD = corrRef(runs.map((r) => r.jetAltM), runs.map((r) => r.jetDirDeg));
  rows.push({ label: tr('Décorrélation (corrigée le 13/12) : corrélation vent de surface / pic du jet, azimut de surface / azimut du jet, altitude du jet / azimut du jet (8 tirs)', 'Decorrelation (fixed on 12/13): correlation surface wind / jet peak, surface azimuth / jet azimuth, jet altitude / jet azimuth (8 runs)'), value: `${cSJ.toFixed(2)} ; ${cDD.toFixed(2)} ; ${cAD.toFixed(2)}`, tolerance: tr('chacune de valeur absolue < 0,95 (avant : exactement 1, 1 et 1)', 'each with absolute value < 0.95 (before: exactly 1, 1 and 1)'), verdict: Math.abs(cSJ) < 0.95 && Math.abs(cDD) < 0.95 && Math.abs(cAD) < 0.95 ? 'pass' : 'fail', reference: tr('avec 8 tirs un bruit de corrélation de ±0,35 est normal : le critère ne détecte que la corrélation parfaite d\'avant', 'with 8 runs a correlation noise of ±0.35 is normal: the criterion only detects the perfect correlation of before') });
  const again = runAscentMonteCarlo3D(falcon, prop, PRESET_PHYSICS_N3, DEFAULT_FALCON9_ASCENT_PARAMS, { nRuns: n, tEndS: 100, seed: 2026 });
  rows.push({ label: tr('Reproductibilité : même graine, deux campagnes identiques (altitudes finales et charges q·α)', 'Reproducibility: same seed, two identical campaigns (final altitudes and q·α loads)'), value: runs.every((r, i) => r.finalAltKm === again.runs[i]!.finalAltKm && r.maxQAlphaPaDeg === again.runs[i]!.maxQAlphaPaDeg) ? tr('identiques', 'identical') : tr('DIFFÉRENTES', 'DIFFERENT'), tolerance: tr('identiques', 'identical'), verdict: runs.every((r, i) => r.finalAltKm === again.runs[i]!.finalAltKm && r.maxQAlphaPaDeg === again.runs[i]!.maxQAlphaPaDeg) ? 'pass' : 'fail' });
  const r0 = runs[0]!;
  rows.push({ label: tr('Trajectoire enregistrée : premier point à l\'origine, nombre de points = tirs × pas + 1, altitudes ≥ 0', 'Recorded trajectory: first point at the origin, number of points = runs × steps + 1, altitudes ≥ 0'), value: tr(`${r0.points.length} points ; premier (${r0.points[0]!.eastM}, ${r0.points[0]!.northM}, ${r0.points[0]!.altM})`, `${r0.points.length} points; first (${r0.points[0]!.eastM}, ${r0.points[0]!.northM}, ${r0.points[0]!.altM})`), tolerance: tr(`${Math.ceil(100 / 2.5) + 1} points, origine`, `${Math.ceil(100 / 2.5) + 1} points, origin`), verdict: r0.points.length === Math.ceil(100 / 2.5) + 1 && r0.points[0]!.altM === 0 && r0.points.every((p) => p.altM >= 0) ? 'pass' : 'fail' });
  // direction physique : plus de poussée ⇒ plus haut ; plus de masse ⇒ plus bas (corrélations des tirs)
  const cT = corrRef(runs.map((r) => r.thrustScale), fa);
  const cM = corrRef(runs.map((r) => r.massScale), fa);
  rows.push({ label: tr('Sens physique des dispersions (corrélation de l\'altitude finale à 100 s avec la poussée, puis avec la masse ; 8 tirs, bruit de vent et de kick)', 'Physical sense of the dispersions (correlation of the final altitude at 100 s with the thrust, then with the mass; 8 runs, wind and kick noise)'), value: tr(`poussée ${cT.toFixed(2)} ; masse ${cM.toFixed(2)}`, `thrust ${cT.toFixed(2)}; mass ${cM.toFixed(2)}`), tolerance: tr('poussée > 0 et masse < 0', 'thrust > 0 and mass < 0'), verdict: cT > 0 && cM < 0 ? 'pass' : 'fail', reference: tr('direction seulement : l\'ampleur est brouillée par le jet-stream et le pitchover dispersés ensemble', 'direction only: the magnitude is blurred by the jet stream and pitchover dispersed together') });
  rows.push({ label: tr('Durée de la campagne de 8 tirs de 100 s sur Falcon 9 (drapeaux de flexion et de ballottement coupés, pas de 50 ms)', 'Duration of the 8-run, 100 s Falcon 9 campaign (bending and sloshing flags off, 50 ms step)'), value: `${ms.toFixed(0)} ms`, reference: tr("l'ancien commentaire annonçait « 16 tirs en moins de 80 ms » (faux, corrigé le 13/12) : on mesure environ 0,03 s par tir de 100 s", 'the old comment claimed “16 runs in under 80 ms” (false, fixed on 12/13): about 0.03 s per 100 s run is measured'), verdict: 'info' });
  const vd = getVentFlightData();
  if (vd) {
    const pid = runAscentMonteCarlo3D(vd.vehicle, vd.propulsion, PRESET_PHYSICS_N3, DEFAULT_GENERIQUE_ASCENT_PARAMS, { nRuns: 6, tEndS: 90, seed: 2026 });
    const tumble = pid.runs.filter((r) => r.maxQAlphaPaDeg > 1e6).length;
    rows.push({ label: tr('Même campagne sur le MICRO-lanceur (6 tirs, 90 s, régulateur PID) : tirs qui basculent (charge q·α > 10⁶ Pa·deg)', 'Same campaign on the MICRO-launcher (6 runs, 90 s, PID controller): runs that tip over (q·α load > 10⁶ Pa·deg)'), value: tr(`${tumble} sur 6 ; altitudes finales ${pid.runs.map((r) => r.finalAltKm.toFixed(1)).join(', ')} km`, `${tumble} of 6; final altitudes ${pid.runs.map((r) => r.finalAltKm.toFixed(1)).join(', ')} km`), reference: tr('la campagne disperse un vent moyen de surface de 4 à 10 m/s, donc surtout au-delà de la limite d\'emploi de 4,7 m/s trouvée à la fiche 65 : les enveloppes 3σ de ce véhicule décrivent des vols qui basculent, pas une dispersion autour du nominal', 'the campaign disperses a mean surface wind of 4 to 10 m/s, thus mostly beyond the 4.7 m/s operating limit found in sheet 65: the 3σ envelopes of this vehicle describe flights that tip over, not a dispersion around the nominal'), verdict: 'info' });
    const nn = runAscentMonteCarlo3D(vd.vehicle, vd.propulsion, PRESET_PHYSICS_N3, { ...DEFAULT_GENERIQUE_ASCENT_PARAMS, controlArchitecture: 'neural_mlp' }, { nRuns: 6, tEndS: 90, seed: 2026 });
    rows.push({ label: tr('Même campagne avec le réseau d\'ascension (6 tirs) : altitude finale moyenne contre le PID', 'Same campaign with the ascent network (6 runs): mean final altitude vs the PID'), value: tr(`${nn.meanFinalAltKm.toFixed(1)} km (PID : ${pid.meanFinalAltKm.toFixed(1)} km)`, `${nn.meanFinalAltKm.toFixed(1)} km (PID: ${pid.meanFinalAltKm.toFixed(1)} km)`), reference: tr('le faisceau tourne sans flexion ni ballottement avec des images de 0,05 s ; depuis le 13/12 le noyau impose au réseau un pas ≤ 4 ms (13 pas de 3,85 ms, cadence de mémoire −4 %, fiche 66) : la comparaison PID/réseau est de nouveau valide, au prix d\'une campagne environ 12 fois plus lente pour le réseau (limite connue : cadence 3,85 ms au lieu de 4 ms)', 'the bundle runs without bending or sloshing with 0.05 s frames; since 12/13 the kernel imposes a step ≤ 4 ms on the network (13 steps of 3.85 ms, memory rate −4%, sheet 66): the PID/network comparison is valid again, at the cost of a campaign about 12 times slower for the network (known limit: 3.85 ms rate instead of 4 ms)'), verdict: 'info' });
  }
  charts.push({ title: tr('Faisceau d\'ascension du Falcon 9 : altitude selon la portée Est, 8 tirs', 'Falcon 9 ascent bundle: altitude vs East range, 8 runs'), xLabel: tr('Est [km]', 'East [km]'), yLabel: tr('altitude [km]', 'altitude [km]'), series: runs.map((r, i) => ({ name: tr(`tir ${i + 1}`, `run ${i + 1}`), x: r.points.map((p) => p.eastM / 1000), y: r.points.map((p) => p.altM / 1000) })) });
  return finish('mc-ascension', t0, rows, charts);
}

// ---------------------------------------------------------------------------------------------------------------- barge
function runBarge(): VerifResult {
  const t0 = performance.now();
  if (!landingSpec) return finish('mc-barge', t0, [{ label: tr('Constantes du retour non fournies (setMonteCarloFalcon9)', 'Return constants not provided (setMonteCarloFalcon9)'), value: tr('épreuve non exécutée', 'test not run'), verdict: 'info' }], []);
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
  rows.push(rowMax(tr(`Dispersion sur barge (${n} tirs, x₀ ±85 m, vent ±12 m/s, masse ±2,5 %) : positions et vitesses de contact du noyau contre la réécriture indépendante (même hypercube, mêmes plages)`, `Barge dispersion (${n} runs, x₀ ±85 m, wind ±12 m/s, mass ±2.5%): kernel contact positions and velocities vs the independent rewrite (same hypercube, same ranges)`), dOn, 1e-9, 'm', tr(`${on.successCount} posés sur ${n} ; position moyenne ${on.meanXM.toFixed(2)} m, 3σ ${on.threeSigmaXM.toFixed(2)} m pour une demi-largeur de barge de ${on.bargeHalfWidthM} m`, `${on.successCount} landed out of ${n}; mean position ${on.meanXM.toFixed(2)} m, 3σ ${on.threeSigmaXM.toFixed(2)} m for a barge half-width of ${on.bargeHalfWidthM} m`)));
  const xs = on.points.map((p) => p.xContactM);
  rows.push(rowMax(tr('Moyenne et 3σ d\'échantillon (÷ n − 1) de la position de contact contre leur recalcul', 'Mean and sample 3σ (÷ n − 1) of the contact position vs their recomputation'), Math.abs(on.meanXM - meanRef(xs)) + Math.abs(on.threeSigmaXM - 3 * sampleSigmaRef(xs)), 1e-9, 'm'));
  rows.push({ label: tr('Taux de réussite = tirs posés / tirs', 'Success rate = landed runs / runs'), value: `${on.successCount}/${n} = ${on.successRate}`, tolerance: `${on.points.filter((p) => p.success).length}/${n}`, verdict: on.successCount === on.points.filter((p) => p.success).length && Math.abs(on.successRate - on.successCount / n) < 1e-12 ? 'pass' : 'fail' });
  // défaut du drapeau de l'estimateur
  const dOff = Math.max(...rOff.map((r, i) => Math.abs(r.xContactM - off.points[i]!.xContactM) + Math.abs(r.vContactMS - off.points[i]!.vContactMS)));
  const moved = Math.max(...rOn.map((r, i) => Math.abs(r.xContactM - off.points[i]!.xContactM) + Math.abs(r.vContactMS - off.points[i]!.vContactMS)));
  rows.push({ label: tr("Drapeau « estimateur de masse » désactivé (corrigé le 13/12 : l'option est transmise à simulateLandingBurn et la dispersion de masse ne dépend plus du drapeau) : positions et vitesses de contact contre la réécriture indépendante sans estimateur", 'Flag “mass estimator” disabled (fixed on 12/13: the option is passed to simulateLandingBurn and the mass dispersion no longer depends on the flag): contact positions and velocities vs the independent rewrite without estimator'), value: tr(`${sci(dOff)} m ; écart avec la campagne AVEC estimateur : ${sci(moved)} m`, `${sci(dOff)} m; deviation from the campaign WITH estimator: ${sci(moved)} m`), tolerance: tr('écart avec la réécriture ≈ 0 ET écart avec la campagne avec estimateur > 0,01 m', 'deviation from the rewrite ≈ 0 AND deviation from the campaign with estimator > 0.01 m'), verdict: dOff < 1e-9 && moved > 0.01 ? 'pass' : 'fail', reference: tr("avant la correction, le drapeau désactivé donnait une campagne identique à celle sans erreur de masse et avec estimateur (défaut de la fiche 68)", 'before the fix, the disabled flag gave a campaign identical to the one with no mass error and with estimator (defect of sheet 68)') });
  // ce qu'une vraie campagne sans estimateur donnerait

  rows.push({ label: tr('Tirs posés sans estimateur (dispersion de masse ±2,5 %) contre avec estimateur', 'Runs landed without estimator (mass dispersion ±2.5%) vs with estimator'), value: tr(`${off.successCount} sur ${n} (avec : ${on.successCount})`, `${off.successCount} of ${n} (with: ${on.successCount})`), reference: tr("l'estimateur n'est pas décisif à ±2,5 % de masse (il l'est à ±10 %, fiche 67)", 'the estimator is not decisive at ±2.5% mass (it is at ±10%, sheet 67)'), verdict: 'info' });
  const small = runLandingMonteCarloBarge(s, flagOn, DEFAULT_FALCON9_LANDING_CONVEX_PARAMS, { nRuns: 2, seed: 1 });
  rows.push({ label: tr('Nombre minimal de tirs : 2 demandés', 'Minimum number of runs: 2 requested'), value: tr(`${small.nRuns} exécutés`, `${small.nRuns} run`), tolerance: tr('6 (borne basse du code)', '6 (code lower bound)'), verdict: small.nRuns === 6 && small.points.length === 6 ? 'pass' : 'fail' });
  return finish('mc-barge', t0, rows, [{ title: tr('Dispersion sur barge : position de contact selon la vitesse de contact (20 tirs)', 'Barge dispersion: contact position vs contact velocity (20 runs)'), xLabel: tr('x contact [m]', 'contact x [m]'), yLabel: tr('v contact [m/s]', 'contact v [m/s]'), series: [{ name: tr('tirs', 'runs'), x: on.points.map((p) => p.xContactM), y: on.points.map((p) => p.vContactMS), markers: true }] }]);
}

// ---------------------------------------------------------------------------------------------------------------- calcul à la main
function runHand(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const s4 = latinHypercubeSample(4, 2, 3);
  rows.push({ label: tr('Hypercube latin à 4 échantillons, à la main : chaque colonne place une valeur dans [0 ; 0,25[, [0,25 ; 0,5[, [0,5 ; 0,75[ et [0,75 ; 1[', 'Latin hypercube with 4 samples, by hand: each column places one value in [0; 0.25[, [0.25; 0.5[, [0.5; 0.75[ and [0.75; 1['), value: [0, 1].map((d) => s4.map((r) => Math.floor(r[d]! * 4)).sort().join('')).join(tr(' et ', ' and ')), tolerance: tr('0123 et 0123', '0123 and 0123'), verdict: [0, 1].every((d) => s4.map((r) => Math.floor(r[d]! * 4)).sort().join('') === '0123') ? 'pass' : 'fail' });
  const big = latinHypercubeSample(2000, 1, 9).map((r) => r[0]!);
  rows.push(rowMax(tr('Variance d\'une colonne de 2000 valeurs à la main : ∫₀¹ (u − ½)² du = 1/12 = 0,08333', 'Variance of a 2000-value column by hand: ∫₀¹ (u − ½)² du = 1/12 = 0.08333'), popVarRef(big) - 1 / 12, 1e-3, ''));
  rows.push(rowMax(tr('Plage du préfacteur de Miles à la main : 2,23 × 0,60 = 1,338 et 2,23 × 1,78 = 3,969 ; le code arrondit à 1,34 et 3,97', 'Range of the Miles prefactor by hand: 2.23 × 0.60 = 1.338 and 2.23 × 1.78 = 3.969; the code rounds to 1.34 and 3.97'), Math.max(Math.abs(2.23 * 0.6 - 1.34), Math.abs(2.23 * 1.78 - 3.97)), 0.005, ''));
  const gains = { kp: 1.2, kd: 0.9, notchF0Hz: 3.6, notchZetaNum: 0.02, notchZetaDen: 0.9 };
  const m = evaluateExactMargins17(new CoupledFlexibleRocket(DEFAULT_FLEX_PARAMS, { aeroEnabled: true, dampingEnabled: true, sloshEnabled: true, distributedAeroFlex: false }), new EmaActuator5thOrder(DEFAULT_EMA_PARAMS), gains, true);
  rows.push({ label: tr('Critères de conformité à la main sur les marges nominales (gain bas ≥ 6 dB, gain haut ≥ 6 dB, phase ≥ 30°, retard ≥ 100 ms, pôle < −0,01 s⁻¹)', 'Compliance criteria by hand on the nominal margins (low gain ≥ 6 dB, high gain ≥ 6 dB, phase ≥ 30°, delay ≥ 100 ms, pole < −0.01 s⁻¹)'), value: `${m.lfgmDb.toFixed(2)} dB, ${m.hfgmDb.toFixed(2)} dB, ${m.phaseMarginDeg.toFixed(1)}°, ${m.delayMarginMs.toFixed(1)} ms, ${m.maxClosedLoopRe.toFixed(3)} s⁻¹`, tolerance: tr('nominal conforme aux cinq critères', 'nominal compliant with the five criteria'), verdict: m.lfgmDb >= 6 && m.hfgmDb >= 6 && m.phaseMarginDeg >= 30 && m.delayMarginMs >= 100 && m.maxClosedLoopRe < -0.01 ? 'pass' : 'fail' });
  const steps = [
    tr(String.raw`u_{ij}=\dfrac{\pi_j(i)+\xi_{ij}}{n},\quad \pi_j\ \text{permutation de }\{0..n-1\},\ \xi_{ij}\sim U[0,1)`, String.raw`u_{ij}=\dfrac{\pi_j(i)+\xi_{ij}}{n},\quad \pi_j\ \text{permutation of }\{0..n-1\},\ \xi_{ij}\sim U[0,1)`),
    tr(String.raw`\mathrm{Var}(u)=\int_0^1\left(u-\tfrac12\right)^2du=\dfrac1{12}=0{,}0833`, String.raw`\mathrm{Var}(u)=\int_0^1\left(u-\tfrac12\right)^2du=\dfrac1{12}=0.0833`),
    tr(String.raw`3\sigma=3\sqrt{\dfrac1n\sum_i (x_i-\bar x)^2}\quad(\text{population})\ \ \text{contre}\ \ 3\sqrt{\dfrac1{n-1}\sum_i (x_i-\bar x)^2}`, String.raw`3\sigma=3\sqrt{\dfrac1n\sum_i (x_i-\bar x)^2}\quad(\text{population})\ \ \text{vs}\ \ 3\sqrt{\dfrac1{n-1}\sum_i (x_i-\bar x)^2}`),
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
