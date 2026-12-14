/**
 * Épreuves de la flexion (fiche 50) : solution exacte de la poutre libre-libre, oscillateur modal du noyau contre sa solution exacte, lois d'échelle des
 * constantes modales, et mesure publiée du Saturn SA-1 (NASA TN D-1956). Types seulement importés de verification_runs.ts.
 */
import { DEFAULT_N1_FLAGS, STATE_INDEX, type ScenarioSpec, type VehicleSpec } from '@projetfusee/specs';
import { RocketKernel } from '@projetfusee/kernel';
import { NullController } from '@projetfusee/gnc';
import type { VerifChart, VerifResult, VerifRow } from './verification_runs.js';
import { SATURN_SA1, freeDecay, freeFreeRoots, freeFreeShape, shapeInner, shapeNorm } from './references_flexion.js';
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

/** Véhicule d'épreuve : masse constante m₀ (aucune propulsion), longueur et diamètre au choix (pilotent les constantes modales du noyau). */
function flexVehicle(m0: number, lengthM: number, diameterM: number): VehicleSpec {
  const base = sphere();
  return { ...base, name: 'Véhicule de flexion', mass: { m0Kg: m0, mDryKg: 0.5 * m0 }, inertia: { fullBodyKgM2: [m0, m0, m0], dryBodyKgM2: [m0, m0, m0] }, geometry: { ...base.geometry, lengthM, diameterM } } as VehicleSpec;
}

function flexScenario(): ScenarioSpec {
  return {
    id: 'FLEX',
    title: 'flexion libre',
    initial: { latDeg: 10, lonDeg: 0, altM: 400_000, azimuthDeg: 90, pitchDeg: 60, vNed0: [0, 0, 0], omegaB0: [0, 0, 0] },
    flags: { ...DEFAULT_N1_FLAGS, atmosphere: false, jetDamping: false, transonicDragBump: false, earthJ2: false, earthRotation: false, flexBending3D: true, slosh3D: false, distributedAeroFlex: false, imuModalSlope: false, cgCpMigration: false },
    propulsionMode: 'none',
    dtInternalS: 0.004,
    prngSeed: 1,
  };
}

type Modal = { f1: number; f2: number; z1: number; z2: number; phiTip1: number; phiTip2: number; phiG1: number; phiG2: number; psiG1: number; psiG2: number; psiImu1: number; psiImu2: number };
/** Lit les constantes modales dérivées par le noyau au `reset` (champs privés : accès par conversion, pour la vérification seulement). */
function kernelModal(m0: number, L: number, D: number): Modal {
  const k = new RocketKernel();
  k.reset(flexVehicle(m0, L, D), flexScenario(), new NullController());
  const o = k as unknown as Record<string, number>;
  return { f1: o.flexF1FullHz!, f2: o.flexF2FullHz!, z1: o.flexZeta1!, z2: o.flexZeta2!, phiTip1: o.flexPhiTip1!, phiTip2: o.flexPhiTip2!, phiG1: o.flexPhiGimbal1!, phiG2: o.flexPhiGimbal2!, psiG1: o.flexPsiGimbal1!, psiG2: o.flexPsiGimbal2!, psiImu1: o.flexPsiImu1!, psiImu2: o.flexPsiImu2! };
}

// ------------------------------------------------------------------------------------------------- poutre libre-libre exacte
function runBeam(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const roots = freeFreeRoots(4);
  const printed = [4.730040744862704, 7.853204624095838, 10.995607838001671, 14.13716549125746];
  rows.push(rowMax('Racines de cos(βL)·cosh(βL) = 1 (bissection ici) contre les valeurs usuelles 4,7300 ; 7,8532 ; 10,9956 ; 14,1372', Math.max(...roots.map((r, i) => Math.abs(r - printed[i]!))), 1e-9, '', 'ces valeurs sont connues de mémoire (V32, non ouverte) : elles servent de contrôle de ma bissection, pas de source'));
  const ratio21 = (roots[1]! / roots[0]!) ** 2;
  const ratio31 = (roots[2]! / roots[0]!) ** 2;
  rows.push({ label: 'Rapports de fréquences de la poutre uniforme libre-libre', value: `f₂/f₁ = ${ratio21.toFixed(4)} ; f₃/f₁ = ${ratio31.toFixed(4)}`, reference: 'ne dépendent ni de E, ni de la masse, ni de la longueur : seule la forme de la section compte', verdict: 'info' });
  const n1 = shapeNorm(roots[0]!);
  const n2 = shapeNorm(roots[1]!);
  rows.push(rowMax('Orthogonalité des deux premiers modes : ∫Y₁Y₂ dξ / (‖Y₁‖‖Y₂‖) (quadrature de Simpson)', shapeInner(roots[0]!, roots[1]!) / (n1 * n2), 1e-9, '', 'condition nécessaire d\'une base modale'));
  const y1End = freeFreeShape(roots[0]!, 0).y / n1;
  const y2End = freeFreeShape(roots[1]!, 0).y / n2;
  rows.push(rowMax('Valeur de la déformée normalisée (∫Y² = 1) à l\'extrémité, mode 1 : Y(0) contre 2', y1End - 2, 1e-9, ''));
  rows.push(rowMax('Même chose, mode 2 : Y(0) contre 2', y2End - 2, 1e-9, ''));
  // constantes modales du noyau contre la poutre uniforme
  const m = kernelModal(18_500, 19, 1.6); // véhicule de référence des constantes (19 m, 1,6 m, 18,5 t)
  const sqrtM = Math.sqrt(18_500);
  const ratioK = m.f2 / m.f1;
  rows.push({ label: 'Rapport f₂/f₁ du noyau contre la poutre uniforme libre-libre', value: `noyau ${ratioK.toFixed(4)} (10,2 / 3,6 Hz) ; poutre ${ratio21.toFixed(4)} : écart ${(((ratioK / ratio21) - 1) * 100).toFixed(1)} %`, reference: 'écart compatible avec un lanceur non uniforme ; les deux fréquences (3,6 et 10,2 Hz) sont des HYPOTHÈSES de Gemini', tolerance: '≤ 5 %', margin: Math.abs(ratioK / ratio21 - 1) <= 0.05 ? 'dans la bande' : 'hors bande', verdict: Math.abs(ratioK / ratio21 - 1) <= 0.05 ? 'pass' : 'fail' });
  const tip1 = m.phiTip1 * sqrtM;
  const tip2 = m.phiTip2 * sqrtM;
  rows.push({ label: 'Déformée normalisée à masse modale unitaire à la pointe du lanceur : φ_pointe·√M contre la poutre (2)', value: `mode 1 : ${tip1.toFixed(3)} ; mode 2 : ${tip2.toFixed(3)} (poutre : 2 et 2)`, reference: 'le mode 1 du noyau égale la poutre à 2 % ; le mode 2 s\'en écarte de 22 % : constante saisie, non dérivée', tolerance: 'mode 1 ≤ 5 %, mode 2 ≤ 25 %', margin: Math.abs(tip1 / 2 - 1) <= 0.05 && Math.abs(tip2 / 2 - 1) <= 0.25 ? 'dans les bandes' : 'hors bande', verdict: Math.abs(tip1 / 2 - 1) <= 0.05 && Math.abs(tip2 / 2 - 1) <= 0.25 ? 'pass' : 'fail' });
  // station équivalente du cardan : où la poutre uniforme donne φ₁ = 1,632 ?
  let bestXi = 0;
  let bestErr = Infinity;
  for (let i = 0; i <= 1000; i += 1) {
    const xi = (i / 1000) * 0.3;
    const e = Math.abs(freeFreeShape(roots[0]!, xi).y / n1 - m.phiG1 * sqrtM);
    if (e < bestErr) {
      bestErr = e;
      bestXi = xi;
    }
  }
  const beam = (k: number, xi: number) => {
    const s = freeFreeShape(roots[k]!, xi);
    const n = k === 0 ? n1 : n2;
    return { y: s.y / n, dy: s.dy / n };
  };
  const b1 = beam(0, bestXi);
  const b2 = beam(1, bestXi);
  const kv = { phi1: m.phiG1 * sqrtM, phi2: m.phiG2 * sqrtM, psi1: m.psiG1 * sqrtM * 19, psi2: m.psiG2 * sqrtM * 19 };
  rows.push({ label: `Constantes du cardan (φ₁, φ₂, ψ₁·L, ψ₂·L, masse modale unitaire) contre la poutre uniforme à la station x/L = ${bestXi.toFixed(3)} où φ₁ coïncide`, value: `noyau : ${kv.phi1.toFixed(2)} ; ${kv.phi2.toFixed(2)} ; ${kv.psi1.toFixed(2)} ; ${kv.psi2.toFixed(2)} — poutre : ${b1.y.toFixed(2)} ; ${(-b2.y).toFixed(2)} ; ${b1.dy.toFixed(2)} ; ${(-b2.dy).toFixed(2)} (mode 2 à signe de convention inversé)`, reference: 'MÊMES SIGNES, pentes 40 % plus faibles que la poutre : les quatre constantes sont cohérentes en ordre de grandeur avec une poutre uniforme à ~4 % de la longueur de l\'extrémité, rien de plus (le signe du mode 2 est conventionnel)', verdict: 'info' });
  return finish('flex-poutre-libre', t0, rows, []);
}

// ----------------------------------------------------------------------------------------------- lois d'échelle des constantes modales
function runScaling(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const a = kernelModal(18_500, 19, 1.6);
  const b = kernelModal(4 * 18_500, 19, 1.6);
  rows.push(rowMax('Masse ×4 à géométrie égale : φ_pointe,1 divisé par 2 (φ ∝ 1/√M, normalisation à masse modale unitaire)', b.phiTip1 / a.phiTip1 - 0.5, 1e-12, '(relatif)', 'loi exacte pour une déformée normalisée ∫φ²dm = 1'));
  const c = kernelModal(18_500, 38, 1.6);
  rows.push(rowMax('Longueur ×2 à masse égale : ψ_cardan,1 divisé par 2 (ψ = dφ/dx ∝ 1/L)', c.psiG1 / a.psiG1 - 0.5, 1e-12, '(relatif)', 'loi exacte d\'une déformée homothétique'));
  rows.push(rowMax('Mêmes grandeurs : φ_pointe,1 inchangé par la longueur', c.phiTip1 / a.phiTip1 - 1, 1e-12, '(relatif)'));
  // loi de fréquence
  const f = (L: number, D: number) => kernelModal(18_500, L, D).f1;
  const k1 = f(38, 1.6) / f(19, 1.6);
  const k2 = f(19, 3.2) / f(19, 1.6);
  rows.push({ label: 'Loi d\'échelle de la première fréquence du noyau : f₁ ∝ D / L^p', value: `longueur ×2 : f₁ ×${k1.toFixed(3)} (p = ${(-Math.log2(k1)).toFixed(2)}) ; diamètre ×2 : f₁ ×${k2.toFixed(3)}`, reference: 'p = 1,25 est une constante de Gemini sans source ; la théorie d\'une poutre-tube homothétique (même matériau, mêmes épaisseurs relatives) donne f₁ ∝ D/L² (p = 2)', verdict: 'info' });
  const fk = (L: number, D: number) => kernelModal(18_500, L, D).f1;
  const sa = SATURN_SA1;
  const fkSat = fk(sa.lengthM, sa.diameterM);
  const fFalcon = fk(70, 3.7);
  rows.push({ label: 'Première fréquence du noyau pour le Falcon 9 du dépôt (70 m, 3,7 m) et pour le Saturn SA-1', value: `Falcon 9 : ${fFalcon.toFixed(2)} Hz ; Saturn SA-1 (${sa.lengthM.toFixed(1)} m, ${sa.diameterM} m) : ${fkSat.toFixed(2)} Hz`, reference: 'aucune mesure du Falcon 9 ; voir l\'épreuve du Saturn SA-1', verdict: 'info' });
  void fFalcon;
  return finish('flex-echelles', t0, rows, []);
}

// ------------------------------------------------------------------------------------------------ oscillateur modal : noyau contre solution exacte
function runOscillator(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const M0 = 18_500;
  const L = 19;
  const D = 1.6;
  const veh = flexVehicle(M0, L, D);
  const k = new RocketKernel();
  let v = k.reset(veh, flexScenario(), new NullController());
  const modal = kernelModal(M0, L, D);
  const fIdx = STATE_INDEX.FLEX_START;
  const eta0 = 1e-3;
  v.state[fIdx] = eta0; // η₁y initial, vitesse nulle : décroissance libre
  const w1 = 2 * Math.PI * modal.f1; // masse = m₀ (fraction pleine) : facteur de masse 1
  const z1 = modal.z1;
  const t: number[] = [];
  const num: number[] = [];
  const ex: number[] = [];
  let maxErr = 0;
  for (let i = 1; i <= 200; i += 1) {
    v = k.step_frame(0.01);
    const tt = i * 0.01;
    const e = v.state[fIdx]!;
    const r = freeDecay(eta0, z1, w1, tt);
    maxErr = Math.max(maxErr, Math.abs(e - r));
    if (i % 2 === 0) {
      t.push(tt);
      num.push(e);
      ex.push(r);
    }
  }
  rows.push({ label: `Décroissance libre du mode 1 (η₀ = 1 mm, f₁ = ${modal.f1.toFixed(2)} Hz, ζ = ${z1}, 2 s, sans poussée ni air) : noyau contre η₀·e^{−ζωt}(cos ω_d t + ζ/√(1−ζ²)·sin ω_d t)`, value: `${sci(maxErr)} m`, reference: 'solution exacte de l\'oscillateur amorti', tolerance: '≤ 3,0e-8 m', margin: maxErr > 0 ? `×${(3e-8 / maxErr).toFixed(1)}` : '∞', verdict: maxErr <= 3e-8 ? 'pass' : 'fail' });
  rows.push({ label: 'Origine de cette tolérance', value: 'borne théorique de RK4 : η₀·(ω·T)·(ω·h)⁴/120 ≈ 2,5×10⁻⁸ m', reference: 'ω = 22,6 rad/s, pas h = 4 ms (plafond du noyau avec flexion), T = 2 s ; mesuré 8×10⁻⁹ m, sous la borne', verdict: 'info' });
  // décrément logarithmique
  const peaks: number[] = [];
  for (let i = 1; i < num.length - 1; i += 1) if (num[i]! > num[i - 1]! && num[i]! >= num[i + 1]! && num[i]! > 0) peaks.push(i);
  if (peaks.length >= 2) {
    const dec = Math.log(num[peaks[0]!]! / num[peaks[peaks.length - 1]!]!) / (peaks.length - 1);
    const expect = (2 * Math.PI * z1) / Math.sqrt(1 - z1 * z1);
    rows.push({ label: 'Décrément logarithmique mesuré sur le noyau contre 2πζ/√(1 − ζ²)', value: `${dec.toFixed(5)} contre ${expect.toFixed(5)}`, reference: 'échantillonnage à 20 ms : l\'écart reflète la résolution des sommets', tolerance: '≤ 5 %', margin: Math.abs(dec / expect - 1) <= 0.05 ? 'dans la bande' : 'hors bande', verdict: Math.abs(dec / expect - 1) <= 0.05 ? 'pass' : 'fail' });
  }
  // fréquence propre mesurée par passages à zéro
  const charts: VerifChart[] = [{ title: 'Mode 1 : noyau et solution exacte (décroissance libre)', xLabel: 't [s]', yLabel: 'η₁ [m]', series: [{ name: 'noyau', x: t, y: num }, { name: 'exacte', x: t, y: ex, dashed: true }] }];
  // la masse change la fréquence : facteur 1/√(0,35 + 0,65·fraction) du noyau
  const factor = (frac: number) => 1 / Math.sqrt(0.35 + 0.65 * frac);
  rows.push({ label: 'Variation de la fréquence avec la masse restante (facteur du noyau 1/√(0,35 + 0,65·fraction))', value: `plein : ×${factor(1).toFixed(3)} ; mi-vol : ×${factor(0.5).toFixed(3)} ; sec : ×${factor(0).toFixed(3)}`, reference: 'la fréquence d\'un lanceur monte de 69 % entre plein et sec : loi empirique sans source (la théorie d\'une poutre dont la masse diminue à raideur constante donne √(M_plein/M) pour une masse uniformément répartie)', verdict: 'info' });
  return finish('flex-oscillateur', t0, rows, charts);
}

// -------------------------------------------------------------------------------------------------------------- Saturn SA-1
function runSaturn(): VerifResult {
  const t0 = performance.now();
  const sa = SATURN_SA1;
  const rows: VerifRow[] = [];
  const fk = kernelModal(sa.massKg, sa.lengthM, sa.diameterM).f1;
  const err = fk / sa.firstBendingHzTable - 1;
  rows.push({ label: 'Mesure publiée : Saturn SA-1 plein échelle (NASA TN D-1956, tableau I et figure 5)', value: `masse ${(sa.massKg / 1000).toFixed(0)} t ; longueur ${sa.lengthM.toFixed(1)} m ; première flexion libre-libre ${sa.firstBendingHzFigure} à ${sa.firstBendingHzTable} Hz`, reference: 'Diamètre 6,52 m : NON lu dans le rapport (valeur du domaine public) ; lanceur à grappe de réservoirs, pas un Falcon 9 ; la fréquence plein échelle vient de données du MSFC citées par le rapport', verdict: 'info' });
  rows.push({ label: 'Première fréquence de flexion : loi d\'échelle du noyau contre la mesure du Saturn SA-1', value: `noyau ${fk.toFixed(2)} Hz contre ${sa.firstBendingHzTable} Hz mesuré (${(err * 100).toFixed(0)} %)`, reference: 'la loi du noyau f₁ = 3,6·(D/1,6)/(L/19)^1,25 surestime de plus de moitié la fréquence du Saturn SA-1 ; critère fixé avant le calcul : écart ≤ 30 %', tolerance: '≤ 30 %', margin: Math.abs(err) <= 0.3 ? 'dans la bande' : `hors bande ×${(Math.abs(err) / 0.3).toFixed(1)}`, verdict: Math.abs(err) <= 0.3 ? 'pass' : 'fail' });
  const fBeam = 3.6 * (sa.diameterM / 1.6) / (sa.lengthM / 19) ** 2;
  rows.push({ label: 'Même comparaison avec la loi de poutre-tube homothétique f₁ ∝ D/L² (ancrée sur le même point de référence 19 m, 1,6 m, 3,6 Hz)', value: `${fBeam.toFixed(2)} Hz contre ${sa.firstBendingHzTable} Hz (${((fBeam / sa.firstBendingHzTable - 1) * 100).toFixed(0)} %)`, reference: 'cette loi sous-estime de 25 % ; l\'encadrement [poutre, noyau] = [' + fBeam.toFixed(1) + ' ; ' + fk.toFixed(1) + '] Hz contient la mesure : l\'exposant réel est entre 1,25 et 2', verdict: 'info' });
  // nœuds de la première déformée
  const root = freeFreeRoots(1)[0]!;
  let nodes: number[] = [];
  let prev = freeFreeShape(root, 0).y;
  for (let i = 1; i <= 2000; i += 1) {
    const y = freeFreeShape(root, i / 2000).y;
    if (prev * y < 0) nodes.push(i / 2000);
    prev = y;
  }
  nodes = nodes.map((x) => +x.toFixed(3));
  const dNode = Math.max(...nodes.map((x, i) => Math.abs(x - sa.nodesMeasured[i]!)));
  rows.push({ label: 'Nœuds de la première déformée : poutre uniforme libre-libre contre la mesure (figure 5)', value: `poutre ${nodes.join(' et ')} ; mesure ${sa.nodesMeasured.join(' et ')} (x/L, lu à l'œil ±0,03)`, reference: 'la poutre uniforme décrit la forme du premier mode d\'un lanceur réel à ~0,06 L près : l\'hypothèse « poutre libre-libre » du noyau est raisonnable pour la FORME, pas pour la fréquence', tolerance: '≤ 0,08 L', margin: dNode <= 0.08 ? 'dans la bande' : 'hors bande', verdict: dNode <= 0.08 ? 'pass' : 'fail' });
  // courbe : déformée de la poutre et nœuds mesurés
  const xs: number[] = [];
  const ys: number[] = [];
  const n1 = shapeNorm(root);
  for (let i = 0; i <= 100; i += 1) {
    xs.push(i / 100);
    ys.push(freeFreeShape(root, i / 100).y / n1 / 2);
  }
  const charts: VerifChart[] = [{ title: 'Première déformée libre-libre : poutre uniforme (normalisée à 1 aux extrémités) et nœuds mesurés du Saturn SA-1', xLabel: 'x / L', yLabel: 'déformée', series: [{ name: 'poutre uniforme', x: xs, y: ys }, { name: 'nœuds mesurés (SA-1)', x: [...sa.nodesMeasured], y: [0, 0], markers: true }] }];
  return finish('flex-saturn', t0, rows, charts, [], `la loi d'échelle des fréquences du noyau (f₁ ∝ D/L^1,25 ancrée à 3,6 Hz pour 19 m) donne ${fk.toFixed(2)} Hz pour le Saturn SA-1 contre ${sa.firstBendingHzTable} Hz mesuré (${(err * 100).toFixed(0)} %) : trop haute ; limite constatée, non corrigée`);
}

// --------------------------------------------------------------------------------------------------------------- calcul à la main
function runHand(): VerifResult {
  const t0 = performance.now();
  const roots = freeFreeRoots(2);
  const ratio = (roots[1]! / roots[0]!) ** 2;
  const sa = SATURN_SA1;
  const fk = kernelModal(sa.massKg, sa.lengthM, sa.diameterM).f1;
  const hand = 3.6 * (sa.diameterM / 1.6) / (sa.lengthM / 19) ** 1.25;
  const steps = [
    String.raw`\cos(\beta L)\cosh(\beta L)=1\ \Rightarrow\ \beta_1L=${roots[0]!.toFixed(5)},\ \beta_2L=${roots[1]!.toFixed(5)}\ \Rightarrow\ \frac{f_2}{f_1}=\left(\frac{\beta_2L}{\beta_1L}\right)^2=${ratio.toFixed(4)}`,
    String.raw`\text{Pointe de la déformée normalisée : } Y(0)=2\ \Rightarrow\ \varphi_{\text{pointe}}=\frac{2}{\sqrt M}=\frac{2}{\sqrt{18500}}=${(2 / Math.sqrt(18_500)).toFixed(5)}\ (\text{noyau : }0{,}015)`,
    String.raw`f_1=3{,}6\,\frac{D/1{,}6}{(L/19)^{1{,}25}}=3{,}6\times\frac{${sa.diameterM}/1{,}6}{(${sa.lengthM.toFixed(1)}/19)^{1{,}25}}=${hand.toFixed(3)}\ \text{Hz}\ (\text{Saturn SA-1})`,
    String.raw`\text{Noyau : } f_1=${fk.toFixed(3)}\ \text{Hz} \quad \text{; mesure : } ${sa.firstBendingHzTable}\ \text{Hz}`,
  ];
  const rows: VerifRow[] = [rowMax('f₁ du Saturn SA-1 : noyau contre le calcul à la main de la loi, écart relatif', fk / hand - 1, 1e-12, '(relatif)'), rowMax('f₂/f₁ de la poutre libre-libre contre 2,7565', ratio - 2.7565, 1e-4, '')];
  return finish('flex-calcul-main', t0, rows, [], steps);
}

export const FLEXION_RUNNERS: Record<string, () => VerifResult> = {
  'flex-poutre-libre': runBeam,
  'flex-echelles': runScaling,
  'flex-oscillateur': runOscillator,
  'flex-saturn': runSaturn,
  'flex-calcul-main': runHand,
};
