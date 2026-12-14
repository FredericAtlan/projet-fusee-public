/**
 * Épreuves du vent (fiche 65) : rafale 1-cosinus, profil moyen + jet-stream, turbulence de Dryden (variance, autocorrélation, schéma discret, aléatoire déterministe),
 * puis intégration au noyau 6-DOF (vent relatif, cohérence des diagnostics) et ÉTUDE du vol du micro-lanceur sous vent (guidage inertiel contre guidage air-relatif).
 * Les références sont dans references_vent.ts (n'importe rien du noyau). Types seulement importés de verification_runs.ts.
 */
import { tr, DEFAULT_N1_FLAGS, DIAG_INDEX, type PropulsionTableSpec, type ScenarioSpec, type VehicleSpec } from '@projetfusee/specs';
import { DrydenLateralTurbulence, RocketKernel, SeededPrng, WindField3D, gust1MinusCos } from '@projetfusee/kernel';
import { GravityTurnController } from '@projetfusee/gnc';
import type { VerifChart, VerifResult, VerifRow } from './verification_runs.js';
import { DEFAULT_GENERIQUE_ASCENT_PARAMS, PRESET_PHYSICS_N3 } from './artifacts_builder.js';
import { drydenAcfRef, drydenDiscreteVariance, gustRef, jetRef, meanWindRef, sampleAcf, sampleMoments } from './references_vent.js';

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

// ---------------------------------------------------------------------------------------------------------------- rafale
function runGust(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const W = 7.5;
  const D = 12;
  let e = 0;
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = -20; i <= 1020; i += 1) {
    const s = (i / 1000) * D;
    const a = gust1MinusCos(s, W, D);
    e = Math.max(e, Math.abs(a - gustRef(s, W, D)));
    if (i % 20 === 0) { xs.push(s); ys.push(a); }
  }
  rows.push(rowMax(tr('Rafale 1-cosinus du noyau contre la formule (w_m/2)(1 − cos(2π s/d)) : écart max sur 1041 points (−2 % à +102 % de la durée)', 'Kernel 1-cosine gust against the formula (w_m/2)(1 − cos(2π s/d)): max deviation over 1041 points (−2 % to +102 % of the duration)'), e, 1e-12, 'm/s'));
  rows.push(rowMax(tr('Valeur au milieu s = d/2 : égale à la crête w_m', 'Value at mid-gust s = d/2: equals the peak w_m'), gust1MinusCos(D / 2, W, D) - W, 1e-12, 'm/s'));
  rows.push(rowMax(tr('Valeur au quart s = d/4 : égale à w_m/2 (calcul à la main : ½(1 − cos π/2))', 'Value at quarter s = d/4: equals w_m/2 (hand calculation: ½(1 − cos π/2))'), gust1MinusCos(D / 4, W, D) - W / 2, 1e-12, 'm/s'));
  rows.push(rowMax(tr('Nulle aux bornes et hors de ]0, d[ (s = 0, d, −1, d + 1) et pour une durée nulle', 'Zero at the bounds and outside ]0, d[ (s = 0, d, −1, d + 1) and for a zero duration'), Math.max(Math.abs(gust1MinusCos(0, W, D)), Math.abs(gust1MinusCos(D, W, D)), Math.abs(gust1MinusCos(-1, W, D)), Math.abs(gust1MinusCos(D + 1, W, D)), Math.abs(gust1MinusCos(1, W, 0))), 0, 'm/s'));
  // intégrale : ∫ w ds = w_m d / 2
  const n = 200000;
  let integ = 0;
  for (let i = 0; i < n; i += 1) integ += gust1MinusCos(((i + 0.5) / n) * D, W, D) * (D / n);
  rows.push(rowMax(tr('Intégrale sur la durée : égale à w_m·d/2 (quadrature du point milieu, 200 000 points)', 'Integral over the duration: equals w_m·d/2 (midpoint quadrature, 200,000 points)'), integ / (W * D / 2) - 1, 1e-8, tr('(relatif)', '(relative)')));
  // continuité : pente nulle aux bornes (rafale lisse) et pente maximale π w_m/d au quart
  const h = 1e-6;
  const slope0 = (gust1MinusCos(h, W, D) - gust1MinusCos(0, W, D)) / h;
  const slopeQ = (gust1MinusCos(D / 4 + h, W, D) - gust1MinusCos(D / 4 - h, W, D)) / (2 * h);
  rows.push(rowMax(tr('Pente au début de la rafale : nulle (la rafale est lisse), mesurée à 10⁻⁶ s', 'Slope at the start of the gust: zero (the gust is smooth), measured at 10⁻⁶ s'), slope0, 1e-5, 'm/s²', tr('pente exacte w_m·π/d · sin(2π s/d) ≈ 3,2·10⁻⁶ à s = 10⁻⁶', 'exact slope w_m·π/d · sin(2π s/d) ≈ 3.2·10⁻⁶ at s = 10⁻⁶')));
  rows.push(rowMax(tr('Pente au quart : égale à π w_m/d (maximum de la pente)', 'Slope at the quarter point: equals π w_m/d (maximum slope)'), slopeQ / (Math.PI * W / D) - 1, 1e-6, tr('(relatif)', '(relative)')));
  // intégration dans le champ : direction, retard de début, durée
  const f = new WindField3D({ meanSurfaceMS: 0, directionDeg: 0, gustPeakMS: W, gustStartS: 5, gustDurationS: D, gustDirectionDeg: 30 });
  const out = new Float64Array(3);
  f.evaluateNed(5 + D / 2, 100, out);
  rows.push(rowMax(tr('Dans le champ de vent : crête dirigée à 30° (composantes N, E = w_m cos 30°, w_m sin 30°)', 'In the wind field: peak directed at 30° (N, E components = w_m cos 30°, w_m sin 30°)'), Math.max(Math.abs(out[0]! - W * Math.cos(Math.PI / 6)), Math.abs(out[1]! - W * Math.sin(Math.PI / 6)), Math.abs(out[2]!)), 1e-12, 'm/s'));
  f.evaluateNed(4.9, 100, out);
  rows.push(rowMax(tr('Avant le début de la rafale (t = 4,9 s, début 5 s) : vent nul', 'Before the gust starts (t = 4.9 s, start 5 s): zero wind'), Math.hypot(out[0]!, out[1]!), 0, 'm/s'));
  return finish('vent-rafale', t0, rows, [{ title: tr(`Rafale 1-cosinus (w_m = ${W} m/s, d = ${D} s)`, `1-cosine gust (w_m = ${W} m/s, d = ${D} s)`), xLabel: 's [s]', yLabel: 'w [m/s]', series: [{ name: tr('noyau', 'kernel'), x: xs, y: ys }] }]);
}

// ---------------------------------------------------------------------------------------------------------------- profil moyen et jet-stream
function runProfile(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const charts: VerifChart[] = [];
  const out = new Float64Array(3);
  const grid = [-50, 0, 0.5, 1, 5, 10, 100, 1000, 5000, 11800, 14999, 15000, 15001, 20000, 30000, 60000];
  // 1. profil moyen seul
  const cfg = { meanSurfaceMS: 8, directionDeg: 100 };
  const wf = new WindField3D(cfg);
  let e = 0;
  for (const h of grid) {
    wf.evaluateNed(0, h, out);
    const m = meanWindRef(h, 8, 0.143);
    e = Math.max(e, Math.abs(out[0]! - m * Math.cos((100 * Math.PI) / 180)) / (m + 1e-30), Math.abs(out[1]! - m * Math.sin((100 * Math.PI) / 180)) / (m + 1e-30), Math.abs(out[2]!));
  }
  rows.push(rowMax(tr(`Profil moyen (loi puissance 1/7 jusqu'à 15 km puis décroissance de 8 km) : composantes N, E sur ${grid.length} altitudes, direction 100°`, `Mean profile (1/7 power law up to 15 km then 8 km decay): N, E components over ${grid.length} altitudes, direction 100°`), e, 1e-12, tr('(relatif)', '(relative)'), tr('V(h) = V₁₀ (h/10 m)^0,143 ; plancher h = 1 m ; au-dessus de 15 km : V₁₀·1500^0,143·e^{−(h − 15 km)/8 km}', 'V(h) = V₁₀ (h/10 m)^0.143; floor h = 1 m; above 15 km: V₁₀·1500^0.143·e^{−(h − 15 km)/8 km}')));
  wf.evaluateNed(0, 10, out);
  rows.push(rowMax(tr('À 10 m le vent moyen vaut V₁₀ (8 m/s) : définition du vent « de surface »', 'At 10 m the mean wind equals V₁₀ (8 m/s): definition of the “surface” wind'), Math.hypot(out[0]!, out[1]!) / 8 - 1, 1e-12, tr('(relatif)', '(relative)')));
  const lo = new WindField3D({ meanSurfaceMS: 8, directionDeg: 0 });
  const o1 = new Float64Array(3);
  lo.evaluateNed(0, 1, o1);
  rows.push({ label: tr('Au sol (plancher h = 1 m) le vent vaut 72 % de V₁₀ : le noyau ne descend pas plus bas', 'On the ground (floor h = 1 m) the wind is 72 % of V₁₀: the kernel does not go any lower'), value: tr(`${o1[0]!.toFixed(3)} m/s pour V₁₀ = 8 m/s`, `${o1[0]!.toFixed(3)} m/s for V₁₀ = 8 m/s`), reference: tr(`(1/10)^0,143 = ${Math.pow(0.1, 0.143).toFixed(4)} ; c'est la conséquence de la loi puissance appliquée jusqu'à 1 m`, `(1/10)^0.143 = ${Math.pow(0.1, 0.143).toFixed(4)}; this follows from the power law applied down to 1 m`), verdict: 'info' });
  // continuité en 15 km
  wf.evaluateNed(0, 14999.999, out);
  const a = Math.hypot(out[0]!, out[1]!);
  wf.evaluateNed(0, 15000.001, out);
  const b = Math.hypot(out[0]!, out[1]!);
  rows.push(rowMax(tr('Continuité du vent moyen en 15 km (loi puissance → décroissance exponentielle)', 'Continuity of the mean wind at 15 km (power law → exponential decay)'), (b - a) / a, 1e-6, tr('(relatif)', '(relative)'), tr('la PENTE est discontinue (loi puissance 0,143/15 km contre 1/8 km) : sans effet sur la valeur, noté', 'the SLOPE is discontinuous (power law 0.143/15 km versus 1/8 km): no effect on the value, noted')));
  // 2. jet-stream
  const jc = { meanSurfaceMS: 0, directionDeg: 0, jetStreamPeakMS: 30, jetStreamAltM: 11800, jetStreamWidthM: 3200, jetStreamDirDeg: 100, jetStreamVeerDegPerKm: 4.5 };
  const wj = new WindField3D(jc);
  let ej = 0;
  const hs: number[] = [];
  const mags: number[] = [];
  for (const h of [1, 1000, 5000, 8600, 11800, 15000, 20000, 40000]) {
    wj.evaluateNed(0, h, out);
    const [rN, rE] = jetRef(h, 30, 11800, 3200, 100, 4.5);
    ej = Math.max(ej, Math.abs(out[0]! - rN) / 30, Math.abs(out[1]! - rE) / 30, Math.abs(out[2]!));
  }
  for (let h = 0; h <= 30000; h += 500) { wj.evaluateNed(0, h, out); hs.push(h / 1000); mags.push(Math.hypot(out[0]!, out[1]!)); }
  rows.push(rowMax(tr('Jet-stream (pic 30 m/s à 11,8 km, demi-largeur 3,2 km, azimut 100°, rotation 4,5°/km) : composantes N, E sur 8 altitudes, écart normalisé par le pic', 'Jet stream (30 m/s peak at 11.8 km, half-width 3.2 km, azimuth 100°, veer 4.5°/km): N, E components over 8 altitudes, deviation normalised by the peak'), ej, 1e-12, tr('(relatif au pic)', '(relative to peak)'), tr('amplitude gaussienne e^{−((h − h_j)/W)²} ; azimut = 100° + 4,5°/km·(h − h_j)', 'Gaussian amplitude e^{−((h − h_j)/W)²}; azimuth = 100° + 4.5°/km·(h − h_j)')));
  wj.evaluateNed(0, 11800, out);
  rows.push(rowMax(tr('Au cœur du jet-stream : module égal au pic et azimut égal à celui du cœur (100°)', 'At the jet-stream core: magnitude equal to the peak and azimuth equal to the core\'s (100°)'), Math.max(Math.abs(Math.hypot(out[0]!, out[1]!) - 30) / 30, Math.abs(Math.atan2(out[1]!, out[0]!) * 180 / Math.PI - 100) / 100), 1e-12, tr('(relatif)', '(relative)')));
  wj.evaluateNed(0, 11800 + 3200, out);
  rows.push(rowMax(tr('À une demi-largeur du cœur : module = pic/e (largeur à 1/e), azimut décalé de 4,5° × 3,2 = 14,4°', 'At one half-width from the core: magnitude = peak/e (1/e width), azimuth offset by 4.5° × 3.2 = 14.4°'), Math.max(Math.abs(Math.hypot(out[0]!, out[1]!) / 30 - Math.exp(-1)), Math.abs(Math.atan2(out[1]!, out[0]!) * 180 / Math.PI - (100 + 14.4)) / 114.4), 1e-12, tr('(relatif)', '(relative)')));
  // 3. rotation d'azimut loin du jet : « veer » multiplié par l'altitude, sans plafond
  wj.evaluateNed(0, 1, out);
  const azLow = Math.atan2(out[1]!, out[0]!) * 180 / Math.PI;
  rows.push({ label: tr('Azimut du jet au sol : le « veer » n\'est borné par rien', 'Jet azimuth on the ground: the “veer” is bounded by nothing'), value: tr(`${azLow.toFixed(1)}° (= 100° − 4,5 × 11,8) pour un module de ${Math.hypot(out[0]!, out[1]!).toExponential(1)} m/s`, `${azLow.toFixed(1)}° (= 100° − 4.5 × 11.8) for a magnitude of ${Math.hypot(out[0]!, out[1]!).toExponential(1)} m/s`), reference: tr('sans conséquence ici (le module y est nul : e^{−13,6} × 30 m/s), mais un pic plus large ferait tourner le vent au sol de plus de 50° par rapport au cœur', 'no consequence here (the magnitude is zero there: e^{−13.6} × 30 m/s), but a wider peak would turn the ground wind by more than 50° relative to the core'), verdict: 'info' });
  // 4. sommation avec la turbulence : coupure au-dessus de 20 km
  const wt = new WindField3D({ meanSurfaceMS: 0, directionDeg: 0, drydenSigmaMS: 2, seed: 5 });
  const stub = new Float64Array(8);
  for (let i = 0; i < 200; i += 1) wt.stepTurbulence(100, 0.02, stub, 0);
  const o2 = new Float64Array(3);
  const o3 = new Float64Array(3);
  const o4 = new Float64Array(3);
  wt.evaluateNed(0, 10000, o2);
  wt.evaluateNed(0, 20000, o3);
  wt.evaluateNed(0, 28000, o4);
  rows.push(rowMax(tr('Turbulence : entière sous 20 km, puis multipliée par e^{−(h − 20 km)/8 km} (à 28 km : e⁻¹)', 'Turbulence: full below 20 km, then multiplied by e^{−(h − 20 km)/8 km} (at 28 km: e⁻¹)'), Math.max(Math.abs(o3[0]! - o2[0]!) / Math.abs(o2[0]!), Math.abs(o4[0]! / o2[0]! - Math.exp(-1))), 1e-12, tr('(relatif)', '(relative)'), tr('l\'état turbulent est le même aux trois altitudes (aucun pas entre les appels)', 'the turbulent state is the same at the three altitudes (no step between calls)')));
  charts.push({ title: tr('Jet-stream seul : module du vent selon l\'altitude (pic 30 m/s à 11,8 km)', 'Jet stream alone: wind magnitude versus altitude (30 m/s peak at 11.8 km)'), xLabel: 'altitude [km]', yLabel: tr('module [m/s]', 'magnitude [m/s]'), series: [{ name: tr('noyau', 'kernel'), x: hs, y: mags }] });
  const hh: number[] = [];
  const vm: number[] = [];
  for (let h = 1; h <= 40000; h += 400) { wf.evaluateNed(0, h, out); hh.push(h / 1000); vm.push(Math.hypot(out[0]!, out[1]!)); }
  charts.push({ title: tr('Vent moyen de surface 8 m/s : module selon l\'altitude (loi puissance, puis décroissance après 15 km)', 'Surface mean wind 8 m/s: magnitude versus altitude (power law, then decay after 15 km)'), xLabel: 'altitude [km]', yLabel: tr('module [m/s]', 'magnitude [m/s]'), series: [{ name: tr('noyau', 'kernel'), x: hh, y: vm }] });
  return finish('vent-profil', t0, rows, charts);
}

// ---------------------------------------------------------------------------------------------------------------- Dryden
const N_MC = 1_000_000;
function runDryden(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const charts: VerifChart[] = [];
  const SIGMA = 2;
  const L = 200;
  const V = 100;
  const DT = 0.02;
  const tau = L / V;
  const d = new DrydenLateralTurbulence(SIGMA, L, 42);
  const y = new Float64Array(N_MC);
  for (let i = 0; i < N_MC; i += 1) y[i] = d.step(V, DT);
  const m = sampleMoments(y);
  const lyap = drydenDiscreteVariance(SIGMA, L, V, DT) / (SIGMA * SIGMA);
  rows.push(rowMax(tr(`Variance de la sortie (1 000 000 pas de ${DT} s, V = ${V} m/s, L = ${L} m, σ = ${SIGMA} m/s) rapportée à σ² : 1 attendu (identité exacte de la théorie continue)`, `Output variance (1,000,000 steps of ${DT} s, V = ${V} m/s, L = ${L} m, σ = ${SIGMA} m/s) relative to σ²: 1 expected (exact identity of the continuous theory)`), m.variance / (SIGMA * SIGMA) - 1, 0.05, tr('(relatif)', '(relative)'), tr('biais statistique de cette graine +3,07 % ; tolérance resserrée de 8 % à 5 % après la revue (un σ de 1,9 au lieu de 2 donne −7 % et échoue désormais)', 'statistical bias of this seed +3.07 %; tolerance tightened from 8 % to 5 % after review (a σ of 1.9 instead of 2 gives −7 % and now fails)')));
  rows.push(rowMax(tr('Variance mesurée contre la variance EXACTE du schéma discret (équation de Lyapunov du schéma de Heun)', 'Measured variance against the EXACT variance of the discrete scheme (Lyapunov equation of the Heun scheme)'), m.variance / (SIGMA * SIGMA) / lyap - 1, 0.05, tr('(relatif)', '(relative)'), tr(`variance discrète exacte = ${lyap.toFixed(6)} σ² : l'erreur de pas de ${DT} s est négligeable ici`, `exact discrete variance = ${lyap.toFixed(6)} σ²: the ${DT} s step error is negligible here`)));
  rows.push(rowMax(tr('Moyenne de la sortie : nulle', 'Output mean: zero'), m.mean / SIGMA, 0.03, tr('(en σ)', '(in σ)'), tr('erreur statistique ≈ 0,014 σ', 'statistical error ≈ 0.014 σ')));
  // autocorrélation
  const lags = [0.25, 0.5, 1, 2, 3];
  let eAcf = 0;
  const lx: number[] = [];
  const ly: number[] = [];
  const lr: number[] = [];
  for (let k = 1; k <= 60; k += 1) { const t = k * 0.1; lx.push(t); ly.push(sampleAcf(y, Math.round(t / DT))); lr.push(drydenAcfRef(t, tau)); }
  for (const f of lags) eAcf = Math.max(eAcf, Math.abs(sampleAcf(y, Math.round((f * tau) / DT)) - drydenAcfRef(f * tau, tau)));
  rows.push(rowMax(tr(`Autocorrélation aux décalages ${lags.join('τ, ')}τ (τ = L/V = ${tau} s) contre ρ(t) = (1 − t/2τ)e^{−t/τ} (MIL-HDBK-1797 : R(ξ) = σ²(1 − ξ/2L)e^{−ξ/L})`, `Autocorrelation at lags ${lags.join('τ, ')}τ (τ = L/V = ${tau} s) against ρ(t) = (1 − t/2τ)e^{−t/τ} (MIL-HDBK-1797: R(ξ) = σ²(1 − ξ/2L)e^{−ξ/L})`), eAcf, 0.02, tr('(absolu)', '(absolute)'), tr('tolérance resserrée de 0,05 à 0,02 après la revue (un L erroné de 10 % donnait 0,041 et passait) ; mesuré 0,009', 'tolerance tightened from 0.05 to 0.02 after review (an L off by 10 % gave 0.041 and passed); measured 0.009')));
  charts.push({ title: tr('Autocorrélation de la turbulence de Dryden : simulation du noyau contre la théorie', 'Dryden turbulence autocorrelation: kernel simulation versus theory'), xLabel: tr('décalage [s]', 'lag [s]'), yLabel: 'ρ', series: [{ name: tr('noyau (1 000 000 pas)', 'kernel (1,000,000 steps)'), x: lx, y: ly }, { name: tr('théorie', 'theory'), x: lx, y: lr, dashed: true }] });
  // invariance en V et en dt : variance discrète exacte
  const lyaps = [[5, 0.02], [25, 0.02], [100, 0.02], [300, 0.02], [100, 0.004], [100, 0.2]].map(([v, dt]) => ({ v: v!, dt: dt!, r: drydenDiscreteVariance(SIGMA, L, v!, dt!) / (SIGMA * SIGMA) }));
  rows.push(rowMax(tr('Variance discrète exacte rapportée à σ², pour V de 5 à 300 m/s et un pas de 0,004 à 0,2 s (le gain σ√(L/πV) compense τ = L/V)', 'Exact discrete variance relative to σ², for V from 5 to 300 m/s and a step from 0.004 to 0.2 s (the gain σ√(L/πV) compensates τ = L/V)'), Math.max(...lyaps.slice(0, 5).map((l) => Math.abs(l.r - 1))), 1e-3, tr('(relatif)', '(relative)'), lyaps.map((l) => `V=${l.v} dt=${l.dt} : ${l.r.toFixed(5)}`).join(' ; ') + tr(` ; à dt = 0,2 s l'erreur atteint ${(100 * Math.abs(lyaps[5]!.r - 1)).toFixed(2)} % (non comptée : le noyau utilise ≤ 0,02 s)`, `; at dt = 0.2 s the error reaches ${(100 * Math.abs(lyaps[5]!.r - 1)).toFixed(2)} % (not counted: the kernel uses ≤ 0.02 s)`)));
  // deux axes décorrélés
  const wf = new WindField3D({ meanSurfaceMS: 0, directionDeg: 0, drydenSigmaMS: SIGMA, drydenScaleLengthM: L, seed: 42 });
  const out = new Float64Array(3);
  const nN = 400_000;
  const aN = new Float64Array(nN);
  const aE = new Float64Array(nN);
  const stub = new Float64Array(8);
  for (let i = 0; i < nN; i += 1) { wf.stepTurbulence(V, DT, stub, 0); wf.evaluateNed(0, 100, out); aN[i] = out[0]!; aE[i] = out[1]!; }
  let cNE = 0;
  const mN = sampleMoments(aN);
  const mE = sampleMoments(aE);
  for (let i = 0; i < nN; i += 1) cNE += (aN[i]! - mN.mean) * (aE[i]! - mE.mean);
  cNE /= nN * Math.sqrt(mN.variance * mE.variance);
  rows.push(rowMax(tr('Corrélation entre les axes Nord et Est (deux filtres, deux graines différentes)', 'Correlation between the North and East axes (two filters, two different seeds)'), cNE, 0.06, '', tr('erreur statistique ≈ 0,02 pour 400 000 pas', 'statistical error ≈ 0.02 for 400,000 steps')));
  rows.push(rowMax(tr('Variances des deux axes égales à σ² (400 000 pas)', 'Variances of both axes equal to σ² (400,000 steps)'), Math.max(Math.abs(mN.variance / (SIGMA * SIGMA) - 1), Math.abs(mE.variance / (SIGMA * SIGMA) - 1)), 0.12, tr('(relatif)', '(relative)'), tr('tolérance plus large : moins de pas, erreur attendue 4 à 5 %', 'wider tolerance: fewer steps, expected error 4 to 5 %')));
  // reproductibilité
  const d1 = new DrydenLateralTurbulence(SIGMA, L, 7);
  const d2 = new DrydenLateralTurbulence(SIGMA, L, 7);
  const d3 = new DrydenLateralTurbulence(SIGMA, L, 8);
  let diff = 0;
  let diffSeed = 0;
  for (let i = 0; i < 1000; i += 1) { const a1 = d1.step(V, DT); diff = Math.max(diff, Math.abs(a1 - d2.step(V, DT))); diffSeed = Math.max(diffSeed, Math.abs(a1 - d3.step(V, DT))); }
  d1.reset(7);
  const d4 = new DrydenLateralTurbulence(SIGMA, L, 7);
  let diffReset = 0;
  for (let i = 0; i < 1000; i += 1) diffReset = Math.max(diffReset, Math.abs(d1.step(V, DT) - d4.step(V, DT)));
  rows.push(rowMax(tr('Reproductibilité : même graine → suites identiques au bit près ; reset(graine) → même suite', 'Reproducibility: same seed → bit-identical sequences; reset(seed) → same sequence'), Math.max(diff, diffReset), 0, 'm/s'));
  rows.push({ label: tr('Deux graines différentes donnent des suites différentes (écart max sur 1000 pas)', 'Two different seeds give different sequences (max deviation over 1000 steps)'), value: `${diffSeed.toFixed(3)} m/s`, tolerance: tr('> 0,1 m/s', '> 0.1 m/s'), verdict: diffSeed > 0.1 ? 'pass' : 'fail' });
  // intensité nulle
  rows.push(rowMax(tr('σ = 0 : sortie exactement nulle', 'σ = 0: output exactly zero'), new DrydenLateralTurbulence(0, L, 1).step(V, DT), 0, 'm/s'));
  // variance sous V variable (point d'attention : états non remis à l'échelle)
  const dv = new DrydenLateralTurbulence(SIGMA, L, 99);
  const win: number[][] = [[], [], [], []];
  const nv = 800_000;
  for (let i = 0; i < nv; i += 1) { const vv = 50 + 450 * (i / nv); win[Math.min(3, Math.floor((4 * i) / nv))]!.push(dv.step(vv, DT)); }
  const vars = win.map((w) => sampleMoments(w).variance / (SIGMA * SIGMA));
  rows.push({ label: tr('Vitesse variable : la vitesse passe de 50 à 500 m/s en 16 000 s ; variance par quart rapportée à σ²', 'Variable speed: speed goes from 50 to 500 m/s in 16,000 s; variance per quarter relative to σ²'), value: vars.map((v) => v.toFixed(3)).join(' ; '), reference: tr('les états z ne sont pas remis à l\'échelle quand τ change : à la vitesse de montée d\'une fusée (τ varie de ±10 % par seconde au plus) l\'effet est négligeable ; ici la rampe est lente, la variance reste proche de 1', 'the z states are not rescaled when τ changes: at a rocket\'s climb rate (τ varies by ±10 % per second at most) the effect is negligible; here the ramp is slow, the variance stays close to 1'), tolerance: tr('0,94 à 1,06 (resserré après la revue)', '0.94 to 1.06 (tightened after review)'), verdict: vars.every((v) => v > 0.94 && v < 1.06) ? 'pass' : 'fail' });
  // PRNG
  const p = new SeededPrng(2026);
  const g = new Float64Array(N_MC);
  for (let i = 0; i < N_MC; i += 1) g[i] = p.nextGaussian();
  const pm = sampleMoments(g);
  rows.push(rowMax(tr('Générateur gaussien (Mulberry32 + Box-Muller), 1 000 000 tirages : moyenne', 'Gaussian generator (Mulberry32 + Box-Muller), 1,000,000 draws: mean'), pm.mean, 5e-3, '', tr('erreur statistique 10⁻³', 'statistical error 10⁻³')));
  rows.push(rowMax(tr('Variance du générateur gaussien : 1', 'Gaussian generator variance: 1'), pm.variance - 1, 0.01, '', tr('erreur statistique 1,4·10⁻³', 'statistical error 1.4·10⁻³')));
  rows.push(rowMax(tr('Kurtosis excédentaire du générateur : 0 (loi normale)', 'Generator excess kurtosis: 0 (normal distribution)'), pm.excessKurtosis, 0.03, '', tr('erreur statistique 5·10⁻³', 'statistical error 5·10⁻³')));
  rows.push(rowMax(tr('Corrélation de décalage 1 du générateur (les deux tirages de Box-Muller sont consécutifs)', 'Generator lag-1 correlation (the two Box-Muller draws are consecutive)'), pm.lag1, 5e-3, '', tr('erreur statistique 10⁻³', 'statistical error 10⁻³')));
  return finish('vent-dryden', t0, rows, charts);
}

// ---------------------------------------------------------------------------------------------------------------- intégration au noyau et étude du vol sous vent
interface FlightData { readonly vehicle: VehicleSpec; readonly propulsion: PropulsionTableSpec }
let flightData: FlightData | null = null;
/** Les données du micro-lanceur (data/vehicles/generique.json, data/tables/propulsion_0d_generique.json) sont fournies par l'appelant : ce paquet n'importe pas de fichier hors de src. */
export function setVentFlightData(vehicle: VehicleSpec, propulsion: PropulsionTableSpec): void {
  flightData = { vehicle, propulsion };
}

/** Données du micro-lanceur fournies par setVentFlightData (réutilisées par les épreuves du Stateflow). */
export function getVentFlightData(): FlightData | null {
  return flightData;
}

interface FlightCase { wind: number; dir: number; jet: number; sigma: number; airRelative?: boolean }
interface FlightResult { altKm: number; alphaMaxDeg: number; tAlphaMax: number; betaMaxDeg: number; qMaxKPa: number; xs: number[]; alt: number[]; probe?: { t: number; alt: number; vAir: number; vN: number; vE: number; vD: number } }
function flyMicro(c: FlightCase, tEnd = 90): FlightResult {
  const { vehicle, propulsion } = flightData!;
  const P = DEFAULT_GENERIQUE_ASCENT_PARAMS;
  const ctrl = new GravityTurnController({ kp: P.kp, kd: P.kd, ki: P.ki ?? 0, stateflowEnabled: true, integralLimitRad: 0.08, useNotch: P.useNotch, notchF0Hz: P.notchF0Hz, notchZetaNum: P.notchZetaNum, notchZetaDen: P.notchZetaDen, towerHeightM: vehicle.pad.towerHeightM, authorityGainScheduling: true, airRelativeGuidance: Boolean(c.airRelative), betaMaxDeg: P.betaMaxDeg, tKickS: P.tKickS, kickDeg: P.kickDeg, kickDurationS: P.kickDurationS, azimuthDeg: 90, qBucketStartPa: P.qBucketStartPa, qLimitPa: P.qLimitPa, throttleMin: P.throttleMin, tBucketEndS: P.tBucketEndS } as never);
  const k = new RocketKernel();
  k.setWindField({ meanSurfaceMS: c.wind, directionDeg: c.dir, drydenSigmaMS: c.sigma, seed: 11, jetStreamPeakMS: c.jet, jetStreamAltM: 11800, jetStreamWidthM: 3200, jetStreamDirDeg: c.dir, jetStreamVeerDegPerKm: 4.5 });
  const sc = { id: 'VENT', title: 'étude du vent', initial: { latDeg: 28.57, lonDeg: -80.65, altM: 0, azimuthDeg: 90, pitchDeg: 90 }, flags: { ...PRESET_PHYSICS_N3, windAndDryden: true }, propulsionMode: 'steady_only', dtInternalS: 0.02, prngSeed: 7 } as unknown as ScenarioSpec;
  let v = k.reset(vehicle, sc, ctrl as never, propulsion);
  let amax = 0, tA = 0, bmax = 0, qmax = 0;
  let probe: FlightResult['probe'];
  const xs: number[] = [];
  const alt: number[] = [];
  for (let i = 0; i < Math.round(tEnd / 0.2); i += 1) {
    v = k.step_frame(0.2);
    const dg = v.diag;
    if (!Number.isFinite(dg[DIAG_INDEX.ALT_M]!)) return { altKm: -1, alphaMaxDeg: 1e9, tAlphaMax: v.t, betaMaxDeg: 0, qMaxKPa: 0, xs, alt };
    const a = Math.abs(dg[DIAG_INDEX.ALPHA_RAD]!) * 57.2958;
    if (v.t > 5 && dg[DIAG_INDEX.Q_DYN_PA]! > 5000 && a > amax) { amax = a; tA = v.t; }
    bmax = Math.max(bmax, Math.abs(dg[DIAG_INDEX.BETA_PITCH_RAD]!) * 57.2958);
    qmax = Math.max(qmax, dg[DIAG_INDEX.Q_DYN_PA]!);
    if (i % 25 === 0) { xs.push(v.t); alt.push(dg[DIAG_INDEX.ALT_M]! / 1000); }
    if (!probe && v.t >= 20) probe = { t: v.t, alt: dg[DIAG_INDEX.ALT_M]!, vAir: dg[DIAG_INDEX.V_AIR_M_S]!, vN: dg[DIAG_INDEX.V_NED_N]!, vE: dg[DIAG_INDEX.V_NED_E]!, vD: dg[DIAG_INDEX.V_NED_D]! };
  }
  return { altKm: v.diag[DIAG_INDEX.ALT_M]! / 1000, alphaMaxDeg: amax, tAlphaMax: tA, betaMaxDeg: bmax, qMaxKPa: qmax / 1000, xs, alt, probe };
}

function runFlight(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const charts: VerifChart[] = [];
  if (!flightData) {
    rows.push({ label: tr('Données du micro-lanceur non fournies à cette épreuve (setVentFlightData)', 'Micro-launcher data not supplied to this test (setVentFlightData)'), value: tr('épreuve non exécutée', 'test not run'), verdict: 'info' });
    return finish('vent-vol', t0, rows, charts);
  }
  // 1. le noyau applique le vent relatif : vitesse air au sol = vent à 1 m
  {
    const { vehicle, propulsion } = flightData;
    const k = new RocketKernel();
    k.setWindField({ meanSurfaceMS: 8, directionDeg: 100, drydenSigmaMS: 0 });
    const sc = { id: 'VENT0', title: 'vent au sol', initial: { latDeg: 28.57, lonDeg: -80.65, altM: 0, azimuthDeg: 90, pitchDeg: 90 }, flags: { ...DEFAULT_N1_FLAGS, atmosphere: true, windAndDryden: true }, propulsionMode: 'steady_only', dtInternalS: 0.01, prngSeed: 1 } as unknown as ScenarioSpec;
    const ctrl = new GravityTurnController({ kp: 1, kd: 1 } as never);
    k.reset(vehicle, sc, ctrl as never, propulsion);
    const v = k.step_frame(0.01);
    const wRef = meanWindRef(Math.max(v.diag[DIAG_INDEX.ALT_M]!, 1), 8, 0.143);
    rows.push(rowMax(tr('Sur le pas de tir (t = 0,01 s) : module du vent du diagnostic égal à la formule de profil à l\'altitude du véhicule', 'On the launch pad (t = 0.01 s): diagnostic wind magnitude equal to the profile formula at the vehicle altitude'), v.diag[DIAG_INDEX.WIND_SPEED_M_S]! / wRef - 1, 1e-6, tr('(relatif)', '(relative)'), tr(`vent mesuré ${v.diag[DIAG_INDEX.WIND_SPEED_M_S]!.toFixed(4)} m/s à ${v.diag[DIAG_INDEX.ALT_M]!.toFixed(3)} m`, `measured wind ${v.diag[DIAG_INDEX.WIND_SPEED_M_S]!.toFixed(4)} m/s at ${v.diag[DIAG_INDEX.ALT_M]!.toFixed(3)} m`)));
    // interrupteur windAndDryden : sans lui le vent est exactement nul
    const kOff = new RocketKernel();
    kOff.setWindField({ meanSurfaceMS: 8, directionDeg: 100, drydenSigmaMS: 2 });
    kOff.reset(vehicle, { ...sc, flags: { ...sc.flags, windAndDryden: false } } as ScenarioSpec, new GravityTurnController({ kp: 1, kd: 1 } as never) as never, propulsion);
    const vOff = kOff.step_frame(0.01);
    rows.push(rowMax(tr('Interrupteur windAndDryden désactivé : le vent du diagnostic est exactement nul malgré un champ de vent configuré', 'windAndDryden switch off: diagnostic wind exactly zero despite a configured wind field'), vOff.diag[DIAG_INDEX.WIND_SPEED_M_S]!, 0, 'm/s'));
    const vAir = v.diag[DIAG_INDEX.V_AIR_M_S]!;
    const vUp = Math.abs(v.diag[DIAG_INDEX.V_NED_D]!);
    rows.push(rowMax(tr('Vitesse relative à l\'air = |v_sol − vent| : l\'engin quasi immobile voit le vent (vitesse horizontale de 5,8 m/s + montée de quelques cm/s)', 'Airspeed = |v_ground − wind|: the nearly motionless vehicle sees the wind (horizontal speed of 5.8 m/s + a few cm/s of climb)'), vAir / Math.hypot(wRef, vUp) - 1, 2e-3, tr('(relatif)', '(relative)'), tr(`vitesse air ${vAir.toFixed(4)} m/s pour un vent de ${wRef.toFixed(4)} m/s et une montée de ${vUp.toFixed(3)} m/s`, `airspeed ${vAir.toFixed(4)} m/s for a wind of ${wRef.toFixed(4)} m/s and a climb of ${vUp.toFixed(3)} m/s`)));
  }
  // 2. étude du vol du micro-lanceur
  const nominal = flyMicro({ wind: 0, dir: 90, jet: 0, sigma: 0 });
  const jet = flyMicro({ wind: 0, dir: 100, jet: 30, sigma: 1.8 });
  const wind = flyMicro({ wind: 8, dir: 100, jet: 0, sigma: 1.8 });
  const windNoTurb = flyMicro({ wind: 8, dir: 100, jet: 0, sigma: 0 });
  const windAir = flyMicro({ wind: 8, dir: 100, jet: 0, sigma: 0, airRelative: true });
  const fmt = (r: FlightResult) => tr(`altitude ${r.altKm.toFixed(1)} km, α max ${r.alphaMaxDeg.toFixed(1)}° (t = ${r.tAlphaMax.toFixed(0)} s), β max ${r.betaMaxDeg.toFixed(1)}°, q max ${r.qMaxKPa.toFixed(0)} kPa`, `altitude ${r.altKm.toFixed(1)} km, α max ${r.alphaMaxDeg.toFixed(1)}° (t = ${r.tAlphaMax.toFixed(0)} s), β max ${r.betaMaxDeg.toFixed(1)}°, q max ${r.qMaxKPa.toFixed(0)} kPa`);
  const flies = (r: FlightResult) => r.alphaMaxDeg < 20 && r.altKm > 20;
  const tumbles = (r: FlightResult) => r.alphaMaxDeg > 90;
  rows.push({ label: tr('Micro-lanceur, vol de 90 s sans vent (guidage de gravité sur la vitesse sol)', 'Micro-launcher, 90 s flight with no wind (gravity-turn guidance on ground speed)'), value: fmt(nominal), tolerance: tr('vole : α < 20° et altitude > 20 km', 'flies: α < 20° and altitude > 20 km'), verdict: flies(nominal) ? 'pass' : 'fail' });
  rows.push({ label: tr('Micro-lanceur, jet-stream de 30 m/s SEUL (cœur à 11,8 km, turbulence 1,8 m/s) : le jet-stream n\'est PAS la cause de l\'échec cité à la fiche 57', 'Micro-launcher, 30 m/s jet stream ALONE (core at 11.8 km, 1.8 m/s turbulence): the jet stream is NOT the cause of the failure cited in sheet 57'), value: fmt(jet), tolerance: tr('vole : α < 20° et altitude > 20 km', 'flies: α < 20° and altitude > 20 km'), verdict: flies(jet) ? 'pass' : 'fail' });
  rows.push({ label: tr('Micro-lanceur, vent moyen de 8 m/s SEUL (direction 100°, vent arrière), guidage sur la vitesse sol : l\'engin bascule', 'Micro-launcher, 8 m/s mean wind ALONE (direction 100°, tailwind), guidance on ground speed: the vehicle tumbles'), value: fmt(wind), tolerance: tr('bascule confirmée : α max > 90°', 'tumble confirmed: α max > 90°'), verdict: tumbles(wind) ? 'pass' : 'fail', reference: tr('critère du diagnostic fixé avant la mesure ; c\'est le vent moyen et non le jet-stream (30 m/s) qui fait échouer le PID de la fiche 57', 'diagnostic criterion fixed before the measurement; it is the mean wind, not the jet stream (30 m/s), that makes the sheet 57 PID fail') });
  rows.push({ label: tr('Même vol sans turbulence de Dryden : l\'échec ne vient pas de la turbulence', 'Same flight without Dryden turbulence: the failure does not come from turbulence'), value: fmt(windNoTurb), tolerance: tr('bascule confirmée : α max > 90°', 'tumble confirmed: α max > 90°'), verdict: tumbles(windNoTurb) ? 'pass' : 'fail' });
  // signe du vent : en vol (vitesse sol horizontale non nulle) |v − w| et |v + w| diffèrent, contrairement au pas de tir
  const pr = windNoTurb.probe;
  if (pr) {
    const wm = meanWindRef(Math.max(pr.alt, 1), 8, 0.143);
    const wN = wm * Math.cos((100 * Math.PI) / 180);
    const wE = wm * Math.sin((100 * Math.PI) / 180);
    const minus = Math.hypot(pr.vN - wN, pr.vE - wE, pr.vD);
    const plus = Math.hypot(pr.vN + wN, pr.vE + wE, pr.vD);
    rows.push(rowMax(tr(`Signe du vent en vol (t = ${pr.t.toFixed(1)} s, altitude ${pr.alt.toFixed(0)} m, vitesse sol Est ${pr.vE.toFixed(1)} m/s, vent ${wm.toFixed(1)} m/s vers 100°) : vitesse air du noyau contre |v_sol − vent|`, `Wind sign in flight (t = ${pr.t.toFixed(1)} s, altitude ${pr.alt.toFixed(0)} m, ground speed East ${pr.vE.toFixed(1)} m/s, wind ${wm.toFixed(1)} m/s toward 100°): kernel airspeed against |v_ground − wind|`), pr.vAir / minus - 1, 2e-3, tr('(relatif)', '(relative)'), tr(`|v_sol − vent| = ${minus.toFixed(2)} m/s ; la mauvaise convention |v_sol + vent| donnerait ${plus.toFixed(2)} m/s (écart ${(100 * Math.abs(plus / minus - 1)).toFixed(1)} %) ; vitesse air du noyau ${pr.vAir.toFixed(2)} m/s`, `|v_ground − wind| = ${minus.toFixed(2)} m/s; the wrong convention |v_ground + wind| would give ${plus.toFixed(2)} m/s (deviation ${(100 * Math.abs(plus / minus - 1)).toFixed(1)} %); kernel airspeed ${pr.vAir.toFixed(2)} m/s`)));
    rows.push({ label: tr('La mauvaise convention de signe serait discernable à cette tolérance', 'The wrong sign convention would be detectable at this tolerance'), value: tr(`${(100 * Math.abs(plus / minus - 1)).toFixed(1)} % d'écart entre les deux conventions`, `${(100 * Math.abs(plus / minus - 1)).toFixed(1)} % deviation between the two conventions`), tolerance: tr('> 1 % (tolérance de la ligne précédente : 0,2 %)', '> 1 % (tolerance of the previous row: 0.2 %)'), verdict: Math.abs(plus / minus - 1) > 0.01 ? 'pass' : 'fail' });
  }
  rows.push({ label: tr('Expérience : même vent, mais le guidage suit la vitesse par rapport à l\'AIR (vitesse sol − vent) : l\'engin vole', 'Experiment: same wind, but guidance follows the AIR speed (ground speed − wind): the vehicle flies'), value: fmt(windAir), tolerance: tr('vole : α < 20° et altitude > 20 km', 'flies: α < 20° and altitude > 20 km'), verdict: flies(windAir) ? 'pass' : 'fail', reference: tr('la loi du noyau n\'est PAS modifiée : le guidage de l\'expérience est enveloppé autour du régulateur ; le signe du vent (vers 100°) est confirmé par le fait que la correction l\'améliore', 'the kernel law is NOT modified: the experiment\'s guidance is wrapped around the regulator; the wind sign (toward 100°) is confirmed by the correction improving the flight') });
  // balayage
  const winds = [0, 2, 4, 6, 8];
  const sweep = winds.map((w) => flyMicro({ wind: w, dir: 100, jet: 0, sigma: 1.8 }));
  rows.push({ label: tr('Balayage du vent moyen de surface 0, 2, 4, 6, 8 m/s (guidage sur la vitesse sol) : altitude finale à 90 s', 'Mean surface wind sweep 0, 2, 4, 6, 8 m/s (guidance on ground speed): final altitude at 90 s'), value: sweep.map((r, i) => `${winds[i]} m/s : ${r.altKm.toFixed(1)} km (α max ${r.alphaMaxDeg.toFixed(0)}°)`).join(' ; '), reference: tr('tout vent à partir de 4 m/s bascule le micro-lanceur ; plus le vent est fort, plus tôt', 'any wind from 4 m/s up tips the micro-launcher over; the stronger the wind, the earlier'), verdict: 'info' });
  // limite d'emploi : plus grand vent moyen de surface (vent arrière, direction 100°) pour lequel l'incidence reste < 20° pendant 90 s, par dichotomie
  let lo = 0;
  let hi = 8;
  for (let i = 0; i < 5; i += 1) { const m = (lo + hi) / 2; if (flyMicro({ wind: m, dir: 100, jet: 0, sigma: 1.8 }).alphaMaxDeg < 20) lo = m; else hi = m; }
  rows.push({ label: tr('LIMITE D\'EMPLOI du micro-lanceur avec ce guidage : plus grand vent moyen de surface (à 10 m, vent arrière dirigé vers 100°, turbulence 1,8 m/s) qui laisse l\'incidence sous 20° pendant 90 s', 'OPERATING LIMIT of the micro-launcher with this guidance: largest mean surface wind (at 10 m, tailwind toward 100°, 1.8 m/s turbulence) that keeps the angle of attack under 20° for 90 s'), value: tr(`entre ${lo.toFixed(2)} et ${hi.toFixed(2)} m/s`, `between ${lo.toFixed(2)} and ${hi.toFixed(2)} m/s`), reference: tr('dichotomie sur 5 vols ; autres directions (étude de la fiche 65) : vent de travers (190°) ≈ 8,3 m/s, vent du nord (10°) ≈ 6,8 m/s, vent de face (280°) > 12 m/s ; le vent de 4 m/s fait déjà perdre de l\'altitude (15 km à 90 s au lieu de 22 km)', 'bisection over 5 flights; other directions (sheet 65 study): crosswind (190°) ≈ 8.3 m/s, north wind (10°) ≈ 6.8 m/s, headwind (280°) > 12 m/s; a 4 m/s wind already loses altitude (15 km at 90 s instead of 22 km)'), tolerance: tr('limite entre 4 et 6 m/s (fixée par le balayage précédent)', 'limit between 4 and 6 m/s (set by the previous sweep)'), verdict: lo > 4 && hi < 6 ? 'pass' : 'fail' });
  // guidage sur la vitesse AIR (option du régulateur, fiche 86) : balayage et limite d'emploi
  const windsA = [4, 8, 12, 16, 20];
  const sweepA = windsA.map((w) => flyMicro({ wind: w, dir: 100, jet: 0, sigma: 1.8, airRelative: true }));
  rows.push({ label: tr('Guidage sur la vitesse AIR (airRelativeGuidance, option désactivée par défaut) : balayage du vent moyen de surface 4, 8, 12, 16, 20 m/s (vent arrière 100°, turbulence 1,8 m/s) : altitude à 90 s et incidence maximale', 'Guidance on AIR speed (airRelativeGuidance, option off by default): mean surface wind sweep 4, 8, 12, 16, 20 m/s (tailwind 100°, 1.8 m/s turbulence): altitude at 90 s and maximum angle of attack'), value: sweepA.map((r, i) => `${windsA[i]} m/s : ${r.altKm.toFixed(1)} km (α max ${r.alphaMaxDeg.toFixed(1)}°)`).join(' ; '), reference: tr('au-delà de la limite de 4,7 m/s du guidage sur la vitesse sol', 'beyond the 4.7 m/s limit of ground-speed guidance'), verdict: 'info' });
  let loA = 8; let hiA = 40;
  for (let i = 0; i < 6; i += 1) { const m = (loA + hiA) / 2; if (flyMicro({ wind: m, dir: 100, jet: 0, sigma: 1.8, airRelative: true }).alphaMaxDeg < 20) loA = m; else hiA = m; }
  rows.push({ label: tr('LIMITE D\'EMPLOI avec le guidage sur la vitesse air : plus grand vent moyen de surface (vent arrière 100°) qui laisse l\'incidence sous 20° pendant 90 s', 'OPERATING LIMIT with airspeed guidance: largest mean surface wind (tailwind 100°) that keeps the angle of attack under 20° for 90 s'), value: tr(`entre ${loA.toFixed(1)} et ${hiA.toFixed(1)} m/s (contre 4,7 m/s en guidant sur la vitesse sol)`, `between ${loA.toFixed(1)} and ${hiA.toFixed(1)} m/s (versus 4.7 m/s with ground-speed guidance)`), tolerance: tr('au moins 8 m/s', 'at least 8 m/s'), verdict: loA >= 8 ? 'pass' : 'fail', reference: tr('le vent est fourni au régulateur par l\'observation (vAirNed) ; sans option, le comportement est inchangé', 'the wind is supplied to the regulator by the observation (vAirNed); without the option, behaviour is unchanged') });
  const calmGround = flyMicro({ wind: 0, dir: 100, jet: 0, sigma: 0 });
  const calmAir = flyMicro({ wind: 0, dir: 100, jet: 0, sigma: 0, airRelative: true });
  rows.push(rowMax(tr('Sans vent, les deux guidages donnent le même vol (altitude à 90 s, écart)', 'With no wind, both guidance modes give the same flight (altitude at 90 s, deviation)'), calmGround.altKm - calmAir.altKm, 1e-9, 'km', tr('vitesse air = vitesse sol quand le vent est nul', 'airspeed = ground speed when the wind is zero')));
  charts.push({ title: tr('Micro-lanceur, vent moyen 8 m/s : altitude selon le temps', 'Micro-launcher, 8 m/s mean wind: altitude versus time'), xLabel: 't [s]', yLabel: 'altitude [km]', series: [{ name: tr('guidage sur la vitesse sol (basculement)', 'ground-speed guidance (tumble)'), x: wind.xs, y: wind.alt }, { name: tr('guidage sur la vitesse air', 'airspeed guidance'), x: windAir.xs, y: windAir.alt }, { name: tr('sans vent', 'no wind'), x: nominal.xs, y: nominal.alt, dashed: true }] });
  return finish('vent-vol', t0, rows, charts);
}

// ---------------------------------------------------------------------------------------------------------------- calcul à la main
function runHand(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const out = new Float64Array(3);
  // 8 m/s au sol, 10 km : 8 × 1000^0,143 = 8 × e^{0,143 × 6,907755} = 8 × e^{0,987809} = 8 × 2,68556 = 21,484 m/s
  const wf = new WindField3D({ meanSurfaceMS: 8, directionDeg: 0 });
  wf.evaluateNed(0, 10000, out);
  rows.push(rowMax(tr('Vent moyen à 10 km, à la main : 8 × 1000^0,143 = 8 × e^{0,98781} = 21,484 m/s, contre le noyau', 'Mean wind at 10 km, by hand: 8 × 1000^0.143 = 8 × e^{0.98781} = 21.484 m/s, against the kernel'), out[0]! / 21.484 - 1, 2e-4, tr('(relatif)', '(relative)'), tr('chiffres à la main : ln 1000 = 6,907755 ; 0,143 × 6,907755 = 0,987809 ; e^0,987809 = 2,68556', 'hand figures: ln 1000 = 6.907755; 0.143 × 6.907755 = 0.987809; e^0.987809 = 2.68556')));
  rows.push(rowMax(tr('Rafale à d/4, à la main : ½·w_m·(1 − cos π/2) = w_m/2, contre le noyau (w_m = 9, d = 20)', 'Gust at d/4, by hand: ½·w_m·(1 − cos π/2) = w_m/2, against the kernel (w_m = 9, d = 20)'), gust1MinusCos(5, 9, 20) - 4.5, 1e-12, 'm/s'));
  // identité de la variance : ∫(1 + 3x²)/(1 + x²)² dx = π/2 + 3π/2 = 2π  ⇒  σ_y² = (1/2π)·π·g²·(1/τ)·2π = σ²
  const small = drydenDiscreteVariance(2, 200, 100, 1e-4) / 4;
  rows.push(rowMax(tr('Variance du filtre de Dryden à pas tendant vers 0 : 1·σ² (identité des intégrales, voir les étapes), référence seule', 'Dryden filter variance as the step tends to 0: 1·σ² (integral identity, see the steps), reference only'), small - 1, 1e-3, tr('(relatif)', '(relative)'), tr('équation de Lyapunov du schéma discret à pas 10⁻⁴ s, sans appel au noyau', 'Lyapunov equation of the discrete scheme at a 10⁻⁴ s step, without calling the kernel')));
  const dk = new DrydenLateralTurbulence(2, 200, 77);
  const ys = new Float64Array(600_000);
  for (let i = 0; i < ys.length; i += 1) ys[i] = dk.step(100, 0.005);
  rows.push(rowMax(tr('Même identité sur le NOYAU : variance de la sortie de DrydenLateralTurbulence (600 000 pas de 5 ms, V = 100 m/s, σ = 2 m/s, graine 77) rapportée à σ², 1 attendu', 'Same identity on the KERNEL: output variance of DrydenLateralTurbulence (600,000 steps of 5 ms, V = 100 m/s, σ = 2 m/s, seed 77) relative to σ², 1 expected'), sampleMoments(ys).variance / 4 - 1, 0.06, tr('(relatif)', '(relative)'), tr('erreur statistique ≈ 3 % pour cette durée ; tolérance 6 %', 'statistical error ≈ 3 % for this duration; tolerance 6 %')));
  const steps = [
    tr(String.raw`V(h)=V_{10}\left(\dfrac{h}{10\,\mathrm{m}}\right)^{0{,}143}\ \Rightarrow\ V(10\,\mathrm{km})=8\times 1000^{0{,}143}=8\,e^{0{,}143\ln 1000}=8\times 2{,}68556=21{,}484\ \mathrm{m/s}`, String.raw`V(h)=V_{10}\left(\dfrac{h}{10\,\mathrm{m}}\right)^{0.143}\ \Rightarrow\ V(10\,\mathrm{km})=8\times 1000^{0.143}=8\,e^{0.143\ln 1000}=8\times 2.68556=21.484\ \mathrm{m/s}`),
    String.raw`w(s)=\dfrac{w_m}{2}\left(1-\cos\dfrac{2\pi s}{d}\right)\ \Rightarrow\ w(d/4)=\dfrac{w_m}{2}(1-0)=\dfrac{w_m}{2}\quad;\quad \int_0^d w\,ds=\dfrac{w_m d}{2}`,
    String.raw`|H(j\omega)|^2=\sigma^2\dfrac{L}{\pi V}\dfrac{1+3\tau^2\omega^2}{(1+\tau^2\omega^2)^2},\quad \int_{-\infty}^{\infty}\dfrac{1+3x^2}{(1+x^2)^2}dx=\dfrac{\pi}{2}+\dfrac{3\pi}{2}=2\pi`,
    tr(String.raw`\sigma_y^2=\dfrac{1}{2\pi}\cdot\pi\cdot\sigma^2\dfrac{L}{\pi V}\cdot\dfrac{2\pi}{\tau}=\sigma^2\dfrac{L}{V\tau}=\sigma^2\quad(\text{bruit blanc de densité }\pi,\ \tau=L/V)`, String.raw`\sigma_y^2=\dfrac{1}{2\pi}\cdot\pi\cdot\sigma^2\dfrac{L}{\pi V}\cdot\dfrac{2\pi}{\tau}=\sigma^2\dfrac{L}{V\tau}=\sigma^2\quad(\text{white noise of density }\pi,\ \tau=L/V)`),
  ];
  return finish('vent-calcul-main', t0, rows, [], steps);
}

export const VENT_RUNNERS: Record<string, () => VerifResult> = {
  'vent-rafale': runGust,
  'vent-profil': runProfile,
  'vent-dryden': runDryden,
  'vent-vol': runFlight,
  'vent-calcul-main': runHand,
};
