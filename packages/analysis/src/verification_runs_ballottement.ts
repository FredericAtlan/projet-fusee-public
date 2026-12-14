/**
 * Épreuves du ballottement des ergols (fiche 51) : modèle masse-ressort d'un réservoir cylindrique (NASA SP-106) contre des références écrites
 * dans references_ballottement.ts, amortissement de Miles contre le tableau 4.1 de mesures de SP-106, couplage au véhicule contre la dynamique exacte
 * de deux corps. Types seulement importés de verification_runs.ts.
 */
import { DEFAULT_N1_FLAGS, STATE_INDEX, type ScenarioSpec, type VehicleSpec } from '@projetfusee/specs';
import { RocketKernel, computeCylindricalSloshMode, SLOSH_XI_MODES, MILES_PREFACTOR_NOMINAL, MILES_PREFACTOR_SP106 } from '@projetfusee/kernel';
import { NullController } from '@projetfusee/gnc';
import type { VerifChart, VerifResult, VerifRow } from './verification_runs.js';
import { TABLE_4_1, TABLE_4_1_C1, XI_PRINTED, exactTwoBody, besselJ1Prime, milesDamping, milesPrefactorDerived, sloshMassRatio, sloshOmega, sloshRoots, sloshSpringHeightFromBottom } from './references_ballottement.js';
import { freeDecay } from './references_flexion.js';
import { sphere } from './verification_runs_nasa.js';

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

function finish(id: string, t0: number, rows: VerifRow[], charts: VerifChart[], steps: string[] = [], echecDocumente?: string): VerifResult {
  const pass = rows.every((r) => r.verdict !== 'fail');
  return { id, rows, charts, steps, pass, echecDocumente: pass ? undefined : echecDocumente, ms: Math.round(performance.now() - t0), csv: toCsv(charts, rows) };
}

const median = (a: number[]) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length % 2 ? s[(s.length - 1) / 2]! : 0.5 * (s[s.length / 2 - 1]! + s[s.length / 2]!);
};

/** Réservoir principal du noyau pour le lanceur « Falcon 9 » du dépôt (data/vehicles/falcon9.json) : reproduit les constantes du noyau (kernel.ts, section 6b). */
const F9 = { m0: 549_054, mDry: 138_054, L: 70, D: 3.7 };
function kernelTank(frac: number, thrustN: number): { r: number; h: number; mLiq: number; mass: number; a: number } {
  const mProp = F9.m0 - F9.mDry;
  const mass = F9.mDry + frac * mProp;
  return { r: 0.48 * F9.D, h: Math.max(0.05, 0.36 * F9.L * frac), mLiq: 0.55 * frac * mProp, mass, a: Math.max(thrustN / mass, 0.5) };
}

// ----------------------------------------------------------------------------------------------------- modes du réservoir cylindrique
function runModes(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const roots = sloshRoots(4);
  rows.push(rowMax('Racines ξ_n de J₁\'(ξ) = 0 (intégrale de Bessel + bissection ici) contre les 4 valeurs imprimées dans SP-106 (1,841 ; 5,331 ; 8,536 ; 11,706)', Math.max(...roots.map((r, i) => Math.abs(r - XI_PRINTED[i]!))), 5e-4, '', 'valeurs imprimées à 4 chiffres : demi-unité du dernier chiffre'));
  rows.push(rowMax('Mêmes racines contre la table du noyau (slosh.ts, 15 chiffres)', Math.max(...roots.map((r, i) => Math.abs(r - SLOSH_XI_MODES[i]!))), 1e-9, ''));
  rows.push(rowMax('J₁\'(ξ_n) au zéro du noyau (la table du noyau annule bien la dérivée de J₁)', Math.max(...SLOSH_XI_MODES.map((x) => Math.abs(besselJ1Prime(x)))), 1e-9, ''));

  // grille : noyau contre les équations (6.18), (6.27), (6.28)
  let eOmega = 0;
  let eMass = 0;
  let eHeight = 0;
  let ePend = 0;
  let n = 0;
  for (const r of [0.5, 1.776, 3]) {
    for (const hr of [0.05, 0.4, 1, 2.24, 5, 14]) {
      for (const g of [1, 9.81, 14]) {
        for (let mode = 1; mode <= 4; mode += 1) {
          const h = hr * r;
          const mT = 1000 * Math.PI * r * r * h;
          const k = computeCylindricalSloshMode({ radiusM: r, fillHeightM: h, liquidMassKg: mT, aAxialMS2: g, mode });
          const xi = roots[mode - 1]!;
          eOmega = Math.max(eOmega, Math.abs(k.omegaRadS / sloshOmega(xi, g, r, h) - 1));
          eMass = Math.max(eMass, Math.abs(k.massKg / (mT * sloshMassRatio(xi, r, h)) - 1));
          eHeight = Math.max(eHeight, Math.abs(k.heightFromBottomSp106SpringM - sloshSpringHeightFromBottom(xi, r, h)) / h);
          ePend = Math.max(ePend, Math.abs(k.pendulumLengthM * k.omegaRadS ** 2 / g - 1));
          n += 1;
        }
      }
    }
  }
  const ref = `${n} cas : R de 0,5 à 3 m, h/R de 0,05 à 14, g de 1 à 14 m/s², modes 1 à 4`;
  rows.push(rowMax('Pulsation ω_n du noyau contre ω² = (ξ_n g/R)·tanh(ξ_n h/R) (SP-106, éq. 6.18)', eOmega, 1e-9, '(relatif)', ref));
  rows.push(rowMax('Masse modale m_n du noyau contre m_T·tanh(ξ_n h/R)/[ξ_n (h/2R)(ξ_n²−1)] (SP-106, éq. 6.27)', eMass, 1e-9, '(relatif)', ref));
  rows.push(rowMax('Hauteur du ressort-masse « SP-106 » du noyau contre h/2 + h_n, h_n/h = ½ − (2R/ξ_n h)·tanh(ξ_n h/2R) (éq. 6.28)', eHeight, 1e-9, '(relatif à h)', ref));
  rows.push(rowMax('Longueur du pendule équivalent du noyau : l·ω² = g', ePend, 1e-9, '(relatif)', 'identité du modèle pendulaire'));
  const k1 = computeCylindricalSloshMode({ radiusM: 1.776, fillHeightM: 10, liquidMassKg: 1e5, aAxialMS2: 2 });
  const k4 = computeCylindricalSloshMode({ radiusM: 1.776, fillHeightM: 10, liquidMassKg: 1e5, aAxialMS2: 8 });
  rows.push(rowMax('ω ∝ √a : accélération ×4 donne ω ×2', k4.omegaRadS / k1.omegaRadS - 2, 1e-12, '', 'loi exacte de la gravité effective'));

  // limites physiques de la théorie : liquide profond et peu profond
  const g = 9.81;
  const rr = 1.5;
  const wDeep = sloshOmega(roots[0]!, g, rr, 10 * rr) ** 2 / ((roots[0]! * g) / rr);
  rows.push(rowMax('Limite du liquide profond (h/R = 10) : ω² / (ξ g/R) − 1', wDeep - 1, 1e-12, '', 'ondes de gravité en eau profonde : ω² = k g avec k = ξ/R'));
  const hs = 0.01 * rr;
  const x = (roots[0]! * hs) / rr;
  const wShallow = sloshOmega(roots[0]!, g, rr, hs) ** 2 / (((roots[0]! * roots[0]!) * g * hs) / (rr * rr));
  rows.push(rowMax('Limite du liquide peu profond (h/R = 0,01) : ω² / (ξ² g h/R²) − 1', wShallow - 1, (x * x) / 3, '', 'onde longue c² = g h ; borne du développement tanh x = x − x³/3 + … : (ξh/R)²/3'));

  // somme des masses : identité de Rayleigh (somme sur TOUTES les racines) dans la limite peu profonde
  const all: number[] = [];
  for (let m = 1; m <= 60; m += 1) all.push(m <= 4 ? roots[m - 1]! : NaN);
  const rootsMany = sloshRoots(60);
  for (let m = 0; m < 60; m += 1) all[m] = rootsMany[m]!;
  let s = 0;
  for (const xi of all) s += 2 / (xi * xi - 1);
  const NN = 200_000;
  for (let m = 61; m <= NN; m += 1) {
    const b = (m - 0.25) * Math.PI; // McMahon pour ν = 1 : β = (n + ν/2 − 3/4)π
    const xi = b + 3 / (8 * b); // J₁' : ξ ≈ β + 3/(8β)
    s += 2 / (xi * xi - 1);
  }
  s += 2 / (Math.PI * Math.PI * (NN - 0.25));
  rows.push(rowMax('Liquide peu profond : Σ_n 2/(ξ_n² − 1) sur toutes les racines = 1 (toute la masse bat), contre la somme calculée ici (60 racines exactes + McMahon jusqu\'à 2×10⁵ + reste intégral)', s - 1, 1e-5, '', 'identité de Rayleigh pour J₁\' (connue de mémoire, non ouverte) ; sa vérification numérique valide la normalisation de m_n : limite h → 0 de l\'éq. 6.27 = 2/(ξ_n² − 1)'));
  let worstSum = 0;
  for (const hr of [0.05, 0.2, 0.5, 1, 2, 4, 8, 14]) {
    const h = hr * 1;
    worstSum = Math.max(worstSum, roots.reduce((a, xi) => a + sloshMassRatio(xi, 1, h), 0));
  }
  rows.push({ label: 'Somme des masses modales des 4 premiers modes ≤ masse du liquide (h/R de 0,05 à 14)', value: `maximum ${worstSum.toFixed(4)} m_T`, tolerance: '≤ 1', margin: worstSum <= 1 ? `×${(1 / worstSum).toFixed(2)}` : '—', verdict: worstSum <= 1 ? 'pass' : 'fail', reference: 'le reste est dans la masse « fixe » et dans les modes d\'ordre supérieur' });

  // AIAA 2021 contre SP-106 : hauteur du ressort
  const tk = kernelTank(1, 7_600_000);
  const km = computeCylindricalSloshMode({ radiusM: tk.r, fillHeightM: tk.h, liquidMassKg: tk.mLiq, aAxialMS2: tk.a });
  rows.push({ label: 'Hauteur du ressort-masse : formule « AIAA 2021 » du noyau (utilisée en vol) contre SP-106, réservoir plein du lanceur du dépôt', value: `AIAA : ${km.heightFromBottomAiaa2021M.toFixed(2)} m ; SP-106 : ${km.heightFromBottomSp106SpringM.toFixed(2)} m depuis le fond (réservoir de ${tk.h.toFixed(1)} m)`, reference: 'la formule AIAA (h − (R/ξ)·tanh(ξh/2R)) diffère de SP-106 de ~1 m : l\'article de 2021 n\'est pas ouvert (V34), je ne peux dire laquelle est juste ; l\'effet sur le bras de levier est petit devant l\'incertitude du CG', verdict: 'info' });
  const charts: VerifChart[] = [];
  const hrs: number[] = [];
  const m1: number[] = [];
  const w1: number[] = [];
  for (let i = 1; i <= 60; i += 1) {
    const hr = i * 0.1;
    hrs.push(hr);
    m1.push(sloshMassRatio(roots[0]!, 1, hr));
    w1.push(sloshOmega(roots[0]!, 1, 1, hr) / Math.sqrt(roots[0]!));
  }
  charts.push({ title: 'Mode 1 : masse modale m₁/m_T et pulsation ω₁/√(ξ₁ g/R) selon le remplissage h/R', xLabel: 'h / R', yLabel: 'valeur', series: [{ name: 'm₁ / m_T', x: hrs, y: m1 }, { name: 'ω₁ / √(ξ₁ g/R)', x: hrs, y: w1, dashed: true }] });
  return finish('slo-modes', t0, rows, charts);
}

// ---------------------------------------------------------------------------------------------------------- amortissement de Miles
function runMilesAlgebra(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const pref = milesPrefactorDerived();
  rows.push(rowMax('Préfacteur de Miles : 0,473·15/√(2π) (substitution de 4.15 dans 4.14) contre 2,83 imprimé', pref / 2.83 - 1, 5e-3, '(relatif)', `valeur recalculée : ${pref.toFixed(4)} ; SP-106 éq. 4.16 imprime 2,83 (arrondi)`));
  let e = 0;
  let n = 0;
  for (const w of [0.04, 0.08, 0.13, 0.2]) {
    for (const d of [0.05, 0.1, 0.168, 0.5]) {
      for (const z of [0.006, 0.05, 0.19]) {
        const r = 1.776;
        const k = computeCylindricalSloshMode({ radiusM: r, fillHeightM: 10, liquidMassKg: 1e5, aAxialMS2: 5, baffleWidthM: w * r, baffleDepthM: d * r, waveAmpM: z * r, milesPrefactor: 2.83 });
        const c1 = w * (2 - w);
        e = Math.max(e, Math.abs(k.zetaMiles / milesDamping(d, c1, z) - 1));
        n += 1;
      }
    }
  }
  rows.push(rowMax('ζ du noyau (cloison de largeur w, profondeur d_s, amplitude z̄) contre γ = 2,83·e^{−4,6 d_s/R}·C₁^{3/2}·(z̄/R)^{1/2}, C₁ = (w/R)(2 − w/R)', e, 1e-12, '(relatif)', `${n} cas ; le noyau transcrit exactement l'éq. 4.16`));
  {
    const r0 = 1.776;
    const kd = computeCylindricalSloshMode({ radiusM: r0, fillHeightM: 10, liquidMassKg: 1e5, aAxialMS2: 5, baffleWidthM: 0.2 * r0, baffleDepthM: 0.3 * r0, waveAmpM: 0.1 * r0 });
    const exp = milesDamping(0.3, 0.2 * 1.8, 0.1) * (MILES_PREFACTOR_NOMINAL / 2.83);
    rows.push(rowMax(`ζ par défaut du noyau contre la formule avec le préfacteur recalé ${MILES_PREFACTOR_NOMINAL} (SP-106 : ${MILES_PREFACTOR_SP106})`, kd.zetaMiles / exp - 1, 1e-12, '(relatif)', 'le défaut du noyau est le préfacteur recalé sur les mesures'));
  }
  const c0 = computeCylindricalSloshMode({ radiusM: 1.776, fillHeightM: 10, liquidMassKg: 1e5, aAxialMS2: 5 });
  rows.push({ label: 'Sans cloison, le noyau retient ζ = 0,002', value: `ζ = ${c0.zetaMiles}`, reference: 'valeur sans source (SP-106 donne l\'amortissement visqueux de paroi lisse en fonction du nombre de Reynolds, non repris)', verdict: 'info' });
  const r = 1.776;
  const nominal = computeCylindricalSloshMode({ radiusM: r, fillHeightM: 10, liquidMassKg: 1e5, aAxialMS2: 5, baffleWidthM: 0.08 * r, baffleDepthM: 0.1 * r, waveAmpM: 0.05 * r });
  rows.push({ label: 'Cloison nominale du noyau en vol : w = 0,08 R, d_s = 0,1 R, z̄ = 0,05 R', value: `ζ = ${nominal.zetaMiles.toFixed(4)} ; C₁ = ${(0.08 * 1.92).toFixed(3)} ; d_s/R = 0,1`, reference: `hors du domaine du tableau 4.1 (d_s/R de 0,168 à 0,505 ; C₁ = ${TABLE_4_1_C1}) : extrapolation de la corrélation ; ces dimensions sont des hypothèses du noyau`, verdict: 'info' });
  return finish('slo-miles-algebre', t0, rows, []);
}

function ratioStats(points: { dsOverR: number; zOverR: number; gamma: number }[], pref: number): { ratios: number[]; min: number; max: number; med: number } {
  const ratios = points.map((p) => p.gamma / (milesDamping(p.dsOverR, TABLE_4_1_C1, p.zOverR) * (pref / 2.83)));
  return { ratios, min: Math.min(...ratios), max: Math.max(...ratios), med: median(ratios) };
}

function runMilesMeasured(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const names: Record<keyof typeof TABLE_4_1, string> = { ring: 'force sur l\'anneau', drive: 'force d\'entraînement', decay: 'décroissance de l\'onde', anchor: 'décroissance au point d\'ancrage' };
  const keys = ['ring', 'drive', 'decay', 'anchor'] as const;
  // 1. valeur imprimée de SP-106 (2,83) : l'ancien préfacteur du noyau
  let all283: number[] = [];
  const detail283: string[] = [];
  for (const key of keys) {
    const st = ratioStats(TABLE_4_1[key], MILES_PREFACTOR_SP106);
    all283 = all283.concat(st.ratios);
    detail283.push(`${names[key]} ${st.min.toFixed(2)}–${st.max.toFixed(2)}`);
  }
  rows.push({ label: `Ancien préfacteur du noyau (2,83, valeur imprimée de SP-106) : mesuré / prédit sur les ${all283.length} mesures`, value: `médiane ${median(all283).toFixed(2)} ; ${detail283.join(' ; ')}`, reference: 'Miles surestime l\'amortissement : la méthode « force d\'entraînement » tombait à ×0,47, sous le critère ×0,5 fixé avant le calcul (état de la fiche 51, avant recalage)', verdict: 'info' });
  // 2. préfacteur recalé du noyau
  const charts: VerifChart[] = [];
  const series: VerifChart['series'] = [];
  let all: number[] = [];
  const pref = MILES_PREFACTOR_NOMINAL;
  for (const key of keys) {
    const pts = TABLE_4_1[key];
    const st = ratioStats(pts, pref);
    all = all.concat(st.ratios);
    const ok = st.min >= 0.5 && st.max <= 2;
    rows.push({
      label: `Préfacteur recalé du noyau (${pref}), méthode « ${names[key]} » (${pts.length} mesures) : γ mesuré / γ prédit`,
      value: `médiane ${st.med.toFixed(2)} ; de ${st.min.toFixed(2)} à ${st.max.toFixed(2)}`,
      reference: 'eau, R = 15,1 cm, anneau plat C₁ = 0,235, d_s/R de 0,168 à 0,505, z̄/R de 0,006 à 0,19 ; γ mesuré de SP-106 tableau 4.1',
      tolerance: 'chaque point entre ×0,5 et ×2 de la prédiction (critère de la fiche 51, inchangé)',
      margin: ok ? 'dans la bande' : `hors bande (min ${st.min.toFixed(2)})`,
      verdict: ok ? 'pass' : 'fail',
    });
    series.push({ name: names[key], x: pts.map((p) => milesDamping(p.dsOverR, TABLE_4_1_C1, p.zOverR) * (pref / 2.83)), y: pts.map((p) => p.gamma), markers: true });
  }
  const xs = [0.003, 0.04];
  series.push({ name: 'mesure = prédiction', x: xs, y: xs, dashed: true });
  series.push({ name: '×2', x: xs, y: xs.map((v) => 2 * v), dashed: true });
  series.push({ name: '×0,5', x: xs, y: xs.map((v) => 0.5 * v), dashed: true });
  charts.push({ title: 'Amortissement mesuré (SP-106 tableau 4.1) et prédit avec le préfacteur recalé du noyau', xLabel: 'γ prédit', yLabel: 'γ mesuré', series });
  const med = median(all);
  rows.push(rowMax(`Toutes méthodes (${all.length} mesures) : médiane du rapport mesuré / prédit contre 1`, med - 1, 0.02, '', 'le préfacteur 2,23 est la médiane des préfacteurs implicites : la médiane vaut 1 PAR CONSTRUCTION (cette ligne contrôle que le noyau porte bien cette valeur)'));
  rows.push({ label: 'Portée du recalage', value: 'ajustement sur UNE expérience (eau, échelle réduite, un anneau plat C₁ = 0,235) : l\'épreuve ci-dessus n\'est plus une validation indépendante', reference: 'la dispersion résiduelle est de ×0,60 à ×1,78 : l\'incertitude du préfacteur reste d\'un facteur ~1,7 ; la plage du Monte Carlo est recalée en conséquence : [1,34 ; 3,97]', verdict: 'info' });
  return finish('slo-miles-mesures', t0, rows, charts);
}

// ---------------------------------------------------------------------------------------------------------------- couplage au véhicule
function f9Vehicle(): VehicleSpec {
  const base = sphere();
  return {
    ...base,
    name: 'Falcon 9 (fichier du dépôt)',
    mass: { m0Kg: F9.m0, mDryKg: F9.mDry },
    inertia: { fullBodyKgM2: [1.1e6, 1.8e8, 1.8e8], dryBodyKgM2: [3.5e5, 5.5e7, 5.5e7] },
    geometry: { ...base.geometry, lengthM: F9.L, diameterM: F9.D, sRefM2: (Math.PI * F9.D * F9.D) / 4, xCgFromNoseM: 44 },
  } as VehicleSpec;
}
function sloshScenario(): ScenarioSpec {
  return {
    id: 'SLOSH',
    title: 'ballottement libre',
    initial: { latDeg: 10, lonDeg: 0, altM: 400_000, azimuthDeg: 90, pitchDeg: 60, vNed0: [0, 0, 0], omegaB0: [0, 0, 0] },
    flags: { ...DEFAULT_N1_FLAGS, atmosphere: false, jetDamping: false, transonicDragBump: false, earthJ2: false, earthRotation: false, flexBending3D: false, slosh3D: true, distributedAeroFlex: false, imuModalSlope: false, cgCpMigration: false },
    propulsionMode: 'none',
    dtInternalS: 0.004,
    prngSeed: 1,
  };
}

function runCoupling(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  // 1. référence deux corps : conservation de la quantité de mouvement et pulsation exacte
  const M = 1;
  const ms = 0.2;
  const w = 2 * Math.PI;
  const Teff = (2 * Math.PI) / (w * Math.sqrt(M / (M - ms)));
  const steps = 4000;
  const half = exactTwoBody(M, ms, w, 0, 1, Teff / steps, steps / 2);
  void half;
  const full = exactTwoBody(M, ms, w, 0, 1, Teff / steps, steps);
  const rkBound = ((2 * Math.PI) / steps) ** 5 / 120 * steps * Math.sqrt(M / (M - ms)) ** 5;
  rows.push(rowMax('Référence deux corps (ressort entre le réservoir et la masse de ballottement, sans force extérieure) : retour de ρ à sa valeur initiale après la période exacte 2π/(ω·√(M/(M − m_s)))', full.rho - 1, 10 * rkBound, '', `pulsation exacte du système isolé (masse réduite) ; borne RK4 ${sci(rkBound, 1)} × 10 pour les arrondis`));
  rows.push(rowMax('Même référence : quantité de mouvement M·v_réservoir + m_s·ρ̇ conservée (invariant linéaire)', M * full.vTank + ms * full.rhoDot, 1e-12, '', 'sans force extérieure la quantité de mouvement totale ne peut pas varier'));
  const kernelForm = Math.cos(w * Teff);
  rows.push({ label: 'Même instant avec la forme du noyau (ρ̈ = −ω²ρ, sans recul du réservoir) pour m_s/M = 20 %', value: `ρ = ${kernelForm.toFixed(4)} au lieu de 1`, reference: 'le noyau oscille à ω, le système exact à ω·√(M/(M − m_s)) : écart relatif de pulsation ≈ m_s/(2M) pour m_s ≪ M', verdict: 'info' });

  // 2. le noyau en vol libre : oscillateur de pulsation ω(0,5 m/s²) exact
  const veh = f9Vehicle();
  const k = new RocketKernel();
  let v = k.reset(veh, sloshScenario(), new NullController());
  const tk = kernelTank(1, 0);
  const par = computeCylindricalSloshMode({ radiusM: tk.r, fillHeightM: tk.h, liquidMassKg: tk.mLiq, aAxialMS2: tk.a, baffleWidthM: 0.08 * tk.r, baffleDepthM: 0.1 * tk.r, waveAmpM: 0.05 * tk.r });
  const idx = STATE_INDEX.SLOSH_START;
  const rho0 = 0.05;
  v.state[idx] = rho0;
  const tt: number[] = [];
  const num: number[] = [];
  const ex: number[] = [];
  let maxErr = 0;
  for (let i = 1; i <= 2000; i += 1) {
    v = k.step_frame(0.01);
    const t = i * 0.01;
    const e = v.state[idx]!;
    const r = freeDecay(rho0, par.zetaMiles, par.omegaRadS, t);
    maxErr = Math.max(maxErr, Math.abs(e - r));
    if (i % 20 === 0) {
      tt.push(t);
      num.push(e);
      ex.push(r);
    }
  }
  const hMax = 0.01;
  const relBound = (par.omegaRadS * 20) * (par.omegaRadS * hMax) ** 4 / 120 + 2000 * 2.2e-16;
  rows.push(rowMax(`Ballottement libre du noyau (plan y, réservoir plein, ω = ${par.omegaRadS.toFixed(3)} rad/s pour la gravité effective plancher 0,5 m/s², ζ = ${par.zetaMiles.toFixed(4)}, 20 s) contre η₀·e^{−ζωt}(cos ω_d t + ζ/√(1−ζ²)·sin ω_d t)`, maxErr / rho0, relBound, '(relatif à ρ₀)', 'borne RK4 (ωT)(ωh)⁴/120 avec h = 10 ms (pas de trame, majorant) + arrondis'));
  const charts: VerifChart[] = [{ title: 'Ballottement libre : noyau et solution exacte', xLabel: 't [s]', yLabel: 'ρ_y [m]', series: [{ name: 'noyau', x: tt, y: num }, { name: 'exacte', x: tt, y: ex, dashed: true }] }];

  // 2 bis. interrupteur slosh3D : sans le drapeau, l'état de ballottement reste figé et aucune force n'est appliquée
  const kOff = new RocketKernel();
  const scOff = { ...sloshScenario(), flags: { ...sloshScenario().flags, slosh3D: false } };
  let vOff = kOff.reset(veh, scOff, new NullController());
  vOff.state[idx] = rho0;
  for (let i = 0; i < 500; i += 1) vOff = kOff.step_frame(0.01);
  rows.push(rowMax('Interrupteur slosh3D désactivé (5 s) : état de ballottement ρ_y inchangé', vOff.state[idx]! - rho0, 1e-15, 'm', 'dérivée nulle sans le drapeau (kernel.ts, branche else de la section 6b)'));

  // 3. importance du terme négligé le long d'un vol
  let worst = 0;
  let worstFrac = 1;
  const fracs = [1, 0.75, 0.5, 0.25, 0.1, 0.05, 0.02, 0.01];
  const lines: string[] = [];
  for (const f of fracs) {
    const t = kernelTank(f, 1.3 * (F9.mDry + f * (F9.m0 - F9.mDry)) * 9.81);
    const m = computeCylindricalSloshMode({ radiusM: t.r, fillHeightM: t.h, liquidMassKg: t.mLiq, aAxialMS2: t.a });
    const ratio = Math.min(m.massKg, 0.45 * t.mass) / t.mass;
    const err = 1 / Math.sqrt(1 - ratio) - 1;
    lines.push(`${(f * 100).toFixed(0)} % : m_s/M = ${(ratio * 100).toFixed(1)} %`);
    if (err > worst) {
      worst = err;
      worstFrac = f;
    }
  }
  rows.push({ label: 'Erreur de pulsation due à l\'absence de recul du réservoir dans l\'équation de ballottement du noyau : 1/√(1 − m_s/M) − 1, maximum le long du vol (accélération 1,3 g)', value: `${(worst * 100).toFixed(1)} % (à ${(worstFrac * 100).toFixed(0)} % de remplissage) ; ${lines.join(' ; ')}`, reference: 'exacte pour le système isolé (référence deux corps ci-dessus) ; le noyau garde la force de ballottement sur le corps mais ne fait pas subir au liquide l\'accélération qu\'elle produit', tolerance: '≤ 5 %', margin: worst <= 0.05 ? `×${(0.05 / worst).toFixed(1)}` : 'hors bande', verdict: worst <= 0.05 ? 'pass' : 'fail' });
  const mAtFull = Math.min(computeCylindricalSloshMode({ radiusM: tk.r, fillHeightM: tk.h, liquidMassKg: tk.mLiq, aAxialMS2: 10 }).massKg, 0.45 * tk.mass);
  rows.push({ label: 'Masse de ballottement du mode 1, réservoir plein du lanceur du dépôt', value: `${(mAtFull / 1000).toFixed(1)} t sur ${(tk.mass / 1000).toFixed(0)} t (${((100 * mAtFull) / tk.mass).toFixed(1)} %) ; ${(100 * mAtFull / tk.mLiq).toFixed(1)} % du liquide du réservoir principal`, reference: `rayon ${tk.r.toFixed(2)} m, hauteur ${tk.h.toFixed(1)} m, liquide 55 % des ergols (hypothèses du noyau, non sourcées) ; masse volumique impliquée ${(tk.mLiq / (Math.PI * tk.r * tk.r * tk.h)).toFixed(0)} kg/m³ (RP-1 ≈ 800, LOX ≈ 1140 : ordre de grandeur plausible)`, verdict: 'info' });
  rows.push({ label: 'Gravité effective en vol libre', value: 'plancher de 0,5 m/s² dans le noyau', reference: 'en microgravité la forme du liquide est dictée par la capillarité (nombre de Bond) et la théorie linéaire de SP-106 ne s\'applique plus : hypothèse sans source', verdict: 'info' });
  return finish('slo-couplage', t0, rows, charts);
}

// --------------------------------------------------------------------------------------------------------------- calcul à la main
function runHand(): VerifResult {
  const t0 = performance.now();
  const tk = kernelTank(1, 7_600_000);
  const xi = SLOSH_XI_MODES[0]!;
  const wHand = Math.sqrt(((xi * tk.a) / tk.r) * Math.tanh((xi * tk.h) / tk.r));
  const mHand = (tk.mLiq * 2 * tk.r * Math.tanh((xi * tk.h) / tk.r)) / (xi * (xi * xi - 1) * tk.h);
  const k = computeCylindricalSloshMode({ radiusM: tk.r, fillHeightM: tk.h, liquidMassKg: tk.mLiq, aAxialMS2: tk.a });
  const steps = [
    String.raw`R=0{,}48\times3{,}7=${tk.r.toFixed(3)}\ \text{m},\quad h=0{,}36\times70=${tk.h.toFixed(1)}\ \text{m},\quad a=\frac{7{,}6\times10^6}{549\,054}=${tk.a.toFixed(2)}\ \text{m/s}^2`,
    String.raw`\omega_1^2=\frac{\xi_1 a}{R}\tanh\frac{\xi_1h}{R}=\frac{1{,}841\times${tk.a.toFixed(2)}}{${tk.r.toFixed(3)}}\times\tanh(${((xi * tk.h) / tk.r).toFixed(1)})\ \Rightarrow\ \omega_1=${wHand.toFixed(4)}\ \text{rad/s}\ (f_1=${(wHand / (2 * Math.PI)).toFixed(3)}\ \text{Hz})`,
    String.raw`m_1=m_T\,\frac{2R\tanh(\xi_1h/R)}{\xi_1(\xi_1^2-1)\,h}=${(tk.mLiq / 1000).toFixed(1)}\ \text{t}\times\frac{2\times${tk.r.toFixed(3)}}{1{,}841\times2{,}390\times${tk.h.toFixed(1)}}=${(mHand / 1000).toFixed(2)}\ \text{t}`,
    String.raw`\text{Moment de la force de ballottement : } \vec r\times\vec F,\ \vec r=(x,0,0),\ \vec F=(0,F_y,F_z)\ \Rightarrow\ M_y=-x\,F_z,\quad M_z=x\,F_y\ \ (\text{ceux du noyau, } x>0 \text{ vers le nez})`,
    String.raw`\gamma=\frac{0{,}473\times15}{\sqrt{2\pi}}\,e^{-4{,}6d_s/R}\,C_1^{3/2}\sqrt{\bar z/R}=${milesPrefactorDerived().toFixed(3)}\,e^{-4{,}6d_s/R}\,C_1^{3/2}\sqrt{\bar z/R}`,
  ];
  const rows: VerifRow[] = [rowMax('ω₁ du noyau contre le calcul à la main', k.omegaRadS / wHand - 1, 1e-12, '(relatif)'), rowMax('m₁ du noyau contre le calcul à la main', k.massKg / mHand - 1, 1e-12, '(relatif)')];
  return finish('slo-calcul-main', t0, rows, [], steps);
}

export const BALLOTTEMENT_RUNNERS: Record<string, () => VerifResult> = {
  'slo-modes': runModes,
  'slo-miles-algebre': runMilesAlgebra,
  'slo-miles-mesures': runMilesMeasured,
  'slo-couplage': runCoupling,
  'slo-calcul-main': runHand,
};
