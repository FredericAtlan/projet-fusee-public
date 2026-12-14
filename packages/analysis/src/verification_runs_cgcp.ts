/**
 * Épreuves de la migration du centre de gravité et du centre de poussée transsonique (fiche 49).
 * Les fonctions du noyau (`computeDynamicCgM`, `transonicCpShiftM`) sont comparées à des références écrites dans references_cgcp.ts
 * et à une mesure publiée de soufflerie (NASA TN D-2829, Saturn IB-Apollo, lecture à l'œil). Types seulement importés de verification_runs.ts.
 */
import type { VehicleSpec } from '@projetfusee/specs';
import { computeDynamicCgM, transonicCpShiftM } from '@projetfusee/kernel';
import type { VerifChart, VerifResult, VerifRow } from './verification_runs.js';
import { SATURN_IB_CP_EXCURSION, columnCg, columnHeightForEndpoints } from './references_cgcp.js';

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

function finish(id: string, t0: number, rows: VerifRow[], charts: VerifChart[], steps: string[] = []): VerifResult {
  const pass = rows.every((r) => r.verdict !== 'fail');
  return { id, rows, charts, steps, pass, ms: Math.round(performance.now() - t0), csv: toCsv(charts, rows) };
}

/** Lanceur d'épreuve : dimensions et masses du fichier data/vehicles/falcon9.json (CG, volume : hypothèses de ce fichier). */
function vehicle(): VehicleSpec {
  return {
    schemaVersion: '1.0',
    name: 'Falcon 9 (fichier du dépôt)',
    status: 'hypothèse',
    mass: { m0Kg: 549_054, mDryKg: 138_054 },
    inertia: { fullBodyKgM2: [1.1e6, 1.8e8, 1.8e8], dryBodyKgM2: [3.5e5, 5.5e7, 5.5e7] },
    geometry: { lengthM: 70, diameterM: 3.7, sRefM2: (Math.PI * 3.7 * 3.7) / 4, volumeM3: 680, planformM2: 245, xCgFromNoseM: 44, xPlanformCentroidFromNoseM: 35 },
    aero: { cd0: 0.32, cdTransonicPeak: 0.24, cNaLinear: 0, cmQ: -10, cDnCrossflow: 1.15, etaFiniteCyl: 0.72, xCgToCpFixedM: 0, model: 'jorgensen' },
    propulsion: { source: 'épreuve', tRegimeS: 1, lExitFromCgM: 25, releaseThrustFraction: 0.95 },
    pad: { towerHeightM: 65, towerGapM: 8 },
  } as VehicleSpec;
}

// ------------------------------------------------------------------------------------------------------ migration du CG
function runCg(): VerifResult {
  const t0 = performance.now();
  const v = vehicle();
  const m0 = v.mass.m0Kg;
  const md = v.mass.mDryKg;
  const L = v.geometry.lengthM;
  const rows: VerifRow[] = [];
  const phis: number[] = [];
  const kernel: number[] = [];
  for (let i = 0; i <= 100; i += 1) {
    const phi = i / 100;
    phis.push(phi);
    kernel.push(computeDynamicCgM(md + phi * (m0 - md), v));
  }
  const xFull = kernel[100]!;
  const xDry = kernel[0]!;
  rows.push(rowMax('Extrémité pleine : x_CG(m₀) contre x_CG du fichier du véhicule (44 m du nez)', xFull - v.geometry.xCgFromNoseM, 1e-12, 'm', 'par construction'));
  rows.push({ label: 'Extrémité vide : x_CG(m_sec)', value: `${xDry.toFixed(2)} m du nez`, reference: `max(0,25·L ; x_CG,plein − 0,14·L) = max(${(0.25 * L).toFixed(1)} ; ${(44 - 0.14 * L).toFixed(1)}) m : le coefficient 0,14·L n'a AUCUNE source (hypothèse du noyau)`, verdict: 'info' });
  // propriétés de la fonction du noyau : affine en masse, monotone
  let worstLin = 0;
  let monotone = true;
  for (let i = 1; i < 100; i += 1) {
    worstLin = Math.max(worstLin, Math.abs(kernel[i]! - (xDry + (xFull - xDry) * phis[i]!)));
    if (kernel[i]! < kernel[i - 1]! - 1e-12) monotone = false;
  }
  rows.push(rowMax('Le noyau est AFFINE en masse restante : écart à la droite entre les extrémités', worstLin, 1e-9, 'm', 'x_CG(m) = x_sec + f·(x_plein − x_sec), f = (m − m_sec)/(m₀ − m_sec) : la loi n\'est pas dérivée d\'une géométrie de réservoirs'));
  rows.push({ label: 'Le noyau est monotone (le CG remonte vers le nez à mesure que la masse baisse)', value: monotone ? 'oui' : 'non', reference: 'propriété de la loi affine', verdict: 'info' });
  // référence : colonne de propergol qui se tasse (mêmes masses, mêmes extrémités)
  const mp = m0 - md;
  const xBottom = 69;
  const h = columnHeightForEndpoints(md, mp, xDry, xFull, xBottom);
  const ref = phis.map((phi) => columnCg(phi, md, mp, xDry, xBottom, h));
  let worst = 0;
  let worstPhi = 0;
  phis.forEach((phi, i) => {
    const d = Math.abs(kernel[i]! - ref[i]!);
    if (d > worst) {
      worst = d;
      worstPhi = phi;
    }
  });
  const refMax = Math.max(...ref);
  const refMaxPhi = phis[ref.indexOf(refMax)]!;
  const nonMono = ref.some((x, i) => i > 0 && x < ref[i - 1]! - 1e-9) && ref.some((x, i) => i > 0 && x > ref[i - 1]! + 1e-9);
  rows.push({ label: `Référence de mécanique des masses : propergol en une colonne de ${h.toFixed(1)} m dont le fond est à ${xBottom} m du nez, vidée par le haut (liquide tassé au fond), mêmes masses et mêmes extrémités`, value: `écart maximal noyau − colonne : ${worst.toFixed(2)} m (${((worst / L) * 100).toFixed(1)} % de L) à ${(worstPhi * 100).toFixed(0)} % de propergol restant`, reference: `la colonne n'est PAS le Falcon 9 (le fichier ne décrit pas les réservoirs) : elle montre que, dès que le liquide se tasse, le CG n'est pas affine en masse${nonMono ? ' et même non monotone (il recule d\'abord vers l\'arrière jusqu\'à ' + refMax.toFixed(1) + ' m vers ' + (refMaxPhi * 100).toFixed(0) + ' % puis remonte)' : ''}. À comparer à la marge statique (~ 1 diamètre = 3,7 m)`, verdict: 'info' });
  rows.push({ label: 'Conséquence sur le bras de levier du braquage de tuyère l_g = x_tuyère − x_CG', value: `incertitude de l'ordre de ${worst.toFixed(0)} m sur un bras de 25 m, SOUS l'hypothèse de la colonne`, reference: 'cette valeur dépend fortement du layout supposé (position et hauteur de la colonne de propergol, masse et CG du reste) ; elle ne dit pas que le noyau se trompe de 10 m, elle dit que la loi affine ne peut pas être vérifiée sans la répartition réelle des réservoirs (LOX au-dessus, RP-1 en dessous) ni des données de masse : l\'incertitude est de plusieurs mètres, pas de quelques centimètres', verdict: 'info' });
  const charts: VerifChart[] = [
    { title: 'Position du centre de gravité selon le propergol restant (mêmes extrémités)', xLabel: 'fraction de propergol restante', yLabel: 'x_CG depuis le nez [m]', series: [{ name: 'noyau (affine en masse)', x: phis, y: kernel }, { name: 'colonne qui se tasse (référence, hypothèse de layout)', x: phis, y: ref, dashed: true }], note: 'Le noyau est monotone par construction ; la référence ne l\'est pas, parce que le liquide restant descend vers le culot à mesure que le niveau baisse.' },
  ];
  return finish('cgcp-migration-cg', t0, rows, charts);
}

// ------------------------------------------------------------------------------------------------- avancée transsonique du CP
function runCp(): VerifResult {
  const t0 = performance.now();
  const v = vehicle();
  const L = v.geometry.lengthM;
  const d = v.geometry.diameterM;
  const rows: VerifRow[] = [];
  const machs: number[] = [];
  const shift: number[] = [];
  for (let m = 0.3; m <= 3.0001; m += 0.01) {
    machs.push(+m.toFixed(2));
    shift.push(transonicCpShiftM(m, v));
  }
  // formule écrite ici : Δx = 0,055 L exp(−((M − 1,05)/0,22)²) − max(0, 0,025 L tanh((M − 1,55)/0,75)) pour M > 1,35
  const formula = (m: number) => 0.055 * L * Math.exp(-(((m - 1.05) / 0.22) ** 2)) - (m > 1.35 ? Math.max(0, 0.025 * L * Math.tanh((m - 1.55) / 0.75)) : 0);
  let worstF = 0;
  machs.forEach((m, i) => {
    worstF = Math.max(worstF, Math.abs(shift[i]! - formula(m)));
  });
  rows.push(rowMax('Noyau contre la formule du catalogue écrite ici (0,055·L·exp(−((M − 1,05)/0,22)²) − ¼ de recul supersonique), 271 nombres de Mach de 0,3 à 3', worstF, 1e-12, 'm', 'conformité à la formule déclarée ; la formule elle-même n\'a aucune source'));
  const peakI = shift.indexOf(Math.max(...shift));
  rows.push({ label: 'Pic de l\'avancée du CP (vers le nez)', value: `${shift[peakI]!.toFixed(2)} m (${((shift[peakI]! / d)).toFixed(2)} diamètres, ${((shift[peakI]! / L) * 100).toFixed(1)} % de L) à Mach ${machs[peakI]}`, reference: '0,055·L en Mach 1,05 : constante du noyau', verdict: 'info' });
  // continuité à 1,35 et à 1,55
  const c1 = Math.abs(transonicCpShiftM(1.35 + 1e-9, v) - transonicCpShiftM(1.35 - 1e-9, v));
  rows.push(rowMax('Continuité du déplacement à Mach 1,35 (début du terme supersonique)', c1, 1e-6, 'm', 'le terme supersonique tanh est négatif tant que M < 1,55 : borné à 0, donc continu'));
  const far = transonicCpShiftM(3.0, v);
  rows.push({ label: 'Recul supersonique asymptotique (M → ∞)', value: `${far.toFixed(2)} m (${((far / L) * 100).toFixed(1)} % de L ; négatif = CP vers l'arrière)`, reference: 'borne en −0,025·L : valeur choisie, non sourcée', verdict: 'info' });
  // comparaison à la soufflerie Saturn IB
  let worstShape = 0;
  const sat = SATURN_IB_CP_EXCURSION;
  const kMachRows = sat.map((p) => ({ m: p.mach, k: transonicCpShiftM(p.mach, v) / d, s: p.dXcpOverD }));
  const kMaxFwd = Math.max(...kMachRows.map((x) => x.k));
  const sMaxFwd = Math.max(...sat.map((p) => p.dXcpOverD));
  const ratio = kMaxFwd / sMaxFwd;
  rows.push({ label: 'Mesure publiée (soufflerie de Saturn IB-Apollo, NASA TN D-2829, fig. 11, lecture à l\'œil ±0,2 d) : avancée maximale du CP', value: `noyau ${kMaxFwd.toFixed(2)} d ; Saturn IB ≈ +${sMaxFwd.toFixed(1)} d (de M = 0,5 à 1,2)`, reference: `facteur ×${ratio.toFixed(1)}. ATTENTION : véhicule AILÉ (les ailerons portent ≈ 50 % de la force normale), le Falcon 9 modélisé n'a pas d'ailerons : l'ordre de grandeur est comparable, pas le comportement`, tolerance: 'facteur ≤ 3', margin: ratio <= 3 ? `×${(3 / ratio).toFixed(1)} de marge` : 'hors facteur 3', verdict: ratio <= 3 ? 'pass' : 'fail' });
  const kAt09 = transonicCpShiftM(0.9, v) / d;
  const sAt09 = sat.find((p) => p.mach === 0.9)!.dXcpOverD;
  rows.push({ label: 'Signe à Mach 0,9 : la mesure montre un recul du CP, le noyau une avancée', value: `noyau ${kAt09 >= 0 ? '+' : ''}${kAt09.toFixed(2)} d (vers le nez) ; Saturn IB ${sAt09.toFixed(1)} d (vers l'arrière)`, reference: 'la gaussienne du noyau est centrée sur Mach 1,05 et ne représente pas le creux subsonique vers M ≈ 0,9 de la mesure ; un véhicule ailé et un véhicule nu peuvent différer : constat, non tranché', verdict: 'info' });
  void worstShape;
  const charts: VerifChart[] = [
    { title: 'Avancée du centre de poussée selon le Mach', xLabel: 'Mach', yLabel: 'avancée vers le nez [diamètres]', series: [{ name: 'noyau (Falcon 9, d = 3,7 m)', x: machs, y: shift.map((s) => s / d) }, { name: 'Saturn IB-Apollo ailé (soufflerie, lu à l\'œil)', x: sat.map((p) => p.mach), y: sat.map((p) => p.dXcpOverD), markers: true, dashed: true }], note: 'Mesure : variation de x_cp/d par rapport au plateau subsonique (≈ 2,6 d) ; noyau : avancée du CP vers le nez.' },
  ];
  return finish('cgcp-transsonique-cp', t0, rows, charts);
}

// ------------------------------------------------------------------------------------------------------------ calcul à la main
function runHand(): VerifResult {
  const t0 = performance.now();
  const v = vehicle();
  const L = 70;
  const phi = 0.5;
  const m = 138_054 + phi * 411_000;
  const xDry = Math.max(0.25 * L, 44 - 0.14 * L);
  const x = xDry + phi * (44 - xDry);
  const k = computeDynamicCgM(m, v);
  const mach = 1.05;
  const dx = 0.055 * L;
  const steps = [
    String.raw`x_{CG,\text{sec}}=\max(0{,}25\,L,\ x_{CG,0}-0{,}14\,L)=\max(17{,}5;\ 44-9{,}8)=${xDry.toFixed(1)}\ \text{m}`,
    String.raw`f=\frac{m-m_{\text{sec}}}{m_0-m_{\text{sec}}}=\frac{${m.toFixed(0)}-138054}{411000}=${phi}\ \Rightarrow\ x_{CG}=${xDry.toFixed(1)}+${phi}\times(44-${xDry.toFixed(1)})=${x.toFixed(2)}\ \text{m}`,
    String.raw`\text{Noyau : } x_{CG}=${k.toFixed(2)}\ \text{m}`,
    String.raw`\Delta x_{CP}(M=1{,}05)=0{,}055\,L\,e^{0}=0{,}055\times70=${dx.toFixed(2)}\ \text{m}\ (\text{vers le nez})`,
  ];
  const rows: VerifRow[] = [
    rowMax('x_CG à 50 % du propergol : noyau contre calcul à la main', k - x, 1e-12, 'm'),
    rowMax('Avancée du CP à Mach 1,05 : noyau contre 0,055·L', transonicCpShiftM(mach, v) - dx, 1e-12, 'm'),
  ];
  return finish('cgcp-calcul-main', t0, rows, [], steps);
}

export const CGCP_RUNNERS: Record<string, () => VerifResult> = {
  'cgcp-migration-cg': runCg,
  'cgcp-transsonique-cp': runCp,
  'cgcp-calcul-main': runHand,
};
