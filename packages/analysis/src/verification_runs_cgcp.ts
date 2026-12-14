/**
 * Épreuves de la migration du centre de gravité et du centre de poussée transsonique (fiche 49).
 * Les fonctions du noyau (`computeDynamicCgM`, `transonicCpShiftM`) sont comparées à des références écrites dans references_cgcp.ts
 * et à une mesure publiée de soufflerie (NASA TN D-2829, Saturn IB-Apollo, lecture à l'œil). Types seulement importés de verification_runs.ts.
 */
import { tr, type VehicleSpec } from '@projetfusee/specs';
import { computeDynamicCgM, transonicCpShiftM } from '@projetfusee/kernel';
import type { VerifChart, VerifResult, VerifRow } from './verification_runs.js';
import { SATURN_IB_CP_EXCURSION, columnCg, columnHeightForEndpoints } from './references_cgcp.js';

const sci = (v: number, d = 3) => (Number.isFinite(v) ? v.toExponential(d) : String(v));

function rowMax(label: string, measured: number, limit: number, unit: string, reference?: string): VerifRow {
  unit = unit.replace('(relatif', tr('(relatif', '(relative')); const ok = Math.abs(measured) <= limit;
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

/** Lanceur d'épreuve : dimensions et masses du fichier data/vehicles/falcon9.json (CG, volume : hypothèses de ce fichier). */
function vehicle(): VehicleSpec {
  return {
    schemaVersion: '1.0',
    name: tr('Falcon 9 (fichier du dépôt)', 'Falcon 9 (repository file)'),
    status: tr('hypothèse', 'assumption'),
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
  rows.push(rowMax(tr('Extrémité pleine : x_CG(m₀) contre x_CG du fichier du véhicule (44 m du nez)', 'Full end: x_CG(m₀) vs x_CG of the vehicle file (44 m from the nose)'), xFull - v.geometry.xCgFromNoseM, 1e-12, 'm', tr('par construction', 'by construction')));
  rows.push({ label: tr('Extrémité vide : x_CG(m_sec)', 'Empty end: x_CG(m_dry)'), value: tr(`${xDry.toFixed(2)} m du nez`, `${xDry.toFixed(2)} m from the nose`), reference: tr(`max(0,25·L ; x_CG,plein − 0,14·L) = max(${(0.25 * L).toFixed(1)} ; ${(44 - 0.14 * L).toFixed(1)}) m : le coefficient 0,14·L n'a AUCUNE source (hypothèse du noyau)`, `max(0.25·L; x_CG,full − 0.14·L) = max(${(0.25 * L).toFixed(1)}; ${(44 - 0.14 * L).toFixed(1)}) m: the 0.14·L coefficient has NO source (kernel assumption)`), verdict: 'info' });
  // propriétés de la fonction du noyau : affine en masse, monotone
  let worstLin = 0;
  let monotone = true;
  for (let i = 1; i < 100; i += 1) {
    worstLin = Math.max(worstLin, Math.abs(kernel[i]! - (xDry + (xFull - xDry) * phis[i]!)));
    if (kernel[i]! < kernel[i - 1]! - 1e-12) monotone = false;
  }
  rows.push(rowMax(tr('Le noyau est AFFINE en masse restante : écart à la droite entre les extrémités', 'The kernel is AFFINE in remaining mass: deviation from the straight line between the ends'), worstLin, 1e-9, 'm', tr('x_CG(m) = x_sec + f·(x_plein − x_sec), f = (m − m_sec)/(m₀ − m_sec) : la loi n\'est pas dérivée d\'une géométrie de réservoirs', 'x_CG(m) = x_dry + f·(x_full − x_dry), f = (m − m_dry)/(m₀ − m_dry): the law is not derived from a tank geometry')));
  rows.push({ label: tr('Le noyau est monotone (le CG remonte vers le nez à mesure que la masse baisse)', 'The kernel is monotonic (the CG moves toward the nose as the mass decreases)'), value: monotone ? tr('oui', 'yes') : tr('non', 'no'), reference: tr('propriété de la loi affine', 'property of the affine law'), verdict: 'info' });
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
  rows.push({ label: tr(`Référence de mécanique des masses : propergol en une colonne de ${h.toFixed(1)} m dont le fond est à ${xBottom} m du nez, vidée par le haut (liquide tassé au fond), mêmes masses et mêmes extrémités`, `Mass-mechanics reference: propellant in a ${h.toFixed(1)} m column whose bottom is ${xBottom} m from the nose, drained from the top (liquid settled at the bottom), same masses and same ends`), value: tr(`écart maximal noyau − colonne : ${worst.toFixed(2)} m (${((worst / L) * 100).toFixed(1)} % de L) à ${(worstPhi * 100).toFixed(0)} % de propergol restant`, `maximum kernel − column deviation: ${worst.toFixed(2)} m (${((worst / L) * 100).toFixed(1)}% of L) at ${(worstPhi * 100).toFixed(0)}% remaining propellant`), reference: tr(`la colonne n'est PAS le Falcon 9 (le fichier ne décrit pas les réservoirs) : elle montre que, dès que le liquide se tasse, le CG n'est pas affine en masse${nonMono ? ' et même non monotone (il recule d\'abord vers l\'arrière jusqu\'à ' + refMax.toFixed(1) + ' m vers ' + (refMaxPhi * 100).toFixed(0) + ' % puis remonte)' : ''}. À comparer à la marge statique (~ 1 diamètre = 3,7 m)`, `the column is NOT the Falcon 9 (the file does not describe the tanks): it shows that, as soon as the liquid settles, the CG is not affine in mass${nonMono ? ' and even non-monotonic (it first moves aft up to ' + refMax.toFixed(1) + ' m near ' + (refMaxPhi * 100).toFixed(0) + '% then moves forward again)' : ''}. To be compared with the static margin (~ 1 diameter = 3.7 m)`), verdict: 'info' });
  rows.push({ label: tr('Conséquence sur le bras de levier du braquage de tuyère l_g = x_tuyère − x_CG', 'Consequence on the lever arm of nozzle deflection l_g = x_nozzle − x_CG'), value: tr(`incertitude de l'ordre de ${worst.toFixed(0)} m sur un bras de 25 m, SOUS l'hypothèse de la colonne`, `uncertainty of the order of ${worst.toFixed(0)} m on a 25 m arm, UNDER the column assumption`), reference: tr('cette valeur dépend fortement du layout supposé (position et hauteur de la colonne de propergol, masse et CG du reste) ; elle ne dit pas que le noyau se trompe de 10 m, elle dit que la loi affine ne peut pas être vérifiée sans la répartition réelle des réservoirs (LOX au-dessus, RP-1 en dessous) ni des données de masse : l\'incertitude est de plusieurs mètres, pas de quelques centimètres', 'this value depends strongly on the assumed layout (position and height of the propellant column, mass and CG of the rest); it does not say the kernel is off by 10 m, it says the affine law cannot be verified without the actual tank layout (LOX above, RP-1 below) nor mass data: the uncertainty is several meters, not a few centimeters'), verdict: 'info' });
  const charts: VerifChart[] = [
    { title: tr('Position du centre de gravité selon le propergol restant (mêmes extrémités)', 'Center-of-gravity position vs remaining propellant (same ends)'), xLabel: tr('fraction de propergol restante', 'remaining propellant fraction'), yLabel: tr('x_CG depuis le nez [m]', 'x_CG from the nose [m]'), series: [{ name: tr('noyau (affine en masse)', 'kernel (affine in mass)'), x: phis, y: kernel }, { name: tr('colonne qui se tasse (référence, hypothèse de layout)', 'settling column (reference, layout assumption)'), x: phis, y: ref, dashed: true }], note: tr('Le noyau est monotone par construction ; la référence ne l\'est pas, parce que le liquide restant descend vers le culot à mesure que le niveau baisse.', 'The kernel is monotonic by construction; the reference is not, because the remaining liquid sinks toward the base as the level drops.') },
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
  rows.push(rowMax(tr('Noyau contre la formule du catalogue écrite ici (0,055·L·exp(−((M − 1,05)/0,22)²) − ¼ de recul supersonique), 271 nombres de Mach de 0,3 à 3', 'Kernel vs the catalog formula written here (0.055·L·exp(−((M − 1.05)/0.22)²) − ¼ supersonic recession), 271 Mach numbers from 0.3 to 3'), worstF, 1e-12, 'm', tr('conformité à la formule déclarée ; la formule elle-même n\'a aucune source', 'conformity to the declared formula; the formula itself has no source')));
  const peakI = shift.indexOf(Math.max(...shift));
  rows.push({ label: tr('Pic de l\'avancée du CP (vers le nez)', 'Peak of the CP advance (toward the nose)'), value: tr(`${shift[peakI]!.toFixed(2)} m (${((shift[peakI]! / d)).toFixed(2)} diamètres, ${((shift[peakI]! / L) * 100).toFixed(1)} % de L) à Mach ${machs[peakI]}`, `${shift[peakI]!.toFixed(2)} m (${((shift[peakI]! / d)).toFixed(2)} diameters, ${((shift[peakI]! / L) * 100).toFixed(1)}% of L) at Mach ${machs[peakI]}`), reference: tr('0,055·L en Mach 1,05 : constante du noyau', '0.055·L at Mach 1.05: kernel constant'), verdict: 'info' });
  // continuité à 1,35 et à 1,55
  const c1 = Math.abs(transonicCpShiftM(1.35 + 1e-9, v) - transonicCpShiftM(1.35 - 1e-9, v));
  rows.push(rowMax(tr('Continuité du déplacement à Mach 1,35 (début du terme supersonique)', 'Continuity of the shift at Mach 1.35 (start of the supersonic term)'), c1, 1e-6, 'm', tr('le terme supersonique tanh est négatif tant que M < 1,55 : borné à 0, donc continu', 'the supersonic tanh term is negative as long as M < 1.55: bounded to 0, hence continuous')));
  const far = transonicCpShiftM(3.0, v);
  rows.push({ label: tr('Recul supersonique asymptotique (M → ∞)', 'Asymptotic supersonic recession (M → ∞)'), value: tr(`${far.toFixed(2)} m (${((far / L) * 100).toFixed(1)} % de L ; négatif = CP vers l'arrière)`, `${far.toFixed(2)} m (${((far / L) * 100).toFixed(1)}% of L; negative = CP aft)`), reference: tr('borne en −0,025·L : valeur choisie, non sourcée', 'bound at −0.025·L: chosen value, unsourced'), verdict: 'info' });
  // comparaison à la soufflerie Saturn IB
  let worstShape = 0;
  const sat = SATURN_IB_CP_EXCURSION;
  const kMachRows = sat.map((p) => ({ m: p.mach, k: transonicCpShiftM(p.mach, v) / d, s: p.dXcpOverD }));
  const kMaxFwd = Math.max(...kMachRows.map((x) => x.k));
  const sMaxFwd = Math.max(...sat.map((p) => p.dXcpOverD));
  const ratio = kMaxFwd / sMaxFwd;
  rows.push({ label: tr('Mesure publiée (soufflerie de Saturn IB-Apollo, NASA TN D-2829, fig. 11, lecture à l\'œil ±0,2 d) : avancée maximale du CP', 'Published measurement (Saturn IB-Apollo wind tunnel, NASA TN D-2829, fig. 11, read by eye ±0.2 d): maximum CP advance'), value: tr(`noyau ${kMaxFwd.toFixed(2)} d ; Saturn IB ≈ +${sMaxFwd.toFixed(1)} d (de M = 0,5 à 1,2)`, `kernel ${kMaxFwd.toFixed(2)} d; Saturn IB ≈ +${sMaxFwd.toFixed(1)} d (from M = 0.5 to 1.2)`), reference: tr(`facteur ×${ratio.toFixed(1)}. ATTENTION : véhicule AILÉ (les ailerons portent ≈ 50 % de la force normale), le Falcon 9 modélisé n'a pas d'ailerons : l'ordre de grandeur est comparable, pas le comportement`, `factor ×${ratio.toFixed(1)}. WARNING: FINNED vehicle (the fins carry ≈ 50% of the normal force), the modeled Falcon 9 has no fins: the order of magnitude is comparable, not the behavior`), tolerance: tr('facteur ≤ 3', 'factor ≤ 3'), margin: ratio <= 3 ? tr(`×${(3 / ratio).toFixed(1)} de marge`, `×${(3 / ratio).toFixed(1)} margin`) : tr('hors facteur 3', 'beyond factor 3'), verdict: ratio <= 3 ? 'pass' : 'fail' });
  const kAt09 = transonicCpShiftM(0.9, v) / d;
  const sAt09 = sat.find((p) => p.mach === 0.9)!.dXcpOverD;
  rows.push({ label: tr('Signe à Mach 0,9 : la mesure montre un recul du CP, le noyau une avancée', 'Sign at Mach 0.9: the measurement shows a CP recession, the kernel an advance'), value: tr(`noyau ${kAt09 >= 0 ? '+' : ''}${kAt09.toFixed(2)} d (vers le nez) ; Saturn IB ${sAt09.toFixed(1)} d (vers l'arrière)`, `kernel ${kAt09 >= 0 ? '+' : ''}${kAt09.toFixed(2)} d (toward the nose); Saturn IB ${sAt09.toFixed(1)} d (aft)`), reference: tr('la gaussienne du noyau est centrée sur Mach 1,05 et ne représente pas le creux subsonique vers M ≈ 0,9 de la mesure ; un véhicule ailé et un véhicule nu peuvent différer : constat, non tranché', 'the kernel Gaussian is centered on Mach 1.05 and does not represent the subsonic dip near M ≈ 0.9 of the measurement; a finned vehicle and a bare vehicle may differ: finding, not settled'), verdict: 'info' });
  void worstShape;
  const charts: VerifChart[] = [
    { title: tr('Avancée du centre de poussée selon le Mach', 'Center-of-pressure advance vs Mach'), xLabel: 'Mach', yLabel: tr('avancée vers le nez [diamètres]', 'advance toward the nose [diameters]'), series: [{ name: tr('noyau (Falcon 9, d = 3,7 m)', 'kernel (Falcon 9, d = 3.7 m)'), x: machs, y: shift.map((s) => s / d) }, { name: tr('Saturn IB-Apollo ailé (soufflerie, lu à l\'œil)', 'Saturn IB-Apollo finned (wind tunnel, read by eye)'), x: sat.map((p) => p.mach), y: sat.map((p) => p.dXcpOverD), markers: true, dashed: true }], note: tr('Mesure : variation de x_cp/d par rapport au plateau subsonique (≈ 2,6 d) ; noyau : avancée du CP vers le nez.', 'Measurement: variation of x_cp/d relative to the subsonic plateau (≈ 2.6 d); kernel: CP advance toward the nose.') },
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
    tr(String.raw`x_{CG,\text{sec}}=\max(0{,}25\,L,\ x_{CG,0}-0{,}14\,L)=\max(17{,}5;\ 44-9{,}8)=${xDry.toFixed(1)}\ \text{m}`, String.raw`x_{CG,\text{dry}}=\max(0.25\,L,\ x_{CG,0}-0.14\,L)=\max(17.5;\ 44-9.8)=${xDry.toFixed(1)}\ \text{m}`),
    tr(String.raw`f=\frac{m-m_{\text{sec}}}{m_0-m_{\text{sec}}}=\frac{${m.toFixed(0)}-138054}{411000}=${phi}\ \Rightarrow\ x_{CG}=${xDry.toFixed(1)}+${phi}\times(44-${xDry.toFixed(1)})=${x.toFixed(2)}\ \text{m}`, String.raw`f=\frac{m-m_{\text{dry}}}{m_0-m_{\text{dry}}}=\frac{${m.toFixed(0)}-138054}{411000}=${phi}\ \Rightarrow\ x_{CG}=${xDry.toFixed(1)}+${phi}\times(44-${xDry.toFixed(1)})=${x.toFixed(2)}\ \text{m}`),
    tr(String.raw`\text{Noyau : } x_{CG}=${k.toFixed(2)}\ \text{m}`, String.raw`\text{Kernel: } x_{CG}=${k.toFixed(2)}\ \text{m}`),
    tr(String.raw`\Delta x_{CP}(M=1{,}05)=0{,}055\,L\,e^{0}=0{,}055\times70=${dx.toFixed(2)}\ \text{m}\ (\text{vers le nez})`, String.raw`\Delta x_{CP}(M=1.05)=0.055\,L\,e^{0}=0.055\times70=${dx.toFixed(2)}\ \text{m}\ (\text{toward the nose})`),
  ];
  const rows: VerifRow[] = [
    rowMax(tr('x_CG à 50 % du propergol : noyau contre calcul à la main', 'x_CG at 50% propellant: kernel vs hand calculation'), k - x, 1e-12, 'm'),
    rowMax(tr('Avancée du CP à Mach 1,05 : noyau contre 0,055·L', 'CP advance at Mach 1.05: kernel vs 0.055·L'), transonicCpShiftM(mach, v) - dx, 1e-12, 'm'),
  ];
  return finish('cgcp-calcul-main', t0, rows, [], steps);
}

export const CGCP_RUNNERS: Record<string, () => VerifResult> = {
  'cgcp-migration-cg': runCg,
  'cgcp-transsonique-cp': runCp,
  'cgcp-calcul-main': runHand,
};
