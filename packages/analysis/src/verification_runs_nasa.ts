/**
 * Épreuves de niveau C : le noyau contre les séries des outils de simulation NASA (NASA/TM-2015-218675, NESC Academy).
 *
 * Les enveloppes (data/reference/nasa/atmos_NN_envelope.json) sont reconstruites depuis les CSV bruts par
 * data/reference/nasa/build_envelopes.py ; elles doivent être enregistrées avant l'exécution (`registerNasaEnvelope`) :
 * le navigateur le fait par import JSON (Vite), les tests Node en lisant le fichier.
 */
import { DEFAULT_N1_FLAGS, DIAG_INDEX, type ScenarioSpec, type VehicleSpec } from '@projetfusee/specs';
import { RocketKernel } from '@projetfusee/kernel';
import { NullController } from '@projetfusee/gnc';
import type { ChartSeries, VerifChart, VerifResult, VerifRow } from './verification_runs.js';
import type { NasaEnvelopeFile } from './reference.js';

const registry = new Map<string, NasaEnvelopeFile>();
export function registerNasaEnvelope(key: string, data: NasaEnvelopeFile): void {
  registry.set(key, data);
}
export function getNasaEnvelope(key: string): NasaEnvelopeFile | undefined {
  return registry.get(key);
}

const FT = 0.3048;
type Band = { mean: number; min: number; max: number; spread: number };
const bandOf = (pt: NasaEnvelopeFile['envelope_series'][number], f: string): Band => pt[f] as Band;
const sci = (v: number, d = 3) => v.toExponential(d);

/** Sphère du cas NASA : voir verification_runs.ts (même fixture, inertie du site NESC). */
export function sphere(): VehicleSpec {
  return {
    schemaVersion: '1.0',
    name: 'Sphère NASA (cas atmosphériques 1 à 10)',
    status: 'NASA/TM-2015-218675',
    mass: { m0Kg: 14.5939, mDryKg: 14.5939 },
    inertia: { fullBodyKgM2: [4.881, 4.881, 4.881], dryBodyKgM2: [4.881, 4.881, 4.881] },
    geometry: { lengthM: 0.1524, diameterM: 0.1524, sRefM2: 0.01824, volumeM3: 0.00185, planformM2: 0.01824, xCgFromNoseM: 0.0762, xPlanformCentroidFromNoseM: 0.0762 },
    aero: { cd0: 0.1, cdTransonicPeak: 0.22, cNaLinear: 0.0, cmQ: 0.0, cDnCrossflow: 0.0, etaFiniteCyl: 0.0, xCgToCpFixedM: 0.0, model: 'constant_cd' },
    propulsion: { source: 'aucune', tRegimeS: 1.0, lExitFromCgM: 0.0, releaseThrustFraction: 0.0 },
    pad: { towerHeightM: 22.0, towerGapM: 3.5 },
  } as VehicleSpec;
}

interface CaseDef {
  readonly key: string;
  readonly title: string;
  readonly altM: number;
  readonly vNed: [number, number, number];
  readonly atmosphere: boolean;
  readonly report: string;
}

const CASES: Record<string, CaseDef> = {
  '01': { key: 'atmos_01', title: 'Cas NASA 1 — sphère sans traînée, Terre WGS-84 tournante, gravité J₂', altM: 30_000 * FT, vNed: [0, 0, 0], atmosphere: false, report: 'tableau 6.3-1 (p. 15 du vol. I) ; vol. II § C.1.1, tableau 25' },
  '09': { key: 'atmos_09', title: 'Cas NASA 9 — sphère lancée vers l\'Est depuis l\'équateur, C_D constant', altM: 0, vNed: [0, 1000 * FT, -1000 * FT], atmosphere: true, report: 'vol. II § C.1.9, tableau 33' },
  '10': { key: 'atmos_10', title: 'Cas NASA 10 — sphère lancée vers le Nord depuis le méridien d\'origine, C_D constant', altM: 0, vNed: [1000 * FT, 0, -1000 * FT], atmosphere: true, report: 'vol. II § C.1.10, tableau 34' },
};

function runNasaCase(caseNo: string): VerifResult {
  const t0 = performance.now();
  const def = CASES[caseNo]!;
  const env = registry.get(def.key);
  if (!env) throw new Error(`enveloppe NASA « ${def.key} » non enregistrée`);
  const flags = def.atmosphere
    ? { ...DEFAULT_N1_FLAGS, jetDamping: false, aeroModel: 'constant_cd' as const, transonicDragBump: false }
    : { ...DEFAULT_N1_FLAGS, atmosphere: false, jetDamping: false, transonicDragBump: false };
  const sc: ScenarioSpec = {
    id: def.key,
    title: def.title,
    initial: { latDeg: 0, lonDeg: 0, altM: def.altM, azimuthDeg: 90, pitchDeg: 90, vNed0: def.vNed },
    flags,
    propulsionMode: 'none',
    dtInternalS: 0.01,
    prngSeed: 1,
  };
  const k = new RocketKernel();
  let v = k.reset(sphere(), sc, new NullController());
  const N = env.envelope_series.length;
  const sim: Record<'alt_m' | 'v_ned_n_m_s' | 'v_ned_e_m_s' | 'v_ned_d_m_s', number[]> = { alt_m: [], v_ned_n_m_s: [], v_ned_e_m_s: [], v_ned_d_m_s: [] };
  const grab = () => {
    sim.alt_m.push(v.diag[DIAG_INDEX.ALT_M]!);
    sim.v_ned_n_m_s.push(v.diag[DIAG_INDEX.V_NED_N]!);
    sim.v_ned_e_m_s.push(v.diag[DIAG_INDEX.V_NED_E]!);
    sim.v_ned_d_m_s.push(v.diag[DIAG_INDEX.V_NED_D]!);
  };
  grab();
  for (let i = 1; i < N; i += 1) {
    v = k.step_frame(env.envelope_series[i]!.t_s - env.envelope_series[i - 1]!.t_s);
    grab();
  }
  const t = env.envelope_series.map((p) => p.t_s);
  const rows: VerifRow[] = [];
  const charts: VerifChart[] = [];
  rows.push({ label: def.title, value: `${N} instants (0 à 30 s, pas 0,5 s), ${env.source?.tools_present?.length ?? 6} outils NASA`, reference: `${def.report} ; archive ${env.source?.archive_sha256?.slice(0, 12) ?? ''}…`, verdict: 'info' });
  const spec: [keyof typeof sim, string, string][] = [
    ['alt_m', 'Altitude', 'm'],
    ['v_ned_e_m_s', 'Vitesse Est', 'm/s'],
    ['v_ned_n_m_s', 'Vitesse Nord', 'm/s'],
    ['v_ned_d_m_s', 'Vitesse verticale (Bas)', 'm/s'],
  ];
  for (const [f, label, unit] of spec) {
    const bands = env.envelope_series.map((p) => bandOf(p, f));
    const resid = sim[f].map((x, i) => x - bands[i]!.mean);
    const maxRes = Math.max(...resid.map(Math.abs));
    const maxSpread = Math.max(...bands.map((b) => b.spread));
    // Critère : le noyau doit rester à moins d'UNE étendue entre outils de la moyenne des outils NASA, c'est-à-dire que son écart
    // ne doit pas dépasser la largeur de la « famille de solutions » que la NASA obtient avec ses propres outils (le rapport ne
    // donne aucune tolérance chiffrée). Plancher de 1e-6 quand les outils concordent exactement (écart nul par construction).
    const tol = Math.max(maxSpread, 1e-6);
    const excess = Math.max(...sim[f].map((x, i) => (x < bands[i]!.min ? bands[i]!.min - x : x > bands[i]!.max ? x - bands[i]!.max : 0)));
    const ok = maxRes <= tol;
    rows.push({
      label: `${label} : écart maximal à la moyenne des outils NASA`,
      value: `${sci(maxRes)} ${unit}`,
      reference: `étendue maximale entre outils ${sci(maxSpread)} ${unit} ; dépassement hors de l'enveloppe [min, max] : ${sci(excess)} ${unit}`,
      tolerance: `≤ ${sci(tol, 1)} ${unit}`,
      margin: maxRes > 0 ? `×${(tol / maxRes).toFixed(1)}` : '∞',
      verdict: ok ? 'pass' : 'fail',
    });
    const series: ChartSeries[] = [
      { name: 'noyau − moyenne NASA', x: t, y: resid },
      { name: '+ étendue entre outils / 2', x: t, y: bands.map((b) => b.max - b.mean), dashed: true },
      { name: '− étendue entre outils / 2', x: t, y: bands.map((b) => b.min - b.mean), dashed: true },
    ];
    charts.push({ title: `${label} : noyau moins moyenne des outils NASA`, xLabel: 't [s]', yLabel: `écart [${unit}]`, series, note: 'Les pointillés sont l\'enveloppe [min, max] des six outils autour de leur moyenne.' });
  }
  const pass = rows.every((r) => r.verdict !== 'fail');
  const csvLines = ['# lignes', 'label;valeur;reference;tolerance;marge;verdict', ...rows.map((r) => [r.label, r.value, r.reference ?? '', r.tolerance ?? '', r.margin ?? '', r.verdict].join(';')), '', '# séries', 't_s;alt_noyau;alt_moy;alt_min;alt_max;vE_noyau;vE_moy;vN_noyau;vN_moy;vD_noyau;vD_moy'];
  for (let i = 0; i < N; i += 1) {
    const p = env.envelope_series[i]!;
    csvLines.push([t[i], sim.alt_m[i], bandOf(p, 'alt_m').mean, bandOf(p, 'alt_m').min, bandOf(p, 'alt_m').max, sim.v_ned_e_m_s[i], bandOf(p, 'v_ned_e_m_s').mean, sim.v_ned_n_m_s[i], bandOf(p, 'v_ned_n_m_s').mean, sim.v_ned_d_m_s[i], bandOf(p, 'v_ned_d_m_s').mean].join(';'));
  }
  return { id: `nasa-cas-${caseNo}`, rows, charts, steps: [], pass, ms: Math.round(performance.now() - t0), csv: csvLines.join('\n') };
}

export const NASA_RUNNERS: Record<string, () => VerifResult> = {
  'terre-nasa-cas1': () => runNasaCase('01'),
  'terre-nasa-cas9': () => runNasaCase('09'),
  'terre-nasa-cas10': () => runNasaCase('10'),
};
