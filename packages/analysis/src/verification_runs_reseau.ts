/**
 * Épreuves du réseau de neurones (fiche 73) : propagation avant, comptage de poids, entraînement supervisé, réseau d'ascension amorcé (coupe-bande et linéarisation), entrées du réseau
 * d'atterrissage. Références dans references_reseau.ts. Types seulement importés de verification_runs.ts.
 */
import { G0, type LandingGuidanceObservation, type NeuralMlpSpec } from '@projetfusee/specs';
import { ASCENT_MLP_E_SCALE, ASCENT_MLP_OMEGA_SCALE, LANDING_MLP_HIDDEN, LANDING_MLP_INPUT_SIZE, LANDING_MLP_OUTPUT_SIZE, NeuralMlpModel, buildSeededAscentMlpSpec, buildSeededLandingMlpSpec, countMlpWeights, fillLandingMlpInputs, trainMlpSupervisedAdam, FLIGHT_STATEFLOW_META } from '@projetfusee/gnc';
import type { VerifChart, VerifResult, VerifRow } from './verification_runs.js';
import { forwardRef, lcg, mlpParamCount } from './references_reseau.js';

const sci = (v: number, d = 3) => (Number.isFinite(v) ? v.toExponential(d) : String(v));
function rowMax(label: string, measured: number, limit: number, unit: string, reference?: string): VerifRow {
  const ok = Math.abs(measured) <= limit;
  const margin = Math.abs(measured) > 0 ? limit / Math.abs(measured) : Infinity;
  return { label, value: `${sci(measured)} ${unit}`.trim(), reference, tolerance: `≤ ${sci(limit, 1)} ${unit}`.trim(), margin: Number.isFinite(margin) ? `×${margin >= 100 ? margin.toExponential(1) : margin.toFixed(1)}` : '∞', verdict: ok ? 'pass' : 'fail' };
}
function toCsv(rows: VerifRow[]): string {
  const lines: string[] = ['# lignes', 'label;valeur;reference;tolerance;marge;verdict'];
  for (const r of rows) lines.push([r.label, r.value, r.reference ?? '', r.tolerance ?? '', r.margin ?? '', r.verdict].join(';'));
  return lines.join('\n');
}
function finish(id: string, t0: number, rows: VerifRow[], charts: VerifChart[], steps: string[] = []): VerifResult {
  const pass = rows.every((r) => r.verdict !== 'fail');
  return { id, rows, charts, steps, pass, ms: Math.round(performance.now() - t0), csv: toCsv(rows) };
}

const randomSpec = (nIn: number, hidden: readonly number[], nOut: number, seed: number, scale = 0.6): NeuralMlpSpec => {
  const r = lcg(seed);
  return { inputSize: nIn, hiddenSizes: hidden, outputSize: nOut, activation: 'tanh', weights: Array.from({ length: mlpParamCount(nIn, hidden, nOut) }, () => scale * (2 * r() - 1)), outputScale: Array.from({ length: nOut }, (_, j) => 0.1 * (j + 1)) };
};

// ---------------------------------------------------------------------------------------------------------------- propagation avant et entraînement
function runForward(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const specs: Array<[string, NeuralMlpSpec]> = [['réseau d\'ascension amorcé (13 → 16 → 10 → 2)', buildSeededAscentMlpSpec({ kp: 1.2, kd: 0.9, ki: 0.06 })], ['réseau d\'atterrissage amorcé (10 → 20 → 14 → 3)', buildSeededLandingMlpSpec()], ['réseau aléatoire (7 → 9 → 5 → 4)', randomSpec(7, [9, 5], 4, 11)], ['réseau à une couche cachée (3 → 4 → 1)', randomSpec(3, [4], 1, 5)]];
  const r = lcg(99);
  for (const [name, spec] of specs) {
    const m = new NeuralMlpModel(spec);
    const out = new Float64Array(spec.outputSize);
    let e = 0;
    for (let n = 0; n < 300; n += 1) {
      const x = Array.from({ length: spec.inputSize }, () => 4 * (r() - 0.5));
      m.forward(Float64Array.from(x), out);
      const ref = forwardRef(spec, x);
      for (let j = 0; j < spec.outputSize; j += 1) e = Math.max(e, Math.abs(out[j]! - ref[j]!));
    }
    rows.push(rowMax(`Propagation avant, ${name} : écart maximal sur 300 entrées aléatoires contre l'écriture indépendante (matrices par couche, tanh cachées, sortie linéaire, échelle de sortie)`, e, 1e-12, ''));
  }
  rows.push({ label: 'Nombre de poids : 13·16 + 16 + 16·10 + 10 + 10·2 + 2 = 416 (ascension) ; 10·20 + 20 + 20·14 + 14 + 14·3 + 3 = 559 (atterrissage), à la main', value: `${countMlpWeights(13, [16, 10], 2)} et ${countMlpWeights(LANDING_MLP_INPUT_SIZE, LANDING_MLP_HIDDEN, LANDING_MLP_OUTPUT_SIZE)}`, tolerance: '416 et 559', verdict: countMlpWeights(13, [16, 10], 2) === 416 && countMlpWeights(LANDING_MLP_INPUT_SIZE, LANDING_MLP_HIDDEN, LANDING_MLP_OUTPUT_SIZE) === 559 ? 'pass' : 'fail' });
  let threw = false;
  try { new NeuralMlpModel({ ...randomSpec(3, [4], 1, 1), weights: [1, 2, 3] }); } catch { threw = true; }
  rows.push({ label: 'Un nombre de poids incohérent est refusé à la construction', value: threw ? 'refusé' : 'ACCEPTÉ', tolerance: 'refusé', verdict: threw ? 'pass' : 'fail' });
  const sp = randomSpec(5, [6], 2, 21);
  const mod = new NeuralMlpModel(sp);
  const oA = new Float64Array(2);
  const oB = new Float64Array(2);
  mod.forward(Float64Array.from([0.3, -0.2]), oA);
  mod.forward(Float64Array.from([0.3, -0.2, 0, 0, 0]), oB);
  rows.push(rowMax('Entrée trop courte (2 valeurs pour 5 attendues) : complétée par des zéros', Math.max(Math.abs(oA[0]! - oB[0]!), Math.abs(oA[1]! - oB[1]!)), 0, ''));
  const doubled = new NeuralMlpModel({ ...sp, outputScale: sp.outputScale.map((v) => 2 * v) });
  doubled.forward(Float64Array.from([0.3, -0.2, 0, 0, 0]), oA);
  rows.push(rowMax('Échelle de sortie doublée : sortie doublée', Math.max(Math.abs(oA[0]! / (2 * oB[0]!) - 1), Math.abs(oA[1]! / (2 * oB[1]!) - 1)), 1e-12, '(relatif)'));
  rows.push({ label: 'Documentation de `forward` (« sortie bornée ») contre le code', value: 'la couche de sortie est LINÉAIRE : la sortie n\'est pas bornée par tanh', reference: 'le commentaire du code et de NeuralMlpSpec.outputScale parle de « sortie bornée tanh [−1, +1] » ; le code applique tanh aux couches cachées seulement ; le braquage est borné plus loin par le régulateur (± β_max)', verdict: 'info' });
  // à la main : un neurone
  const one: NeuralMlpSpec = { inputSize: 2, hiddenSizes: [1], outputSize: 1, activation: 'tanh', weights: [0.5, -0.25, 0.1, 2.0, -0.3], outputScale: [10] };
  const oo = new Float64Array(1);
  new NeuralMlpModel(one).forward(Float64Array.from([1, 2]), oo);
  const hand = 10 * (2.0 * Math.tanh(0.5 * 1 - 0.25 * 2 + 0.1) - 0.3);
  rows.push(rowMax('À la main : réseau 2 → 1 → 1, poids (0,5 ; −0,25), biais 0,1, sortie 2,0 et biais −0,3, échelle 10, entrée (1 ; 2) : 10·(2·tanh(0,1) − 0,3) = −1,0 (calcul : 2 tanh 0,1 = 0,19934)', oo[0]! - hand, 1e-12, ''));
  // entraînement supervisé
  const spec = randomSpec(2, [8], 1, 3, 0.3);
  const rr = lcg(4);
  const samples = Array.from({ length: 200 }, () => { const x = [2 * (rr() - 0.5), 2 * (rr() - 0.5)]; return { x: Float64Array.from(x), yNorm: [0.5 * x[0]! - 0.3 * x[1]!] }; });
  const unit = { ...spec, outputScale: [1] };
  const tr = trainMlpSupervisedAdam(unit, samples, { epochs: 300, seed: 5 });
  const tr2 = trainMlpSupervisedAdam(unit, samples, { epochs: 300, seed: 5 });
  const model = new NeuralMlpModel({ ...unit, weights: tr.weights });
  const mse0 = (() => { const m0 = new NeuralMlpModel(unit); const o = new Float64Array(1); let s = 0; for (const p of samples) { m0.forward(p.x, o); s += (o[0]! - p.yNorm[0]!) ** 2; } return s / samples.length; })();
  const mse = (() => { const o = new Float64Array(1); let s = 0; for (const p of samples) { model.forward(p.x, o); s += (o[0]! - p.yNorm[0]!) ** 2; } return s / samples.length; })();
  rows.push({ label: 'Entraînement supervisé (rétropropagation + Adam, 300 époques) d\'un réseau 2 → 8 → 1 sur la cible linéaire 0,5·x₁ − 0,3·x₂ (200 échantillons) : erreur quadratique moyenne avant et après', value: `${mse0.toExponential(2)} puis ${mse.toExponential(2)} (rapportée par l'entraînement : ${tr.finalMse.toExponential(2)})`, tolerance: 'après < 10⁻³ et < 1 % de l\'erreur initiale', verdict: mse < 1e-3 && mse < 0.01 * mse0 ? 'pass' : 'fail', reference: 'tolérance fixée avant la mesure' });
  rows.push({ label: 'Reproductibilité de l\'entraînement : même graine, mêmes poids au bit près', value: tr.weights.every((w, i) => w === tr2.weights[i]) ? 'identiques' : 'DIFFÉRENTS', tolerance: 'identiques', verdict: tr.weights.every((w, i) => w === tr2.weights[i]) ? 'pass' : 'fail' });
  return finish('nn-forward', t0, rows, [], [String.raw`a^{(l+1)}=\tanh\!\left(W^{(l)}a^{(l)}+b^{(l)}\right)\ (\text{cach\'ees}),\qquad y=s\odot\left(W^{(L)}a^{(L)}+b^{(L)}\right)`]);
}

// ---------------------------------------------------------------------------------------------------------------- réseau d'ascension amorcé
function runAscent(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const kp = 1.2, kd = 0.9, ki = 0.08, bm = 6, f0 = 2.35, zn = 0.018, zd = 1.25, dt = 0.004, amp = 0.02;
  const spec = buildSeededAscentMlpSpec({ kp, kd, ki, betaMaxDeg: bm, notchF0Hz: f0, notchZetaNum: zn, notchZetaDen: zd });
  // filtre classique de référence : proportionnel −kp·e suivi d'un coupe-bande de Tustin
  const run = (fHz: number, noSide: boolean): number => {
    const w = [...spec.weights];
    if (noSide) { w[394 + 4] = 0; w[394 + 5] = 0; }
    const m = new NeuralMlpModel({ ...spec, weights: w });
    const bmR = (bm * Math.PI) / 180;
    const kT = Math.tan(Math.PI * f0 * dt), k2 = kT * kT, ia = 1 / (1 + 2 * zd * kT + k2);
    const b0 = (1 + 2 * zn * kT + k2) * ia, b1 = 2 * (k2 - 1) * ia, b2 = (1 - 2 * zn * kT + k2) * ia;
    const a1 = 2 * (k2 - 1) * ia, a2 = (1 - 2 * zd * kT + k2) * ia;
    const out = new Float64Array(2), outN = new Float64Array(2);
    let e1 = 0, e2 = 0, u1 = 0, u2 = 0, y1 = 0, y2 = 0, maxErr = 0, maxRef = 0;
    for (let k = 0; k < 2500; k += 1) {
      const e = amp * Math.sin(2 * Math.PI * fHz * k * dt);
      const inp = (s: number) => new Float64Array([(s * e) / ASCENT_MLP_E_SCALE, 0, 0, (s * e1) / ASCENT_MLP_E_SCALE, (s * e2) / ASCENT_MLP_E_SCALE, 0, 0, (s * u1) / bmR, (s * u2) / bmR, 0, 0, 0, 0]);
      m.forward(inp(1), out);
      m.forward(inp(-1), outN);
      const u = 0.5 * (out[0]! - outN[0]!);
      const y = b0 * (-kp * e) + b1 * (-kp * e1) + b2 * (-kp * e2) - a1 * y1 - a2 * y2;
      maxErr = Math.max(maxErr, Math.abs(u - y));
      maxRef = Math.max(maxRef, Math.abs(y));
      e2 = e1; e1 = e; u2 = u1; u1 = u; y2 = y1; y1 = y;
    }
    return maxErr / maxRef;
  };
  const errs = [0.3, 2.35, 6].map((f) => run(f, false));
  rows.push(rowMax('Réseau amorcé contre le filtre classique (−kp·e puis coupe-bande de Tustin à 2,35 Hz), signal sinusoïdal à 0,3 ; 2,35 ; 6 Hz, canaux contextuels actifs : écart maximal / amplitude', Math.max(...errs), 0.05, '(relatif)', `mesures : ${errs.map((x) => (100 * x).toFixed(2) + ' %').join(' ; ')} ; le commentaire d'origine du code annonçait ±0,1 % (faux, corrigé à la fiche 52)`));
  const errs2 = [0.3, 2.35, 6].map((f) => run(f, true));
  rows.push(rowMax('Même comparaison sans les canaux contextuels (poids de sortie des deux canaux annulés)', Math.max(...errs2), 0.06, '(relatif)', `mesures : ${errs2.map((x) => (100 * x).toFixed(2) + ' %').join(' ; ')}`));
  rows.push({ label: 'L\'écart à f₀ avec les canaux contextuels dépasse 1 % (la mesure n\'est pas triviale)', value: `${(100 * errs[1]!).toFixed(2)} %`, tolerance: '> 1 %', verdict: errs[1]! > 0.01 ? 'pass' : 'fail' });
  // linéarisation : gain statique contre simulation de la récurrence
  const model = new NeuralMlpModel(spec);
  const trim = new Float64Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 1.0, 0.25, 0.0, FLIGHT_STATEFLOW_META.MAX_Q_TRANSONIC.neuralCode]);
  const lin = model.linearizePitchLoop(trim, ASCENT_MLP_E_SCALE, ASCENT_MLP_OMEGA_SCALE, 1e-4, f0);
  const bScale = spec.outputScale[0]!;
  // le régulateur n'utilise pas la sortie brute : il antisymétrise u = ½ (f(x⁺) − f(x⁻)) en changeant le signe des 9 entrées signées (symétrie impaire exacte, 0° à l'équilibre)
  const raw0 = new Float64Array(2);
  model.forward(trim, raw0);
  const ss = (kind: 'e' | 'w'): number => {
    const e = 1e-3;
    let u1 = 0, u2 = 0;
    const oP = new Float64Array(2), oM = new Float64Array(2);
    for (let n = 0; n < 6000; n += 1) {
      const x = new Float64Array(trim);
      if (kind === 'e') { x[0] = e / ASCENT_MLP_E_SCALE; x[3] = e / ASCENT_MLP_E_SCALE; x[4] = e / ASCENT_MLP_E_SCALE; } else { x[1] = e / ASCENT_MLP_OMEGA_SCALE; x[5] = e / ASCENT_MLP_OMEGA_SCALE; x[6] = e / ASCENT_MLP_OMEGA_SCALE; }
      x[7] = u1 / bScale; x[8] = u2 / bScale;
      const xm = new Float64Array(x);
      for (let i = 0; i < 9; i += 1) xm[i] = -x[i]!;
      model.forward(x, oP);
      model.forward(xm, oM);
      u2 = u1; u1 = 0.5 * (oP[0]! - oM[0]!);
    }
    return u1 / e;
  };
  const dcE = ss('e');
  const dcW = ss('w');
  rows.push(rowMax(`Gain statique du réseau en boucle (récurrence simulée jusqu'à l'équilibre, e constant de 1 mrad) contre −kpEq de la linéarisation (kpEq = ${lin.kpEq.toFixed(4)})`, dcE / (-lin.kpEq) - 1, 5e-3, '(relatif)', 'indépendant : la simulation n\'utilise que la propagation avant ; la linéarisation par différences centrées et la formule de Σ numérateur / (1 − p₁ − p₂)'));
  rows.push(rowMax(`Même chose pour la vitesse angulaire : −kdEq (kdEq = ${lin.kdEq.toFixed(4)}), signe : kd est positif en phase avec ω`, dcW / lin.kdEq - 1, 5e-3, '(relatif)'));
  rows.push({ label: 'Sortie brute du réseau au repos (toutes entrées signées nulles) : le biais interne', value: `${((raw0[0]! * 180) / Math.PI).toFixed(3)}° de braquage à l\'équilibre sans antisymétrisation`, reference: 'la sortie brute n\'est PAS impaire (biais de 1°) : sans l\'antisymétrisation ½(f(x) − f(−x)) du régulateur, l\'IIR (gain statique 300) amplifierait ce biais jusqu\'à 20° ; l\'antisymétrisation double le coût du réseau (deux propagations par axe) ', verdict: 'info' });
  rows.push({ label: 'Gains équivalents du réseau amorcé contre les gains de graine (kp, kd)', value: `kpEq = ${lin.kpEq.toFixed(4)} pour kp = ${kp} ; kdEq = ${lin.kdEq.toFixed(4)} pour kd = ${kd} ; pôles IIR p₁ = ${lin.p1.toFixed(4)}, p₂ = ${lin.p2.toFixed(4)} ; Jury : ${lin.juryStable ? 'stable' : 'INSTABLE'}`, reference: 'les gains équivalents ne sont pas ceux de la graine (le gain au point de repos tient compte des canaux contextuels et de l\'autorité) ; vérifier la stabilité de Jury des pôles de la récurrence', tolerance: 'Jury stable', verdict: lin.juryStable ? 'pass' : 'fail' });
  return finish('nn-ascension', t0, rows, []);
}

// ---------------------------------------------------------------------------------------------------------------- entrées du réseau d'atterrissage
function runLanding(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const obs: LandingGuidanceObservation = { t: 0, xM: 100, zM: 1000, vxMS: -30, vzMS: -120, thetaRad: 0.1, omegaRadS: 0.05, mEstKg: 30000, thrust1NominalN: 845000, minThrottle: 0.57, dragXEstN: -500, dragZEstN: -2000, mach: 0.5, stageLengthM: 41, lEngineM: 15, gimbalMaxRad: 0.0873 };
  const x = new Float64Array(10);
  fillLandingMlpInputs(obs, x, false);
  // à la main (mêmes grandeurs écrites ici)
  const tGo = Math.max((2 * 1000) / 120, 1);
  const tLead = Math.max(tGo - 2.5, 1.2);
  const aZ = (120 * 120) / (2 * 1000);
  const fZ = (30000 * (aZ + G0) + 2000) / (Math.cos(0.1) * 845000);
  const fNorm = ((fZ - 0.57) / 0.43) * 2 - 1;
  const aMax = 845000 / 30000 - G0;
  const aMin = (0.57 * 845000 + 2000) / 30000 - G0;
  const aReq = Math.hypot(aZ + G0, -30 / Math.max(tGo - 2, 1)) - G0;
  const hand = [100 / 200, 1000 / 2500, -30 / 60, -120 / 220, 0.1 / 0.5, 0.05 / 0.5, 100 / Math.max(tLead * tLead * 3, 6), -30 / Math.max(tLead * 3, 3), fNorm, (aReq - aMin) / Math.max(aMax - aMin, 1)];
  rows.push(rowMax('Les 10 entrées du réseau d\'atterrissage (x = 100 m, z = 1000 m, vₓ = −30 m/s, v_z = −120 m/s, θ = 0,1 rad, ω = 0,05 rad/s, m = 30 t, poussée 845 kN, ralenti 0,57, traînée −2000 N) contre l\'écriture indépendante', Math.max(...hand.map((h, i) => Math.abs(x[i]! - h))), 1e-12, '', `vecteur : ${Array.from(x).map((v) => v.toFixed(4)).join(' ; ')}`));
  const xf = new Float64Array(10);
  fillLandingMlpInputs(obs, xf, true);
  const flipped = [0, 2, 4, 5, 6, 7];
  const same = [1, 3, 8, 9];
  rows.push(rowMax('Symétrie latérale : l\'option « flipLateral » change le signe des entrées latérales (0, 2, 4, 5, 6, 7) et laisse inchangées les autres (1, 3, 8, 9)', Math.max(...flipped.map((i) => Math.abs(xf[i]! + x[i]!)), ...same.map((i) => Math.abs(xf[i]! - x[i]!))), 0, ''));
  const big: LandingGuidanceObservation = { ...obs, xM: 1e5, vxMS: 1e4, zM: 1e6, vzMS: -1e4, thetaRad: 3, omegaRadS: 9 };
  const xb = new Float64Array(10);
  fillLandingMlpInputs(big, xb, false);
  rows.push({ label: 'Bornes des entrées sur une observation extrême (x = 100 km, z = 1000 km, v_z = −10 km/s, θ = 3 rad, ω = 9 rad/s)', value: Array.from(xb).map((v) => v.toFixed(2)).join(' ; '), tolerance: 'x₀, x₂, x₄–x₇ dans [−3, 3] ; x₁ dans [0, 3] ; x₃ dans [−3, 3] ; x₈ dans [−1,5 ; 1,5] ; x₉ dans [−1, 2]', verdict: xb[0]! <= 3 && xb[1]! <= 3 && xb[2]! <= 3 && Math.abs(xb[3]!) <= 3 && Math.abs(xb[4]!) <= 3 && Math.abs(xb[5]!) <= 3 && Math.abs(xb[6]!) <= 3 && Math.abs(xb[7]!) <= 3 && Math.abs(xb[8]!) <= 1.5 && xb[9]! >= -1 && xb[9]! <= 2 ? 'pass' : 'fail' });
  const seeded = buildSeededLandingMlpSpec();
  rows.push({ label: 'Réseau d\'atterrissage amorcé : dimensions déclarées contre les constantes', value: `${seeded.inputSize} → ${seeded.hiddenSizes.join(' → ')} → ${seeded.outputSize}, ${seeded.weights.length} poids`, tolerance: '10 → 20 → 14 → 3, 559 poids', verdict: seeded.inputSize === 10 && seeded.hiddenSizes.join() === '20,14' && seeded.outputSize === 3 && seeded.weights.length === 559 ? 'pass' : 'fail' });
  rows.push({ label: 'Qualité d\'atterrissage du réseau (taux de pose, vitesse de contact) contre la loi convexe', value: 'non recalculée ici', reference: 'voir fiches 52 (réseau amorcé 9/40 contre 37/40 pour la loi convexe), 53 (ES), 58 (garde de validation, 30×8 : 35 à 39/40 avec garde) ; les entraînements prennent de 2 à 17 s et ne sont pas rejoués dans cette page', verdict: 'info' });
  return finish('nn-atterrissage', t0, rows, []);
}

export const RESEAU_RUNNERS: Record<string, () => VerifResult> = {
  'nn-forward': runForward,
  'nn-ascension': runAscent,
  'nn-atterrissage': runLanding,
};
