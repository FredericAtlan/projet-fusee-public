/**
 * Épreuves de la physique 5 (atmosphère) : le noyau `us76Atmosphere` contre
 *  (A) les équations et constantes du document primaire US Standard Atmosphere 1976 (références_atmosphere.ts) ;
 *  (B) le tableau I imprimé du même document ;
 *  (C) les atmosphères que six outils NASA (cas 6, 9, 10) et trois outils (cas 17) ont réellement utilisées.
 *
 * Les séries NASA (data/reference/nasa/atmos_NN_atmosphere.json) sont reconstruites par build_atmosphere_series.py et doivent être
 * enregistrées avant l'exécution (`registerAtmosphereSeries`) : le navigateur le fait par import JSON, les tests Node par lecture.
 * Ce fichier n'importe aucune valeur de verification_runs.ts (seulement des types) pour éviter un cycle.
 */
import { DEFAULT_N1_FLAGS, DIAG_INDEX, G0, GAMMA_AIR, R_AIR, R_EARTH_STD, tr, type ScenarioSpec } from '@projetfusee/specs';
import { RocketKernel, us76Atmosphere, type AtmosOut } from '@projetfusee/kernel';
import { NullController } from '@projetfusee/gnc';
import type { VerifChart, VerifResult, VerifRow } from './verification_runs.js';
import { sphere } from './verification_runs_nasa.js';
import {
  US76_AIR_COMPOSITION,
  US76_CONSTANTS,
  US76_H_TOP,
  US76_LAYERS,
  US76_TABLE_I,
  US76_TABLE_I_HIGH,
  geopotentialFromGeometric,
  us76MeanMolarMass,
  us76Reference,
  us76SpecificGasConstant,
} from './references_atmosphere.js';

export interface AtmosphereSeriesFile {
  readonly case_id: string;
  readonly source?: { archive_sha256?: string; url?: string };
  readonly tools: Record<string, { t_s: number[]; alt_m: number[]; rho_kg_m3: number[]; p_pa: number[]; t_k: number[]; a_m_s: number[] }>;
}

const registry = new Map<string, AtmosphereSeriesFile>();
export function registerAtmosphereSeries(key: string, data: AtmosphereSeriesFile): void {
  registry.set(key, data);
}
const series = (key: string): AtmosphereSeriesFile => {
  const s = registry.get(key);
  if (!s) throw new Error(tr(`série atmosphérique NASA « ${key} » non enregistrée`, `NASA atmospheric series “${key}” not registered`));
  return s;
};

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
  const lines: string[] = [tr('# lignes', '# rows'), tr('label;valeur;reference;tolerance;marge;verdict', 'label;value;reference;tolerance;margin;verdict')];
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
  return { id, rows, charts, steps, pass, echecDocumente, ms: Math.round(performance.now() - t0), csv: toCsv(charts, rows) };
}

function kernelAtmos(zM: number): AtmosOut {
  const o: AtmosOut = { temperatureK: 0, pressurePa: 0, densityKgM3: 0, soundSpeedMS: 0, dynamicViscosityPaS: 0 };
  us76Atmosphere(zM, o);
  return o;
}

/** M₀ imprimé au tableau 2 du document (valeur adoptée) ; la composition du tableau 3 en redonne une valeur voisine. */
const M0_ADOPTED = 28.9644;

// ---------------------------------------------------------------------------------------------------------- constantes
function runConstants(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const m0 = us76MeanMolarMass();
  const rRef = us76SpecificGasConstant();
  rows.push(rowMax(tr('g₀ du noyau contre le tableau 2 (9,80665 m/s²)', 'Kernel g₀ vs table 2 (9.80665 m/s²)'), (G0 - US76_CONSTANTS.g0) / US76_CONSTANTS.g0, 1e-12, tr('(relatif)', '(relative)'), tr('tableau 2, p. 2', 'table 2, p. 2')));
  rows.push(rowMax(tr('γ du noyau contre le tableau 2 (1,4)', 'Kernel γ vs table 2 (1.4)'), (GAMMA_AIR - US76_CONSTANTS.gamma) / US76_CONSTANTS.gamma, 1e-12, tr('(relatif)', '(relative)'), tr('tableau 2, p. 2', 'table 2, p. 2')));
  rows.push(rowMax(tr('Rayon terrestre standard r₀ du noyau contre le tableau 2 (6 356 766 m)', 'Kernel standard Earth radius r₀ vs table 2 (6,356,766 m)'), (R_EARTH_STD - US76_CONSTANTS.r0) / US76_CONSTANTS.r0, 1e-12, tr('(relatif)', '(relative)'), tr('tableau 2 (unité imprimée « km » à tort : erratum)', 'table 2 (unit wrongly printed as “km”: erratum)')));
  rows.push(rowMax(tr('R du noyau (287,05287) contre R*/M₀ recalculée avec M₀ de la composition du tableau 3', 'Kernel R (287.05287) vs R*/M₀ recomputed with M₀ from the table 3 composition'), (R_AIR - rRef) / rRef, 1e-5, tr('(relatif)', '(relative)'), tr(`M₀ composition = ${m0.toFixed(5)} ; M₀ adoptée ${M0_ADOPTED}`, `M₀ composition = ${m0.toFixed(5)}; adopted M₀ ${M0_ADOPTED}`)));
  rows.push(rowMax(tr('R du noyau contre R*/M₀ avec M₀ = 28,9644 (valeur adoptée du tableau 2)', 'Kernel R vs R*/M₀ with M₀ = 28.9644 (adopted value from table 2)'), (R_AIR - US76_CONSTANTS.rStar / M0_ADOPTED) / R_AIR, 1e-6, tr('(relatif)', '(relative)'), tr(`R*/28,9644 = ${(US76_CONSTANTS.rStar / M0_ADOPTED).toFixed(5)} ; le noyau écrit 287,05287 (usage courant) : écart de 7e-7, sans effet visible`, `R*/28.9644 = ${(US76_CONSTANTS.rStar / M0_ADOPTED).toFixed(5)}; the kernel uses 287.05287 (common usage): difference of 7e-7, no visible effect`)));
  rows.push({
    label: tr('Effet de la différence de R sur la masse volumique', 'Effect of the R difference on density'),
    value: tr(`${sci(Math.abs(R_AIR - rRef) / rRef)} (relatif)`, `${sci(Math.abs(R_AIR - rRef) / rRef)} (relative)`),
    reference: tr('ρ = P/(R T) : l\'écart relatif sur R passe tel quel sur ρ ; il reste très inférieur à la précision du tableau I (5 chiffres, ~5e-5)', 'ρ = P/(R T): the relative error on R carries over unchanged to ρ; it remains far below the precision of table I (5 digits, ~5e-5)'),
    verdict: 'info',
  });
  // Chaîne des pressions de base : les nombres codés en dur dans le noyau contre la chaîne recalculée depuis P₀.
  const KERNEL_BASES = [101_325.0, 22_632.06397346291, 5_474.8886696777745, 868.0186847552279, 110.90630555496608, 66.93887311868732, 3.956420428040732];
  const chain = (rUsed?: number) => {
    let w = 0;
    let wl = '';
    const ys: number[] = [];
    US76_LAYERS.forEach((l, i) => {
      const ref = us76Reference((US76_CONSTANTS.r0 * l.hb) / (US76_CONSTANTS.r0 - l.hb), rUsed);
      const d = Math.abs(KERNEL_BASES[i]! / ref!.pressurePa - 1);
      ys.push(d);
      if (d > w) {
        w = d;
        wl = tr(`couche ${i + 1} (H_b = ${l.hb / 1000} km')`, `layer ${i + 1} (H_b = ${l.hb / 1000} km')`);
      }
    });
    return { w, wl, ys };
  };
  const withKernelR = chain(R_AIR);
  const withAdopted = chain(US76_CONSTANTS.rStar / M0_ADOPTED);
  const withDocR = chain();
  rows.push(rowMax(tr('Pressions de base du noyau contre la chaîne recalculée depuis P₀ avec R = R*/28,9644 = 287,05307 (pire couche)', 'Kernel base pressures vs the chain recomputed from P₀ with R = R*/28.9644 = 287.05307 (worst layer)'), withAdopted.w, 1e-12, tr('(relatif)', '(relative)'), tr(`${withAdopted.wl} : les 7 constantes codées en dur sont exactement celles de la chaîne du document, à l'arrondi de la machine près ; aucune coquille`, `${withAdopted.wl}: the 7 hard-coded constants are exactly those of the document chain, up to machine round-off; no typo`)));
  rows.push(rowMax(tr('Pressions de base du noyau contre la chaîne recalculée avec R*/M₀ de la composition du tableau 3 (pire couche)', 'Kernel base pressures vs the chain recomputed with R*/M₀ from the table 3 composition (worst layer)'), withDocR.w, 5e-5, tr('(relatif)', '(relative)'), tr(`${withDocR.wl} : l'écart vient de la différence de R (3e-6) multipliée par l'exposant g₀/(R·L_b) ≈ 5 de la couche 1`, `${withDocR.wl}: the deviation comes from the R difference (3e-6) multiplied by the exponent g₀/(R·L_b) ≈ 5 of layer 1`)));
  rows.push(rowMax(tr('INCOHÉRENCE INTERNE du noyau : pressions de base (calculées avec 287,05307) contre sa propre constante R_AIR = 287,05287 (pire couche)', 'INTERNAL INCONSISTENCY of the kernel: base pressures (computed with 287.05307) vs its own constant R_AIR = 287.05287 (worst layer)'), withKernelR.w, 1e-5, tr('(relatif)', '(relative)'), tr(`${withKernelR.wl} : écart de ${sci(withKernelR.w)} entre les constantes de couche et le R utilisé à l'exécution ; effet négligeable (discontinuité de pression ~1e-6 aux frontières, bien sous la précision d'impression) mais à unifier`, `${withKernelR.wl}: deviation of ${sci(withKernelR.w)} between the layer constants and the R used at run time; negligible effect (pressure discontinuity ~1e-6 at the boundaries, well below the print precision) but to be unified`)));
  rows.push(rowMax(tr('Altitude limite de la 7e couche : 84 852 m\' (noyau) contre tableau 4', 'Upper altitude limit of layer 7: 84,852 m\' (kernel) vs table 4'), (84_852.0 - US76_H_TOP) / US76_H_TOP, 1e-12, tr('(relatif)', '(relative)'), tr('tableau 4, p. 3', 'table 4, p. 3')));
  rows.push({
    label: tr('Composition du tableau 3 (somme des fractions)', 'Table 3 composition (sum of fractions)'),
    value: US76_AIR_COMPOSITION.reduce((a, g) => a + g.f, 0).toFixed(7),
    reference: tr('la somme imprimée vaut 1 à environ 1e-6 près ; le calcul ci-dessus la normalise', 'the printed sum equals 1 to about 1e-6; the calculation above normalizes it'),
    verdict: 'info',
  });
  const charts: VerifChart[] = [{ title: tr('Pression de base de chaque couche : noyau (en dur) contre chaîne recalculée', 'Base pressure of each layer: kernel (hard-coded) vs recomputed chain'), xLabel: 'H_b [km\']', yLabel: tr('|écart relatif|', '|relative error|'), yLog: true, series: [{ name: tr('avec le R du noyau (287,05287)', 'with the kernel R (287.05287)'), x: US76_LAYERS.map((l) => l.hb / 1000), y: withKernelR.ys.map((v) => Math.max(v, 1e-16)), markers: true }, { name: tr('avec R*/28,9644 (287,05307)', 'with R*/28.9644 (287.05307)'), x: US76_LAYERS.map((l) => l.hb / 1000), y: withAdopted.ys.map((v) => Math.max(v, 1e-16)), markers: true }, { name: tr('avec le R de la composition (tableau 3)', 'with the composition R (table 3)'), x: US76_LAYERS.map((l) => l.hb / 1000), y: withDocR.ys.map((v) => Math.max(v, 1e-16)), markers: true }] }];
  return finish('atm-constantes', t0, rows, charts);
}

// ----------------------------------------------------------------------------------------------------------- tableau I
function runTableI(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  let eT = 0;
  let eP = 0;
  let eR = 0;
  let eRefR = 0;
  const zs: number[] = [];
  const dT: number[] = [];
  const dP: number[] = [];
  const dR: number[] = [];
  const dRefR: number[] = [];
  for (const r of US76_TABLE_I) {
    const k = kernelAtmos(r.z);
    const ref = us76Reference(r.z)!;
    const t = k.temperatureK / r.t - 1;
    const p = k.pressurePa / (r.pMb * 100) - 1;
    const d = k.densityKgM3 / r.rho - 1;
    const dr = ref.densityKgM3 / r.rho - 1;
    eT = Math.max(eT, Math.abs(t));
    eP = Math.max(eP, Math.abs(p));
    eR = Math.max(eR, Math.abs(d));
    eRefR = Math.max(eRefR, Math.abs(dr));
    zs.push(r.z / 1000);
    dT.push(t);
    dP.push(p);
    dR.push(d);
    dRefR.push(dr);
  }
  // Tolérances : le tableau imprime 5 chiffres significatifs (demi-unité relative jusqu'à 5e-5 sur « 1,0066 »), et la température
  // de 85 km n'a que 6 chiffres ; on accepte 1,5 unité de dernier chiffre imprimé.
  rows.push(rowMax(tr(`Température : noyau contre tableau I, ${US76_TABLE_I.length} altitudes de 0 à 85 km (pire écart relatif)`, `Temperature: kernel vs table I, ${US76_TABLE_I.length} altitudes from 0 to 85 km (worst relative error)`), eT, 2e-5, tr('(relatif)', '(relative)'), tr('tableau I, pages 53 à 67 (lecture sur image numérisée)', 'table I, pages 53 to 67 (read from a scanned image)')));
  rows.push(rowMax(tr('Pression : noyau contre tableau I (pire écart relatif)', 'Pressure: kernel vs table I (worst relative error)'), eP, 1.5e-4, tr('(relatif)', '(relative)'), tr('tableau I imprimé en millibars, 5 chiffres', 'table I printed in millibars, 5 digits')));
  rows.push(rowMax(tr('Masse volumique : noyau contre tableau I (pire écart relatif)', 'Density: kernel vs table I (worst relative error)'), eR, 1.5e-4, tr('(relatif)', '(relative)'), tr('tableau I, 4 à 5 chiffres selon la ligne', 'table I, 4 to 5 digits depending on the row')));
  rows.push(rowMax(tr('Contrôle de ma lecture : référence indépendante (équations du document) contre tableau I, masse volumique', 'Check of my reading: independent reference (document equations) vs table I, density'), eRefR, 1.5e-4, tr('(relatif)', '(relative)'), tr('si ma lecture des pages était fausse, cet écart exploserait', 'if my reading of the pages were wrong, this deviation would blow up')));
  const charts: VerifChart[] = [
    { title: tr('Écart relatif du noyau au tableau I, 0 à 85 km', 'Relative deviation of the kernel from table I, 0 to 85 km'), xLabel: tr('altitude géométrique [km]', 'geometric altitude [km]'), yLabel: tr('écart relatif', 'relative error'), series: [
      { name: tr('température', 'temperature'), x: zs, y: dT, markers: true },
      { name: tr('pression', 'pressure'), x: zs, y: dP, markers: true },
      { name: tr('masse volumique', 'density'), x: zs, y: dR, markers: true },
      { name: tr('référence indép. (ρ)', 'indep. reference (ρ)'), x: zs, y: dRefR, dashed: true },
    ], note: tr('Les écarts de quelques 1e-5 sont l\'arrondi d\'impression du tableau ; les ruptures aux frontières de couches n\'apparaissent pas.', 'Deviations of a few 1e-5 are the table\'s print rounding; discontinuities at layer boundaries do not appear.') },
  ];
  // Jonction à 86 km : la température cinétique du tableau (186,87 K) et la température moléculaire du noyau (186,946) diffèrent.
  const k86 = kernelAtmos(86_000);
  rows.push({
    label: tr('À 86 km (début de la zone au-dessus de la loi à 7 couches) : température du noyau contre tableau I', 'At 86 km (start of the zone above the 7-layer law): kernel temperature vs table I'),
    value: tr(`${k86.temperatureK.toFixed(3)} K contre ${US76_TABLE_I_HIGH[0]!.t} K`, `${k86.temperatureK.toFixed(3)} K vs ${US76_TABLE_I_HIGH[0]!.t} K`),
    reference: tr('écart 4e-4 : 186,946 K est la température moléculaire-échelle du haut de la couche 7 ; le tableau donne 186,87 K en température cinétique', 'deviation 4e-4: 186.946 K is the molecular-scale temperature at the top of layer 7; the table gives 186.87 K as kinetic temperature'),
    verdict: 'info',
  });
  return finish('atm-tableau-i', t0, rows, charts);
}

// --------------------------------------------------------------------------------------------------- NASA : comparaison
interface ToolCmp {
  readonly maxErr: Record<'rho' | 'p' | 't' | 'a', number>;
  readonly maxSpread: Record<'rho' | 'p' | 't' | 'a', number>;
  readonly n: number;
  readonly zMax: number;
  readonly worstAlt: number;
  readonly chart: { z: number[]; rho: number[]; t: number[] };
}

/**
 * Pour chaque instant : chaque outil donne (altitude propre, valeur). On ramène les valeurs des outils à la même altitude (moyenne
 * des altitudes des outils) avec la RÉFÉRENCE INDÉPENDANTE (rapport ref(z_moy)/ref(z_i)), on mesure leur étendue relative
 * (« famille de solutions » NASA), et l'écart du noyau, évalué à cette altitude moyenne, à leur moyenne.
 */
function compareTools(file: AtmosphereSeriesFile, zMaxM: number): ToolCmp {
  const names = Object.keys(file.tools);
  const n = file.tools[names[0]!]!.t_s.length;
  const fields = { rho: 'rho_kg_m3', p: 'p_pa', t: 't_k', a: 'a_m_s' } as const;
  const maxErr = { rho: 0, p: 0, t: 0, a: 0 };
  const maxSpread = { rho: 0, p: 0, t: 0, a: 0 };
  let count = 0;
  let worstAlt = 0;
  let zMax = 0;
  const chart = { z: [] as number[], rho: [] as number[], t: [] as number[] };
  for (let i = 0; i < n; i += 1) {
    const zs = names.map((nm) => file.tools[nm]!.alt_m[i]!);
    const zMean = zs.reduce((a, b) => a + b, 0) / zs.length;
    if (Math.max(...zs) > zMaxM) continue;
    const refMean = us76Reference(zMean);
    if (!refMean) continue;
    const kern = kernelAtmos(zMean);
    const kv = { rho: kern.densityKgM3, p: kern.pressurePa, t: kern.temperatureK, a: kern.soundSpeedMS };
    const rm = { rho: refMean.densityKgM3, p: refMean.pressurePa, t: refMean.temperatureK, a: refMean.soundSpeedMS };
    for (const key of ['rho', 'p', 't', 'a'] as const) {
      const f = fields[key];
      const vals = names.map((nm, j) => {
        const refI = us76Reference(zs[j]!)!;
        const riK = key === 'rho' ? refI.densityKgM3 : key === 'p' ? refI.pressurePa : key === 't' ? refI.temperatureK : refI.soundSpeedMS;
        return (file.tools[nm]![f] as number[])[i]! * (rm[key] / riK);
      });
      const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
      const spread = (Math.max(...vals) - Math.min(...vals)) / mean;
      const err = Math.abs(kv[key] / mean - 1);
      maxSpread[key] = Math.max(maxSpread[key], spread);
      if (err > maxErr[key]) {
        maxErr[key] = err;
        if (key === 'rho') worstAlt = zMean;
      }
      if (key === 'rho') {
        chart.z.push(zMean / 1000);
        chart.rho.push(kv.rho / mean - 1);
      }
      if (key === 't') chart.t.push(kv.t / mean - 1);
    }
    zMax = Math.max(zMax, zMean);
    count += 1;
  }
  return { maxErr, maxSpread, n: count, zMax, worstAlt, chart };
}

const FIELD_LABEL: Record<'rho' | 'p' | 't' | 'a', string> = { rho: tr('masse volumique', 'density'), p: tr('pression', 'pressure'), t: tr('température', 'temperature'), a: tr('vitesse du son', 'speed of sound') };

function runNasaLow(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const charts: VerifChart[] = [];
  for (const c of ['06', '09', '10'] as const) {
    const file = series(`atmos_${c}`);
    const cmp = compareTools(file, US76_H_TOP * 0.99);
    rows.push({ label: tr(`Cas NASA ${Number(c)} : ${cmp.n} instants, ${Object.keys(file.tools).length} outils, altitude jusqu'à ${(cmp.zMax / 1000).toFixed(2)} km`, `NASA case ${Number(c)}: ${cmp.n} time points, ${Object.keys(file.tools).length} tools, altitude up to ${(cmp.zMax / 1000).toFixed(2)} km`), value: tr('atmosphère telle que chaque outil la calcule', 'atmosphere as each tool computes it'), reference: tr(`archive ${file.source?.archive_sha256?.slice(0, 12) ?? ''}…`, `archive ${file.source?.archive_sha256?.slice(0, 12) ?? ''}…`), verdict: 'info' });
    for (const key of ['rho', 'p', 't', 'a'] as const) {
      // Critère : le noyau ne doit pas s'écarter de la moyenne des outils de plus que les outils ne s'écartent entre eux ; plancher
      // 5e-5 = précision d'impression du tableau I (les outils reproduisent des tables interpolées ou des équations équivalentes).
      const tol = Math.max(cmp.maxSpread[key], 5e-5);
      rows.push(rowMax(tr(`${FIELD_LABEL[key]} : écart du noyau à la moyenne des outils (cas ${Number(c)})`, `${FIELD_LABEL[key]}: kernel deviation from the tool mean (case ${Number(c)})`), cmp.maxErr[key], tol, tr('(relatif)', '(relative)'), tr(`étendue maximale entre outils ${sci(cmp.maxSpread[key])}`, `maximum spread between tools ${sci(cmp.maxSpread[key])}`)));
    }
    charts.push({ title: tr(`Cas ${Number(c)} : masse volumique du noyau moins moyenne des outils NASA`, `Case ${Number(c)}: kernel density minus mean of the NASA tools`), xLabel: tr('altitude [km]', 'altitude [km]'), yLabel: tr('écart relatif', 'relative error'), series: [{ name: tr('noyau / moyenne − 1', 'kernel / mean − 1'), x: cmp.chart.z, y: cmp.chart.rho }] });
  }
  return finish('atm-nasa-bas', t0, rows, charts);
}

function runNasaRocket(): VerifResult {
  const t0 = performance.now();
  const file = series('atmos_17');
  const names = Object.keys(file.tools);
  const cmp = compareTools(file, US76_H_TOP * 0.999);
  const rows: VerifRow[] = [
    { label: tr(`Cas NASA 17 (fusée à deux étages vers l'orbite) : ${cmp.n} instants sous 84,8 km, ${names.length} outils`, `NASA case 17 (two-stage rocket to orbit): ${cmp.n} time points below 84.8 km, ${names.length} tools`), value: tr('atmosphère vue par chaque outil le long de sa trajectoire', 'atmosphere seen by each tool along its trajectory'), reference: `archive ${file.source?.archive_sha256?.slice(0, 12) ?? ''}…`, verdict: 'info' },
  ];
  for (const key of ['rho', 'p', 't', 'a'] as const) {
    const tol = Math.max(cmp.maxSpread[key], 5e-5);
    rows.push(rowMax(tr(`${FIELD_LABEL[key]} : écart du noyau à la moyenne des outils, 0 à 84,8 km`, `${FIELD_LABEL[key]}: kernel deviation from the tool mean, 0 to 84.8 km`), cmp.maxErr[key], tol, tr('(relatif)', '(relative)'), tr(`étendue maximale entre outils ${sci(cmp.maxSpread[key])}`, `maximum spread between tools ${sci(cmp.maxSpread[key])}`)));
  }
  const charts: VerifChart[] = [{ title: tr('Cas 17, 0 à 84,8 km : noyau / moyenne des outils NASA − 1', 'Case 17, 0 to 84.8 km: kernel / mean of the NASA tools − 1'), xLabel: tr('altitude [km]', 'altitude [km]'), yLabel: tr('écart relatif', 'relative error'), series: [{ name: tr('masse volumique', 'density'), x: cmp.chart.z, y: cmp.chart.rho }, { name: tr('température', 'temperature'), x: cmp.chart.z, y: cmp.chart.t }] }];
  // Fin de domaine des outils : où chaque outil cesse-t-il de donner une atmosphère ?
  for (const nm of names) {
    const tool = file.tools[nm]!;
    const idx = tool.rho_kg_m3.findIndex((r, i) => r === 0 || tool.t_k[i] === 0);
    rows.push({ label: tr(`Outil ${nm} : dernière altitude où il donne une atmosphère`, `Tool ${nm}: last altitude at which it gives an atmosphere`), value: idx < 0 ? tr(`${(Math.max(...tool.alt_m) / 1000).toFixed(0)} km (toute la trajectoire)`, `${(Math.max(...tool.alt_m) / 1000).toFixed(0)} km (whole trajectory)`) : tr(`${(tool.alt_m[idx - 1]! / 1000).toFixed(1)} km (puis valeurs nulles)`, `${(tool.alt_m[idx - 1]! / 1000).toFixed(1)} km (then zero values)`), reference: tr('l\'au-delà est traité par la épreuve « haute altitude »', 'what lies beyond is handled by the “high altitude” test'), verdict: 'info' });
  }
  return finish('atm-nasa-fusee', t0, rows, charts);
}

// ------------------------------------------------------------------------------------------------------ haute altitude
/**
 * Au-dessus de 86 km le document n'a plus de loi à couches : le noyau reprend des lignes du tableau I (tous les 2 km de 86 à 150 km, puis
 * 5 km jusqu'à 190 km et 200 km) et interpole (T linéaire, ln P et ln ρ linéaires). L'ancien prolongement exponentiel (échelle 6 km, 186,946 K)
 * était faux de +29 % à 100 km à −89 % à 150 km (fiche 45). Cette épreuve distingue :
 *  - les lignes UTILISÉES comme nœuds (le noyau les reproduit forcément : même donnée, information seulement) ;
 *  - les lignes NON utilisées (km impairs de 87 à 159 km, et 86 km qui relève encore des couches) : mesure honnête de l'erreur d'interpolation.
 */
function runHigh(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const LIMIT = 0.01;
  const zs: number[] = [];
  const dRho: number[] = [];
  const dP: number[] = [];
  const dT: number[] = [];
  let nodes = 0;
  let worstRho = 0;
  let worstP = 0;
  let worstT = 0;
  let worstAt = 0;
  for (const r of US76_TABLE_I_HIGH) {
    const k = kernelAtmos(r.z);
    const d = k.densityKgM3 / r.rho - 1;
    const dp = k.pressurePa / (r.pMb * 100) - 1;
    const dt = k.temperatureK / r.t - 1;
    if (Math.abs(d) < 1e-9 && Math.abs(dp) < 1e-9) {
      nodes += 1;
      continue;
    }
    zs.push(r.z / 1000);
    dRho.push(d);
    dP.push(dp);
    dT.push(dt);
    if (Math.abs(d) > worstRho) {
      worstRho = Math.abs(d);
      worstAt = r.z;
    }
    worstP = Math.max(worstP, Math.abs(dp));
    worstT = Math.max(worstT, Math.abs(dt));
  }
  rows.push({ label: tr(`Lignes du tableau I utilisées comme nœuds (${nodes} sur ${US76_TABLE_I_HIGH.length}, 86 à 200 km)`, `Table I rows used as nodes (${nodes} of ${US76_TABLE_I_HIGH.length}, 86 to 200 km)`), value: tr('reproduites exactement', 'reproduced exactly'), reference: tr('même donnée recopiée : aucune information de vérification, seulement l\'absence de faute de recopie', 'same data copied: no verification information, only the absence of a copy error'), verdict: 'info' });
  rows.push(rowMax(tr(`Lignes NON utilisées (${zs.length} lignes de 86 à 159 km) : masse volumique du noyau contre tableau I, pire écart relatif`, `Rows NOT used (${zs.length} rows from 86 to 159 km): kernel density vs table I, worst relative error`), worstRho, LIMIT, tr('(relatif)', '(relative)'), tr(`pire cas à ${(worstAt / 1000).toFixed(0)} km : erreur d'interpolation entre deux nœuds espacés de 2 km`, `worst case at ${(worstAt / 1000).toFixed(0)} km: interpolation error between two nodes 2 km apart`)));
  rows.push(rowMax(tr('Mêmes lignes : pression, pire écart relatif', 'Same rows: pressure, worst relative error'), worstP, LIMIT, tr('(relatif)', '(relative)'), tr('interpolation de ln P', 'interpolation of ln P')));
  rows.push(rowMax(tr('Mêmes lignes : température, pire écart relatif', 'Same rows: temperature, worst relative error'), worstT, LIMIT, tr('(relatif)', '(relative)'), tr('interpolation linéaire de T', 'linear interpolation of T')));
  const k86 = kernelAtmos(86_000);
  const k85 = kernelAtmos(85_999);
  rows.push(rowMax(tr('Continuité de la masse volumique à la jonction 86 km (couches / tableau)', 'Density continuity at the 86 km junction (layers / table)'), k85.densityKgM3 / k86.densityKgM3 - 1, 2e-3, tr('(relatif)', '(relative)'), tr('le tableau commence à 186,87 K, la couche 7 finit à 186,946 K : deux définitions de la température (écart 4e-4)', 'the table starts at 186.87 K, layer 7 ends at 186.946 K: two definitions of temperature (difference 4e-4)')));
  // L'outil NASA n° 6 du cas 17 monte à 141 km : sert de contrôle d'ordre de grandeur, pas de vérité (il ne suit pas le document)
  const file = series('atmos_17');
  const tool = file.tools['Atmos_17_sim_06']!;
  let worstTool = 0;
  let zAtWorst = 0;
  for (let i = 0; i < tool.t_s.length; i += 1) {
    if (tool.alt_m[i]! < US76_H_TOP || tool.rho_kg_m3[i] === 0) continue;
    const d = kernelAtmos(tool.alt_m[i]!).densityKgM3 / tool.rho_kg_m3[i]! - 1;
    if (Math.abs(d) > Math.abs(worstTool)) {
      worstTool = d;
      zAtWorst = tool.alt_m[i]!;
    }
  }
  rows.push({
    label: tr('Information : outil NASA n° 6 du cas 17 (seul à fournir une atmosphère au-delà de 86 km, jusqu\'à 141 km) contre le noyau', 'Information: NASA tool no. 6 of case 17 (the only one providing an atmosphere above 86 km, up to 141 km) vs the kernel'),
    value: tr(`${worstTool >= 0 ? '+' : ''}${(worstTool * 100).toFixed(0)} % sur ρ à ${(zAtWorst / 1000).toFixed(0)} km`, `${worstTool >= 0 ? '+' : ''}${(worstTool * 100).toFixed(0)}% on ρ at ${(zAtWorst / 1000).toFixed(0)} km`),
    reference: tr('cet outil ne suit pas le document US76 au-dessus de ~90 km (sa température est environ moitié moindre vers 120 km) : il ne peut pas servir de référence ; je l\'avais présenté à tort comme confirmation de l\'ancien défaut', 'this tool does not follow the US76 document above ~90 km (its temperature is about half as high near 120 km): it cannot serve as a reference; I had wrongly presented it as confirmation of the old defect'),
    verdict: 'info',
  });
  const charts: VerifChart[] = [{
    title: tr('Lignes du tableau I non utilisées comme nœuds : noyau / tableau − 1', 'Table I rows not used as nodes: kernel / table − 1'), xLabel: tr('altitude [km]', 'altitude [km]'), yLabel: tr('écart relatif', 'relative error'),
    series: [{ name: tr('masse volumique', 'density'), x: zs, y: dRho, markers: true }, { name: tr('pression', 'pressure'), x: zs, y: dP, markers: true }, { name: tr('température', 'temperature'), x: zs, y: dT, markers: true }],
    note: tr('Erreur d\'interpolation seule : les nœuds eux-mêmes ne sont pas tracés. Avant correction, la même courbe allait de +29 % (100 km) à −89 % (150 km).', 'Interpolation error only: the nodes themselves are not plotted. Before the fix, the same curve ranged from +29% (100 km) to −89% (150 km).'),
  }];
  return finish('atm-haute-altitude', t0, rows, charts);
}

// -------------------------------------------------------------------------------------------------------- interrupteur
function runSwitch(): VerifResult {
  const t0 = performance.now();
  const drop = (atmosphere: boolean) => {
    const sc: ScenarioSpec = {
      id: `atm-${atmosphere ? 'on' : 'off'}`,
      title: tr('Sphère lâchée à 10 km', 'Sphere dropped from 10 km'),
      initial: { latDeg: 0, lonDeg: 0, altM: 10_000, azimuthDeg: 90, pitchDeg: 90, vNed0: [0, 0, 0] },
      flags: { ...DEFAULT_N1_FLAGS, atmosphere, jetDamping: false, aeroModel: 'constant_cd' as const, transonicDragBump: false },
      propulsionMode: 'none',
      dtInternalS: 0.01,
      prngSeed: 1,
    };
    const k = new RocketKernel();
    let v = k.reset(sphere(), sc, new NullController());
    const t: number[] = [0];
    const alt: number[] = [v.diag[DIAG_INDEX.ALT_M]!];
    const vd: number[] = [v.diag[DIAG_INDEX.V_NED_D]!];
    const q: number[] = [v.diag[DIAG_INDEX.Q_DYN_PA]!];
    const vair: number[] = [v.diag[DIAG_INDEX.V_AIR_M_S]!];
    for (let i = 1; i <= 60; i += 1) {
      v = k.step_frame(0.5);
      t.push(i * 0.5);
      alt.push(v.diag[DIAG_INDEX.ALT_M]!);
      vd.push(v.diag[DIAG_INDEX.V_NED_D]!);
      q.push(v.diag[DIAG_INDEX.Q_DYN_PA]!);
      vair.push(v.diag[DIAG_INDEX.V_AIR_M_S]!);
    }
    return { t, alt, vd, q, vair };
  };
  const on = drop(true);
  const off = drop(false);
  const rows: VerifRow[] = [];
  rows.push(rowMax(tr('Interrupteur OFF : pression dynamique maximale pendant 30 s de chute', 'Switch OFF: maximum dynamic pressure during 30 s of fall'), Math.max(...off.q.map(Math.abs)), 1e-12, 'Pa', tr('attendu : zéro, pas d\'air', 'expected: zero, no air')));
  rows.push({ label: tr('Interrupteur ON : pression dynamique maximale', 'Switch ON: maximum dynamic pressure'), value: `${Math.max(...on.q).toFixed(0)} Pa`, reference: tr('attendu : de l\'ordre de ½ρv² avec ρ ≈ 0,4 kg/m³ et v ≈ 100 m/s, soit quelques milliers de pascals', 'expected: of the order of ½ρv² with ρ ≈ 0.4 kg/m³ and v ≈ 100 m/s, i.e. a few thousand pascals'), verdict: Math.max(...on.q) > 500 ? 'pass' : 'fail', tolerance: '> 500 Pa', margin: `×${(Math.max(...on.q) / 500).toFixed(1)}` });
  // Indépendant : le déficit de vitesse dû à la traînée = ∫ ½ρ_ref(z) C_D S v² / m dt le long de la trajectoire du noyau
  const m = 14.5939;
  const sRef = 0.01824;
  const cd = 0.1;
  let dvRef = 0;
  for (let i = 1; i < on.t.length; i += 1) {
    const f = (j: number) => {
      const r = us76Reference(on.alt[j]!);
      return r ? (0.5 * r.densityKgM3 * cd * sRef * on.vair[j]! * on.vair[j]!) / m : 0;
    };
    dvRef += 0.5 * (f(i) + f(i - 1)) * (on.t[i]! - on.t[i - 1]!);
  }
  const dvKernel = on.vd[0]! - on.vd[0]! + (off.vd[off.vd.length - 1]! - on.vd[on.vd.length - 1]!);
  rows.push({ label: tr('Déficit de vitesse verticale après 30 s (OFF − ON), noyau', 'Vertical velocity deficit after 30 s (OFF − ON), kernel'), value: `${dvKernel.toFixed(4)} m/s`, reference: tr(`intégrale de ½ρC_D S v²/m le long de la même trajectoire avec la référence indépendante : ${dvRef.toFixed(4)} m/s`, `integral of ½ρC_D S v²/m along the same trajectory with the independent reference: ${dvRef.toFixed(4)} m/s`), verdict: 'info' });
  rows.push(rowMax(tr('Déficit de vitesse : noyau contre intégrale indépendante, écart relatif', 'Velocity deficit: kernel vs independent integral, relative error'), dvKernel / dvRef - 1, 0.02, tr('(relatif)', '(relative)'), tr('tolérance 2 % : la trajectoire ON diffère un peu de la trajectoire OFF sur laquelle l\'intégrale est évaluée, et l\'intégration est trapézoïdale à 0,5 s', 'tolerance 2%: the ON trajectory differs slightly from the OFF trajectory on which the integral is evaluated, and the integration is trapezoidal at 0.5 s')));
  const charts: VerifChart[] = [
    { title: tr('Vitesse verticale (positive vers le bas) : atmosphère ON et OFF', 'Vertical velocity (positive downward): atmosphere ON and OFF'), xLabel: 't [s]', yLabel: 'v_D [m/s]', series: [{ name: tr('OFF (vide)', 'OFF (vacuum)'), x: off.t, y: off.vd }, { name: 'ON', x: on.t, y: on.vd }] },
    { title: tr('Pression dynamique, atmosphère ON', 'Dynamic pressure, atmosphere ON'), xLabel: 't [s]', yLabel: 'q [Pa]', series: [{ name: 'ON', x: on.t, y: on.q }, { name: 'OFF', x: off.t, y: off.q, dashed: true }] },
  ];
  return finish('atm-interrupteur', t0, rows, charts);
}

// -------------------------------------------------------------------------------------------------------- calcul à la main
function runHand(): VerifResult {
  const t0 = performance.now();
  const Z = 20_000;
  const { r0, g0, p0, t0: T0 } = US76_CONSTANTS;
  const R = us76SpecificGasConstant();
  const H = geopotentialFromGeometric(Z);
  const P11 = p0 * Math.pow(216.65 / T0, -g0 / (R * -0.0065));
  const P = P11 * Math.exp((-g0 * (H - 11_000)) / (R * 216.65));
  const rho = P / (R * 216.65);
  const kern = kernelAtmos(Z);
  const tab = US76_TABLE_I.find((r) => r.z === Z)!;
  const steps = [
    tr(String.raw`\text{Altitude géopotentielle : } H=\frac{r_0 Z}{r_0+Z}=\frac{${r0}\times${Z}}{${r0}+${Z}}=${H.toFixed(2)}\ \text{m'}\ \text{(couche 2, isotherme à 216,65 K)}`, String.raw`\text{Geopotential altitude: } H=\frac{r_0 Z}{r_0+Z}=\frac{${r0}\times${Z}}{${r0}+${Z}}=${H.toFixed(2)}\ \text{m'}\ \text{(layer 2, isothermal at 216.65 K)}`),
    tr(String.raw`\text{Constante de l'air : } R=\frac{R^*}{M_0}=\frac{8314{,}32}{${us76MeanMolarMass().toFixed(5)}}=${R.toFixed(4)}\ \text{J/(kg·K)}`, String.raw`\text{Air constant: } R=\frac{R^*}{M_0}=\frac{8314.32}{${us76MeanMolarMass().toFixed(5)}}=${R.toFixed(4)}\ \text{J/(kg·K)}`),
    tr(String.raw`\text{Pression à 11 km' (couche 1, gradient −6,5 K/km') : } P_{11}=P_0\left(\frac{216{,}65}{288{,}15}\right)^{g_0/(R\cdot 6{,}5\cdot10^{-3})}=${P11.toFixed(2)}\ \text{Pa}`, String.raw`\text{Pressure at 11 km' (layer 1, gradient −6.5 K/km'): } P_{11}=P_0\left(\frac{216.65}{288.15}\right)^{g_0/(R\cdot 6.5\cdot10^{-3})}=${P11.toFixed(2)}\ \text{Pa}`),
    tr(String.raw`\text{Couche isotherme : } P=P_{11}\,e^{-g_0 (H-11000)/(R\cdot 216{,}65)}=${P11.toFixed(2)}\,e^{-${(g0 * (H - 11_000)).toFixed(1)}/${(R * 216.65).toFixed(2)}}=${P.toFixed(2)}\ \text{Pa}`, String.raw`\text{Isothermal layer: } P=P_{11}\,e^{-g_0 (H-11000)/(R\cdot 216.65)}=${P11.toFixed(2)}\,e^{-${(g0 * (H - 11_000)).toFixed(1)}/${(R * 216.65).toFixed(2)}}=${P.toFixed(2)}\ \text{Pa}`),
    tr(String.raw`\text{Masse volumique : } \rho=\frac{P}{R\,T}=\frac{${P.toFixed(2)}}{${R.toFixed(4)}\times216{,}65}=${rho.toFixed(6)}\ \text{kg/m}^3`, String.raw`\text{Density: } \rho=\frac{P}{R\,T}=\frac{${P.toFixed(2)}}{${R.toFixed(4)}\times216.65}=${rho.toFixed(6)}\ \text{kg/m}^3`),
    tr(String.raw`\text{Le tableau I imprime à 20 km : } P=${tab.pMb}\ \text{mb}=${tab.pMb * 100}\ \text{Pa},\quad \rho=${tab.rho}\ \text{kg/m}^3`, String.raw`\text{Table I prints at 20 km: } P=${tab.pMb}\ \text{mb}=${tab.pMb * 100}\ \text{Pa},\quad \rho=${tab.rho}\ \text{kg/m}^3`),
  ];
  const rows: VerifRow[] = [
    rowMax(tr('Pression à 20 km : calcul à la main contre tableau I, écart relatif', 'Pressure at 20 km: hand calculation vs table I, relative error'), P / (tab.pMb * 100) - 1, 1.5e-4, tr('(relatif)', '(relative)'), tr('tableau I, page 61', 'table I, page 61')),
    rowMax(tr('Masse volumique à 20 km : calcul à la main contre tableau I, écart relatif', 'Density at 20 km: hand calculation vs table I, relative error'), rho / tab.rho - 1, 1.5e-4, tr('(relatif)', '(relative)'), tr('tableau I, page 61', 'table I, page 61')),
    rowMax(tr('Pression à 20 km : noyau contre calcul à la main, écart relatif', 'Pressure at 20 km: kernel vs hand calculation, relative error'), kern.pressurePa / P - 1, 5e-5, tr('(relatif)', '(relative)')),
    rowMax(tr('Masse volumique à 20 km : noyau contre calcul à la main, écart relatif', 'Density at 20 km: kernel vs hand calculation, relative error'), kern.densityKgM3 / rho - 1, 5e-5, tr('(relatif)', '(relative)')),
  ];
  return finish('atm-calcul-main', t0, rows, [], steps);
}

export const ATMOSPHERE_RUNNERS: Record<string, () => VerifResult> = {
  'atm-constantes': runConstants,
  'atm-tableau-i': runTableI,
  'atm-nasa-bas': runNasaLow,
  'atm-nasa-fusee': runNasaRocket,
  'atm-haute-altitude': runHigh,
  'atm-interrupteur': runSwitch,
  'atm-calcul-main': runHand,
};
