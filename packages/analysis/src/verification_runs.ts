/**
 * Épreuves de vérification exécutables « en direct » (navigateur ou Node) pour les pages de vérification
 * (`catalogue/verifications/*.json`, panneau `apps/shared/verification_panel.ts`).
 *
 * Chaque épreuve : (1) exécute le NOYAU du dépôt, (2) calcule une référence avec `references_physique.ts`
 * (qui n'importe pas le noyau), (3) renvoie des lignes chiffrées AVEC leur tolérance et leur marge, et des courbes.
 * Aucun verdict n'est donné sans tolérance affichée. Les tolérances sont écrites ici, en clair, à côté du calcul.
 */
import {
  DEFAULT_N1_FLAGS, tr,
  DEG_TO_RAD,
  DIAG_INDEX,
  STATE_INDEX,
  WGS84_E2,
  WGS84_F,
  WGS84_J2,
  WGS84_MU,
  WGS84_OMEGA_E,
  WGS84_RE,
  WGS84_RP,
  type ScenarioSpec,
  type VehicleSpec,
} from '@projetfusee/specs';
import { RocketKernel, dcmEcefToNed, ecefToGeodetic, geodeticToEcef, gravityJ2Eci } from '@projetfusee/kernel';
import { NullController } from '@projetfusee/gnc';
import {
  FREE_AIR_GRADIENTS_PRINTED,
  GRS80_SOURCE,
  J2_CANDIDATES,
  SOMIGLIANA_WGS84_V15,
  WGS84_DEFINING_V14,
  WGS84_PRIMARY,
  j2FromC20,
  WGS84_SOURCE,
  centrifugalNorthDrift,
  circularOrbit,
  dropInRotatingFrame,
  eastVelocityFirstOrder,
  gradientNumeric,
  j2FromDefiningParameters,
  nedFromGeometry,
  nodalRegressionRate,
  observedOrder,
  potentialJ2,
  somiglianaGravity,
  wgs84Derived,
} from './references_physique.js';

export type Verdict = 'pass' | 'fail' | 'info';

export interface VerifRow {
  readonly label: string;
  readonly value: string;
  readonly reference?: string;
  readonly tolerance?: string;
  readonly margin?: string;
  readonly verdict: Verdict;
}

export interface ChartSeries {
  readonly name: string;
  readonly x: number[];
  readonly y: number[];
  readonly dashed?: boolean;
  readonly markers?: boolean;
}

export interface VerifChart {
  readonly title: string;
  readonly xLabel: string;
  readonly yLabel: string;
  readonly xLog?: boolean;
  readonly yLog?: boolean;
  readonly series: ChartSeries[];
  readonly note?: string;
}

export interface VerifResult {
  readonly id: string;
  readonly rows: VerifRow[];
  readonly charts: VerifChart[];
  readonly steps: string[];
  readonly pass: boolean;
  /** Défaut CONNU et documenté : l'épreuve échoue volontairement ; un test fige l'ampleur de l'échec pour détecter toute modification silencieuse. */
  readonly echecDocumente?: string;
  readonly ms: number;
  readonly csv: string;
}

const sci = (v: number, d = 3) => (Number.isFinite(v) ? v.toExponential(d) : String(v));
const fix = (v: number, d = 4) => (Number.isFinite(v) ? v.toFixed(d) : String(v));

/** Ligne avec seuil sur une valeur absolue : verdict = |mesure| ≤ seuil ; marge = seuil / |mesure|. */
export function rowMax(label: string, measured: number, limit: number, unit: string, reference?: string): VerifRow {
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

function rowBand(label: string, measured: number, lo: number, hi: number, reference?: string): VerifRow {
  const ok = measured >= lo && measured <= hi;
  return {
    label,
    value: fix(measured, 2),
    reference,
    tolerance: tr(`${lo} à ${hi}`, `${lo} to ${hi}`),
    margin: ok ? tr(`${fix(Math.min(measured - lo, hi - measured), 2)} de marge`, `${fix(Math.min(measured - lo, hi - measured), 2)} margin`) : tr('hors bande', 'out of band'),
    verdict: ok ? 'pass' : 'fail',
  };
}

function toCsv(charts: VerifChart[], rows: VerifRow[]): string {
  const lines: string[] = [tr('# lignes', '# rows'), tr('label;valeur;reference;tolerance;marge;verdict', 'label;value;reference;tolerance;margin;verdict')];
  for (const r of rows) lines.push([r.label, r.value, r.reference ?? '', r.tolerance ?? '', r.margin ?? '', r.verdict].join(';'));
  for (const c of charts) {
    lines.push('', tr(`# courbe : ${c.title} (x = ${c.xLabel} ; y = ${c.yLabel})`, `# curve: ${c.title} (x = ${c.xLabel}; y = ${c.yLabel})`), tr('serie;x;y', 'series;x;y'));
    for (const s of c.series) for (let i = 0; i < s.x.length; i += 1) lines.push(`${s.name};${s.x[i]};${s.y[i]}`);
  }
  return lines.join('\n');
}

export function finish(id: string, t0: number, rows: VerifRow[], charts: VerifChart[], steps: string[] = []): VerifResult {
  const pass = rows.every((r) => r.verdict !== 'fail');
  return { id, rows, charts, steps, pass, ms: Math.round(performance.now() - t0), csv: toCsv(charts, rows) };
}

// ---------------------------------------------------------------------------------------------- véhicule d'épreuve
/** Sphère du cas NASA Atmos 06 (1 slug, Ø 6 in, C_D 0,1) : un point matériel pour isoler gravité, rotation et intégration. */
function sphereVehicle(): VehicleSpec {
  return {
    schemaVersion: '1.0',
    name: tr('Sphère NASA Atmos 06', 'NASA Atmos 06 sphere'),
    status: 'NASA/TM-2015-218675 Atmos Case 06',
    mass: { m0Kg: 14.5939, mDryKg: 14.5939 },
    // Inertie du site NESC Academy (V13) : 3,6 slug·ft² = 4,881 kg·m². Le fixture du dépôt porte 0,0488 (facteur 100) ; sans effet ici
    // (pas de moment aérodynamique), mais l'écart est signalé dans la fiche 44.
    inertia: { fullBodyKgM2: [4.881, 4.881, 4.881], dryBodyKgM2: [4.881, 4.881, 4.881] },
    geometry: { lengthM: 0.1524, diameterM: 0.1524, sRefM2: 0.01824, volumeM3: 0.00185, planformM2: 0.01824, xCgFromNoseM: 0.0762, xPlanformCentroidFromNoseM: 0.0762 },
    aero: { cd0: 0.1, cdTransonicPeak: 0.22, cNaLinear: 0.0, cmQ: 0.0, cDnCrossflow: 0.0, etaFiniteCyl: 0.0, xCgToCpFixedM: 0.0, model: 'constant_cd' },
    propulsion: { source: 'aucune', tRegimeS: 1.0, lExitFromCgM: 0.0, releaseThrustFraction: 0.0 },
    pad: { towerHeightM: 22.0, towerGapM: 3.5 },
  } as VehicleSpec;
}

type Flags = ScenarioSpec['flags'];
const vacuum = (over: Partial<Flags> = {}): Flags => ({
  ...DEFAULT_N1_FLAGS,
  atmosphere: false,
  jetDamping: false,
  transonicDragBump: false,
  earthJ2: false,
  earthRotation: false,
  ...over,
});

function scenario(flags: Flags, latDeg: number, altM: number, vNed: [number, number, number], dt: number): ScenarioSpec {
  return {
    id: 'VERIF',
    title: tr('vérification', 'verification'),
    initial: { latDeg, lonDeg: 0, altM, azimuthDeg: 90, pitchDeg: 90, vNed0: vNed },
    flags,
    propulsionMode: 'steady_only',
    dtInternalS: dt,
    prngSeed: 1,
  };
}

function ecefOf(latDeg: number, altM: number): [number, number, number] {
  const o = new Float64Array(3);
  geodeticToEcef(latDeg * DEG_TO_RAD, 0, altM, o);
  return [o[0]!, o[1]!, o[2]!];
}

/** État inertiel absolu (position, vitesse) à partir du déplacement relatif stocké par le noyau. */
function absoluteState(view: { state: Float64Array }, r0: [number, number, number]): number[] {
  const s = view.state;
  return [
    r0[0] + s[STATE_INDEX.DR_ECI_X]!,
    r0[1] + s[STATE_INDEX.DR_ECI_Y]!,
    r0[2] + s[STATE_INDEX.DR_ECI_Z]!,
    s[STATE_INDEX.V_ECI_X]!,
    s[STATE_INDEX.V_ECI_Y]!,
    s[STATE_INDEX.V_ECI_Z]!,
  ];
}

// ---------------------------------------------------------------------------------------------- 18 : intégration
function runIntegrationOrbit(): VerifResult {
  const t0 = performance.now();
  const alt = 400_000;
  const r0 = WGS84_SOURCE.a + alt;
  const { v: vc, period } = circularOrbit(WGS84_SOURCE.GM, r0);
  const hs = [8, 4, 2, 1, 0.5];
  const errs: number[] = [];
  const drifts: number[] = [];
  let energyTrace: { t: number[]; e: number[] } = { t: [], e: [] };
  for (const h of hs) {
    const r0ecef = ecefOf(0, alt);
    const k = new RocketKernel();
    let v = k.reset(sphereVehicle(), scenario(vacuum(), 0, alt, [0, vc, 0], h), new NullController());
    const s0 = absoluteState(v, r0ecef);
    const eps = (s: number[]) => 0.5 * (s[3]! ** 2 + s[4]! ** 2 + s[5]! ** 2) - WGS84_MU / Math.hypot(s[0]!, s[1]!, s[2]!);
    const e0 = eps(s0);
    const nFrames = Math.floor(period / h);
    let maxDrift = 0;
    const tr = { t: [] as number[], e: [] as number[] };
    for (let i = 0; i < nFrames; i += 1) {
      v = k.step_frame(h);
      const d = Math.abs((eps(absoluteState(v, r0ecef)) - e0) / e0);
      if (d > maxDrift) maxDrift = d;
      if (h === 2 && i % 10 === 0) {
        tr.t.push((i + 1) * h);
        tr.e.push(Math.max(d, 1e-18));
      }
    }
    const rest = period - nFrames * h;
    if (rest > 1e-9) v = k.step_frame(rest);
    const s = absoluteState(v, r0ecef);
    errs.push(Math.hypot(s[0]! - s0[0]!, s[1]! - s0[1]!, s[2]! - s0[2]!));
    drifts.push(maxDrift);
    if (h === 2) energyTrace = tr;
  }
  const rows: VerifRow[] = [];
  rows.push({ label: tr('Orbite de référence : r₀ = a + 400 km, v_c, période T', 'Reference orbit: r₀ = a + 400 km, v_c, period T'), value: `r₀ = ${fix(r0, 0)} m ; v_c = ${fix(vc, 3)} m/s ; T = ${fix(period, 3)} s`, reference: tr('Kepler (solution exacte du cercle)', 'Kepler (exact circular solution)'), verdict: 'info' });
  for (let i = 0; i < 3; i += 1) {
    const p = observedOrder(hs[i]!, errs[i]!, hs[i + 1]!, errs[i + 1]!);
    rows.push(rowBand(tr(`Ordre observé, pas ${hs[i]} s → ${hs[i + 1]} s`, `Observed order, step ${hs[i]} s → ${hs[i + 1]} s`), p, 3.8, 4.2, tr('RK4 : erreur globale en O(h⁴) (V7)', 'RK4: global error O(h⁴) (V7)')));
  }
  rows.push({ label: tr('Pas 1 s → 0,5 s', 'Step 1 s → 0.5 s'), value: tr(`erreur ${sci(errs[3]!)} m → ${sci(errs[4]!)} m`, `error ${sci(errs[3]!)} m → ${sci(errs[4]!)} m`), reference: tr('plancher d\'arrondi attendu (~10⁻⁹ m par opération sur 6,8×10⁶ m)', 'expected round-off floor (~10⁻⁹ m per operation on 6.8×10⁶ m)'), verdict: 'info' });
  rows.push(rowMax(tr('Erreur de position après 1 période, pas 0,5 s', 'Position error after 1 period, 0.5 s step'), errs[4]!, 1e-5, 'm'));
  rows.push(rowMax(tr('Dérive relative d\'énergie max, pas 8 s (le pire)', 'Max relative energy drift, 8 s step (worst case)'), drifts[0]!, 1e-9, ''));
  const charts: VerifChart[] = [
    {
      title: tr('Erreur de position après 1 période selon le pas (échelle log-log)', 'Position error after 1 period vs step size (log-log scale)'),
      xLabel: tr('pas h [s]', 'step h [s]'),
      yLabel: tr('erreur [m]', 'error [m]'),
      xLog: true,
      yLog: true,
      series: [
        { name: tr('noyau', 'kernel'), x: hs, y: errs, markers: true },
        { name: tr('pente 4 (référence théorique)', 'slope 4 (theoretical reference)'), x: hs, y: hs.map((h) => errs[0]! * (h / hs[0]!) ** 4), dashed: true },
      ],
      note: tr('Une droite de pente 4 : l\'erreur est divisée par 16 quand le pas est divisé par 2. Le dernier point rejoint le plancher d\'arrondi.', 'A straight line of slope 4: the error is divided by 16 when the step is halved. The last point reaches the round-off floor.'),
    },
    {
      title: tr('Dérive relative de l\'énergie spécifique au cours de l\'orbite (pas 2 s)', 'Relative drift of specific energy over the orbit (2 s step)'),
      xLabel: 't [s]',
      yLabel: '|ΔE/E|',
      yLog: true,
      series: [{ name: tr('noyau, pas 2 s', 'kernel, 2 s step'), x: energyTrace.t, y: energyTrace.e }],
    },
  ];
  return finish('int-orbite-rk4', t0, rows, charts);
}

function runIntegrationHand(): VerifResult {
  const t0 = performance.now();
  const alt = 400_000;
  const r0 = WGS84_SOURCE.a + alt;
  const { v, period } = circularOrbit(WGS84_SOURCE.GM, r0);
  const steps = [
    String.raw`r_0 = a + h = ${WGS84_SOURCE.a} + ${alt} = ${r0}\ \text{m}`,
    String.raw`v_c = \sqrt{\mu / r_0} = \sqrt{${WGS84_SOURCE.GM.toExponential(9)} / ${r0}} = ${v.toFixed(3)}\ \text{m/s}`,
    String.raw`T = 2\pi\sqrt{r_0^3/\mu} = ${period.toFixed(3)}\ \text{s}`,
    tr(String.raw`\text{après } T,\ \text{le point matériel doit revenir à sa position initiale : l'écart mesuré est l'erreur d'intégration.}`, String.raw`\text{after } T,\ \text{the point mass must return to its initial position: the measured gap is the integration error.}`),
  ];
  const rows: VerifRow[] = [{ label: tr('v_c et T calculés à la main (ci-dessus)', 'v_c and T computed by hand (above)'), value: `${fix(v, 3)} m/s ; ${fix(period, 3)} s`, reference: tr('identiques à ceux de l\'épreuve précédente', 'identical to those of the previous test'), verdict: 'info' }];
  return finish('int-calcul-main', t0, rows, [], steps);
}

// ---------------------------------------------------------------------------------------------- 2 : Terre
function runEarthConstants(): VerifResult {
  const t0 = performance.now();
  const d = wgs84Derived();
  const rows: VerifRow[] = [];
  const relRow = (label: string, code: number, src: number, tol: number, ref: string): void => {
    rows.push({ ...rowMax(label, (code - src) / src, tol, tr('(relatif)', '(relative)'), `${ref} : ${src}`), value: tr(`code ${code} — écart relatif ${sci((code - src) / src)}`, `code ${code} — relative error ${sci((code - src) / src)}`) });
  };
  relRow(tr('Demi-grand axe a (tableau 3.1, p. 3-5)', 'Semi-major axis a (table 3.1, p. 3-5)'), WGS84_RE, WGS84_PRIMARY.a, 1e-12, 'V1');
  relRow(tr('Inverse de l\'aplatissement 1/f (tableau 3.1)', 'Inverse flattening 1/f (table 3.1)'), 1 / WGS84_F, WGS84_PRIMARY.invF, 1e-12, 'V1');
  relRow(tr('Vitesse de rotation Ω (tableau 3.1)', 'Rotation rate Ω (table 3.1)'), WGS84_OMEGA_E, WGS84_PRIMARY.omega, 1e-12, 'V1');
  relRow(tr('Constante gravitationnelle GM (tableau 3.1, atmosphère comprise)', 'Gravitational constant GM (table 3.1, atmosphere included)'), WGS84_MU, WGS84_PRIMARY.GM, 1e-12, 'V1');
  relRow(tr('Demi-petit axe b (dérivé ; tableau 3.3, p. 3-7, 11 chiffres)', 'Semi-minor axis b (derived; table 3.3, p. 3-7, 11 digits)'), WGS84_RP, WGS84_PRIMARY.b, 1e-10, 'V1');
  relRow(tr('Excentricité au carré e² (dérivée ; tableau 3.3, 12 chiffres)', 'Squared eccentricity e² (derived; table 3.3, 12 digits)'), WGS84_E2, WGS84_PRIMARY.e2, 1e-10, 'V1');
  {
    const m = (WGS84_OMEGA_E ** 2 * WGS84_RE ** 2 * WGS84_RP) / WGS84_MU;
    relRow(tr('m = ω²a²b/GM calculé avec les constantes du noyau (tableau 3.4)', 'm = ω²a²b/GM computed with the kernel constants (table 3.4)'), m, WGS84_PRIMARY.m, 1e-9, 'V1');
  }
  relRow(tr('Ω imprimé par V14 (« 7292115×10⁻¹¹ rad/s », cite TR8350.2 table 3.1)', 'Ω printed by V14 (“7292115×10⁻¹¹ rad/s”, cites TR8350.2 table 3.1)'), WGS84_OMEGA_E, WGS84_DEFINING_V14.omega, 1e-12, 'V14');
  relRow(tr('GM imprimé par V14 (« 3986004.418×10⁸ m³/s² »)', 'GM printed by V14 (“3986004.418×10⁸ m³/s²”)'), WGS84_MU, WGS84_DEFINING_V14.GM, 1e-12, 'V14');
  rows.push({
    ...rowMax(tr('k de la formule de gravité normale : imprimé (tableau 3.4) contre dérivé de γ_e, γ_p, a, b', 'k of the normal gravity formula: printed (table 3.4) vs derived from γ_e, γ_p, a, b'), (WGS84_PRIMARY.k - d.k) / d.k, 1e-7, tr('(relatif)', '(relative)'), tr(`V1 imprime ${WGS84_PRIMARY.k} ; dérivé ${d.k.toPrecision(12)} (arrondi des γ à 11 chiffres) ; V15 imprime la même valeur`, `V1 prints ${WGS84_PRIMARY.k}; derived ${d.k.toPrecision(12)} (γ rounded to 11 digits); V15 prints the same value`)),
    value: tr(`écart relatif ${sci((WGS84_PRIMARY.k - d.k) / d.k)}`, `relative error ${sci((WGS84_PRIMARY.k - d.k) / d.k)}`),
  });
  rows.push({ label: tr('γ_e et γ_p du document primaire (tableau 3.4)', 'γ_e and γ_p of the primary document (table 3.4)'), value: `${WGS84_PRIMARY.gammaE} ; ${WGS84_PRIMARY.gammaP} m/s²`, reference: tr('identiques à ceux de V3/V15 et à ceux de la référence', 'identical to those of V3/V15 and of the reference'), verdict: WGS84_PRIMARY.gammaE === WGS84_SOURCE.gammaE && WGS84_PRIMARY.gammaP === WGS84_SOURCE.gammaP ? 'pass' : 'fail', tolerance: tr('égalité exacte', 'exact equality') });
  const j2Geom = j2FromC20(WGS84_PRIMARY.c20Geometric);
  const j2Orig = j2FromC20(WGS84_PRIMARY.c20Geometric - WGS84_PRIMARY.c20GeometricOriginalDelta);
  const j2Egm = j2FromC20(WGS84_PRIMARY.c20DynamicEgm96);
  relRow(tr('Cohérence interne de V1 : J₂ = −√5·C̄₂,₀ appliqué au C̄₂,₀ WGS 84 ORIGINAL (tableau 3.3 + 7,5015×10⁻¹¹) contre GRS 80 « 108263×10⁻⁸ »', 'Internal consistency of V1: J₂ = −√5·C̄₂,₀ applied to the ORIGINAL WGS 84 C̄₂,₀ (table 3.3 + 7.5015×10⁻¹¹) vs GRS 80 “108263×10⁻⁸”'), j2Orig, GRS80_SOURCE.j2, 2e-8, tr('V1 p. 3-6 et V16 : valide la conversion C̄₂,₀ ↔ J₂ ; tolérance = demi-unité du dernier chiffre du C̄₂,₀ original (−484,16685×10⁻⁶, 8 chiffres : 1,0×10⁻⁸ en relatif)', 'V1 p. 3-6 and V16: validates the C̄₂,₀ ↔ J₂ conversion; tolerance = half a unit of the last digit of the original C̄₂,₀ (−484.16685×10⁻⁶, 8 digits: 1.0×10⁻⁸ relative)'));
  relRow(tr('J₂ du noyau contre GRS 80 imprimé « 108263×10⁻⁸ »', 'Kernel J₂ vs printed GRS 80 “108263×10⁻⁸”'), WGS84_J2, GRS80_SOURCE.j2, 1e-12, 'V16');
  rows.push({
    ...rowMax(tr('J₂ du noyau contre le J₂ géométrique WGS-84 : −√5 × C̄₂,₀ du tableau 3.3 de V1', 'Kernel J₂ vs the WGS-84 geometric J₂: −√5 × C̄₂,₀ of table 3.3 of V1'), (WGS84_J2 - j2Geom) / j2Geom, 1e-6, tr('(relatif)', '(relative)'), tr(`J₂ géométrique WGS-84 = ${j2Geom.toPrecision(12)}`, `WGS-84 geometric J₂ = ${j2Geom.toPrecision(12)}`)),
    value: tr(`écart relatif ${sci((WGS84_J2 - j2Geom) / j2Geom)}`, `relative error ${sci((WGS84_J2 - j2Geom) / j2Geom)}`),
  });
  rows.push({
    ...rowMax(tr('J₂ du noyau contre le J₂ dynamique EGM96 : −√5 × C̄₂,₀ du tableau 5.1 de V1', 'Kernel J₂ vs the EGM96 dynamic J₂: −√5 × C̄₂,₀ of table 5.1 of V1'), (WGS84_J2 - j2Egm) / j2Egm, 1e-5, tr('(relatif)', '(relative)'), tr(`J₂ dynamique EGM96 = ${j2Egm.toPrecision(12)} ; V1 recommande cette valeur pour la détermination d'orbite, pas pour l'ellipsoïde`, `EGM96 dynamic J₂ = ${j2Egm.toPrecision(12)}; V1 recommends this value for orbit determination, not for the ellipsoid`)),
    value: tr(`écart relatif ${sci((WGS84_J2 - j2Egm) / j2Egm)}`, `relative error ${sci((WGS84_J2 - j2Egm) / j2Egm)}`),
  });

  const j2Wgs84 = j2FromDefiningParameters(WGS84_DEFINING_V14.a, 1 / WGS84_DEFINING_V14.invF, WGS84_DEFINING_V14.GM, WGS84_DEFINING_V14.omega);
  const j2Grs80 = j2FromDefiningParameters(GRS80_SOURCE.a, GRS80_SOURCE.f, GRS80_SOURCE.GM, GRS80_SOURCE.omega);
  rows.push({
    ...rowMax(tr('Méthode de dérivation de J₂ : GRS 80 recalculé à partir de (a, f, GM, ω) contre « 108263×10⁻⁸ » imprimé', 'J₂ derivation method: GRS 80 recomputed from (a, f, GM, ω) vs printed “108263×10⁻⁸”'), (j2Grs80 - GRS80_SOURCE.j2) / GRS80_SOURCE.j2, 1e-9, tr('(relatif)', '(relative)'), tr(`recalculé ${j2Grs80.toPrecision(12)} — valide la formule de Heiskanen–Moritz sur un cas imprimé`, `recomputed ${j2Grs80.toPrecision(12)} — validates the Heiskanen–Moritz formula on a printed case`)),
    value: tr(`écart relatif ${sci((j2Grs80 - GRS80_SOURCE.j2) / GRS80_SOURCE.j2)}`, `relative error ${sci((j2Grs80 - GRS80_SOURCE.j2) / GRS80_SOURCE.j2)}`),
  });
  rows.push({
    ...rowMax(tr('J₂ déduit des paramètres définissants (formule H&M) contre −√5·C̄₂,₀ du tableau 3.3 de V1', 'J₂ derived from the defining parameters (H&M formula) vs −√5·C̄₂,₀ of table 3.3 of V1'), (j2Wgs84 - j2Geom) / j2Geom, 1e-9, tr('(relatif)', '(relative)'), tr(`déduit ${j2Wgs84.toPrecision(12)} ; imprimé (converti) ${j2Geom.toPrecision(12)} — valide la dérivation sur le document primaire`, `derived ${j2Wgs84.toPrecision(12)}; printed (converted) ${j2Geom.toPrecision(12)} — validates the derivation on the primary document`)),
    value: tr(`écart relatif ${sci((j2Wgs84 - j2Geom) / j2Geom)}`, `relative error ${sci((j2Wgs84 - j2Geom) / j2Geom)}`),
  });
  rows.push({
    label: tr('Autres J₂ lus (non WGS-84)', 'Other J₂ values read (non WGS-84)'),
    value: J2_CANDIDATES.slice(1).map((c) => `${c.valeur} (${c.id})`).join(' ; '),
    reference: tr('JGM-3 et exemple de V5 : modèles ou exemples différents, donnés pour mémoire', 'JGM-3 and the V5 example: different models or examples, given for reference'),
    verdict: 'info',
  });
  return finish('terre-constantes', t0, rows, []);
}

function runGeodesy(): VerifResult {
  const t0 = performance.now();
  const o = new Float64Array(3);
  const g = { latRad: 0, lonRad: 0, altM: 0 };
  const alts = [0, 400_000, 36_000_000];
  const lats: number[] = [];
  for (let l = -90; l <= 90; l += 2) lats.push(l);
  let worst = 0;
  const series: ChartSeries[] = alts.map((alt) => {
    const ys = lats.map((l) => {
      geodeticToEcef(l * DEG_TO_RAD, 0.3, alt, o);
      ecefToGeodetic(o[0]!, o[1]!, o[2]!, g);
      const e = Math.max(Math.abs(g.altM - alt), Math.abs(g.latRad - l * DEG_TO_RAD) * 6.4e6, 1e-13);
      if (e > worst) worst = e;
      return e;
    });
    return { name: tr(`altitude ${alt / 1000} km`, `altitude ${alt / 1000} km`), x: lats, y: ys };
  });
  const rows = [rowMax(tr('Aller-retour (lat, lon, alt) → ECEF → (lat, lon, alt), pire écart', 'Round trip (lat, lon, alt) → ECEF → (lat, lon, alt), worst error'), worst, 1e-6, 'm', tr('identité mathématique : la composition doit rendre le point de départ', 'mathematical identity: the composition must return the starting point'))];
  const charts: VerifChart[] = [{ title: tr('Erreur de l\'aller-retour géodésique selon la latitude', 'Geodetic round-trip error vs latitude'), xLabel: tr('latitude [°]', 'latitude [°]'), yLabel: tr('erreur [m]', 'error [m]'), yLog: true, series, note: tr('Les pôles (±90°) sont inclus : c\'est là que la conversion directe est la plus fragile.', 'The poles (±90°) are included: this is where the direct conversion is most fragile.') }];
  return finish('terre-geodesie', t0, rows, charts);
}

function runNedMatrix(): VerifResult {
  const t0 = performance.now();
  const m = new Float64Array(9);
  let worstRow = 0;
  let worstOrtho = 0;
  let worstDet = 0;
  const latsDeg: number[] = [];
  const errByLat: number[] = [];
  for (let lat = -89; lat <= 89; lat += 4) {
    let worstHere = 0;
    for (let lon = -180; lon <= 180; lon += 30) {
      const la = lat * DEG_TO_RAD;
      const lo = lon * DEG_TO_RAD;
      dcmEcefToNed(la, lo, m);
      const ref = nedFromGeometry(la, lo);
      for (let r = 0; r < 3; r += 1) {
        worstHere = Math.max(worstHere, Math.hypot(m[3 * r]! - ref[3 * r]!, m[3 * r + 1]! - ref[3 * r + 1]!, m[3 * r + 2]! - ref[3 * r + 2]!));
      }
      for (let i = 0; i < 3; i += 1) {
        for (let j = 0; j < 3; j += 1) {
          const dot = m[3 * i]! * m[3 * j]! + m[3 * i + 1]! * m[3 * j + 1]! + m[3 * i + 2]! * m[3 * j + 2]!;
          worstOrtho = Math.max(worstOrtho, Math.abs(dot - (i === j ? 1 : 0)));
        }
      }
      const det = m[0]! * (m[4]! * m[8]! - m[5]! * m[7]!) - m[1]! * (m[3]! * m[8]! - m[5]! * m[6]!) + m[2]! * (m[3]! * m[7]! - m[4]! * m[6]!);
      worstDet = Math.max(worstDet, Math.abs(det - 1));
    }
    worstRow = Math.max(worstRow, worstHere);
    latsDeg.push(lat);
    errByLat.push(Math.max(worstHere, 1e-16));
  }
  const rows = [
    rowMax(tr('Lignes Nord, Est, Bas du noyau contre la construction géométrique (tangentes méridien et parallèle, normale de l\'ellipsoïde), pire écart vectoriel', 'Kernel North, East, Down rows vs the geometric construction (meridian and parallel tangents, ellipsoid normal), worst vector error'), worstRow, 1e-8, '', tr('grille 45 latitudes (−89° à 89°) × 13 longitudes ; dérivées numériques au pas 10⁻⁶ rad', 'grid of 45 latitudes (−89° to 89°) × 13 longitudes; numerical derivatives with a 10⁻⁶ rad step')),
    rowMax(tr('Orthonormalité : max |C Cᵀ − I|', 'Orthonormality: max |C Cᵀ − I|'), worstOrtho, 1e-14, ''),
    rowMax(tr('Orientation directe : |det C − 1|', 'Right-handed orientation: |det C − 1|'), worstDet, 1e-14, ''),
  ];
  const charts: VerifChart[] = [{ title: tr('Écart de la matrice Nord-Est-Bas du noyau à la construction géométrique, selon la latitude', 'Deviation of the kernel North-East-Down matrix from the geometric construction vs latitude'), xLabel: tr('latitude [°]', 'latitude [°]'), yLabel: tr('écart [-]', 'error [-]'), yLog: true, series: [{ name: tr('pire écart sur 13 longitudes', 'worst error over 13 longitudes'), x: latsDeg, y: errByLat }], note: tr('La verticale est la normale géodésique (non la direction du centre de la Terre) : l\'écart avec la verticale géocentrique atteint 0,19° vers 45°, et la matrice du noyau doit suivre la normale.', 'The vertical is the geodetic normal (not the direction to the Earth\'s center): the deviation from the geocentric vertical reaches 0.19° near 45°, and the kernel matrix must follow the normal.') }];
  return finish('terre-matrice-ned', t0, rows, charts);
}

function runEarthGravity(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  // A. formule fermée contre le gradient numérique du potentiel
  const pts: [number, number][] = [[0, 0], [28.5, 0], [45, 0], [89, 0], [51.6, 4e5], [10, 3.6e7]];
  const gOut = new Float64Array(3);
  const relErr: number[] = [];
  for (const [lat, alt] of pts) {
    const p = ecefOf(lat, alt);
    gravityJ2Eci(p[0], p[1], p[2], gOut);
    const num = gradientNumeric((x, y, z) => potentialJ2(x, y, z, WGS84_SOURCE.GM, WGS84_J2, WGS84_SOURCE.a), p[0], p[1], p[2], 1.0);
    relErr.push(Math.hypot(gOut[0]! - num[0], gOut[1]! - num[1], gOut[2]! - num[2]) / Math.hypot(num[0], num[1], num[2]));
  }
  rows.push(rowMax(tr('Formule fermée du noyau contre ∇U (différences finies), pire des 6 points', 'Kernel closed-form formula vs ∇U (finite differences), worst of the 6 points'), Math.max(...relErr), 1e-6, tr('(relatif)', '(relative)'), tr('V6 : potentiel zonal J₂ ; points de la surface à l\'orbite géostationnaire', 'V6: zonal J₂ potential; points from the surface to geostationary orbit')));
  // B. pesanteur effective contre Somigliana
  const lats: number[] = [];
  for (let l = 0; l <= 90; l += 5) lats.push(l);
  const res = lats.map((l) => {
    const p = ecefOf(l, 0);
    gravityJ2Eci(p[0], p[1], p[2], gOut);
    const ax = gOut[0]! + WGS84_SOURCE.omega ** 2 * p[0];
    const ay = gOut[1]! + WGS84_SOURCE.omega ** 2 * p[1];
    return Math.hypot(ax, ay, gOut[2]!) - somiglianaGravity(l * DEG_TO_RAD);
  });
  const maxRes = Math.max(...res.map(Math.abs));
  rows.push(rowMax(tr('Pesanteur effective (gravité J₂ + centrifuge) moins Somigliana, pire latitude', 'Effective gravity (J₂ gravity + centrifugal) minus Somigliana, worst latitude'), maxRes, 2e-4, 'm/s²', tr('V3 : γ_e = 9,7803253359 ; γ_p = 9,8321849378. Limite physique : J₃, J₄ absents du noyau', 'V3: γ_e = 9.7803253359; γ_p = 9.8321849378. Physical limit: J₃, J₄ absent from the kernel')));
  const charts: VerifChart[] = [
    { title: tr('Écart du noyau à la formule de Somigliana selon la latitude', 'Kernel deviation from the Somigliana formula vs latitude'), xLabel: tr('latitude [°]', 'latitude [°]'), yLabel: tr('g_noyau − g_Somigliana [m/s²]', 'g_kernel − g_Somigliana [m/s²]'), series: [{ name: tr('résidu', 'residual'), x: lats, y: res, markers: true }, { name: tr('tolérance +', 'tolerance +'), x: [0, 90], y: [2e-4, 2e-4], dashed: true }, { name: tr('tolérance −', 'tolerance −'), x: [0, 90], y: [-2e-4, -2e-4], dashed: true }], note: tr('Le résidu est structuré (il croît vers le pôle) : c\'est la troncature du modèle J₂ seul, pas un bruit.', 'The residual is structured (it grows toward the pole): it is the truncation of the J₂-only model, not noise.') },
    { title: tr('Écart relatif de la formule fermée au gradient du potentiel (6 points)', 'Relative deviation of the closed-form formula from the potential gradient (6 points)'), xLabel: tr('indice du point', 'point index'), yLabel: tr('écart relatif', 'relative error'), yLog: true, series: [{ name: tr('écart', 'error'), x: relErr.map((_, i) => i + 1), y: relErr.map((e) => Math.max(e, 1e-16)), markers: true }] },
  ];
  return finish('terre-gravite-j2', t0, rows, charts);
}

function runNodalPrecession(): VerifResult {
  const t0 = performance.now();
  const alt = 500_000;
  const r0 = WGS84_SOURCE.a + alt;
  const inc = 51.6 * DEG_TO_RAD;
  const { v: vc, period } = circularOrbit(WGS84_SOURCE.GM, r0);
  const raan = (s: number[]) => Math.atan2(s[1]! * s[5]! - s[2]! * s[4]!, -(s[2]! * s[3]! - s[0]! * s[5]!));
  const run = (j2: boolean, nOrb: number, sampleEvery: number) => {
    const r0e = ecefOf(0, alt);
    const k = new RocketKernel();
    let v = k.reset(sphereVehicle(), scenario(vacuum({ earthJ2: j2 }), 0, alt, [vc * Math.sin(inc), vc * Math.cos(inc), 0], 2), new NullController());
    const o0 = raan(absoluteState(v, r0e));
    const t: number[] = [0];
    const d: number[] = [0];
    const nF = Math.round((nOrb * period) / 2);
    for (let i = 1; i <= nF; i += 1) {
      v = k.step_frame(2);
      if (i % sampleEvery === 0 || i === nF) {
        t.push(i * 2);
        d.push(((raan(absoluteState(v, r0e)) - o0) / DEG_TO_RAD));
      }
    }
    return { t, d, total: nF * 2 };
  };
  const on = run(true, 15, 30);
  const off = run(false, 3, 100);
  const theory = nodalRegressionRate(WGS84_MU, r0, 0, inc, WGS84_J2, WGS84_RE) / DEG_TO_RAD; // °/s
  const simRate = on.d[on.d.length - 1]! / on.total;
  const rel = (simRate - theory) / theory;
  const rows: VerifRow[] = [
    { label: tr('Dérive du nœud simulée avec J₂ (15 orbites, 500 km, i = 51,6°)', 'Node drift simulated with J₂ (15 orbits, 500 km, i = 51.6°)'), value: tr(`${fix(simRate * 86400, 4)} °/jour`, `${fix(simRate * 86400, 4)} °/day`), reference: tr(`théorie séculaire (V5) : ${fix(theory * 86400, 4)} °/jour`, `secular theory (V5): ${fix(theory * 86400, 4)} °/day`), verdict: 'info' },
    rowMax(tr('Écart relatif simulation / théorie séculaire', 'Relative error simulation / secular theory'), rel, 0.01, tr('(relatif)', '(relative)'), tr('les termes périodiques non séculaires expliquent un écart de l\'ordre du 10⁻³', 'the non-secular periodic terms explain an error of the order of 10⁻³')),
    rowMax(tr('Dérive du nœud avec J₂ coupé (3 orbites)', 'Node drift with J₂ switched off (3 orbits)'), (off.d[off.d.length - 1]! / off.total) * 86400, 1e-6, tr('°/jour', '°/day'), tr('interrupteur earthJ2 = faux : l\'effet doit disparaître', 'earthJ2 switch = false: the effect must vanish')),
  ];
  // exemple chiffré imprimé dans la source V5 : a = 7 178 137 m, i = 56°, J2 = 1,08262668e-3 → −3,683 °/jour
  const ex = (nodalRegressionRate(WGS84_SOURCE.GM, 7_178_137, 0, 56 * DEG_TO_RAD, 1.08262668e-3, 6_378_137) / DEG_TO_RAD) * 86400;
  rows.push(rowMax(tr('Exemple chiffré de la source V5 : écart avec −3,683 °/jour imprimé', 'Numerical example from source V5: deviation from the printed −3.683 °/day'), ex - -3.683, 0.002, tr('°/jour', '°/day'), tr('la source arrondit ω_p à 7,44×10⁻⁷ rad/s avant de convertir', 'the source rounds ω_p to 7.44×10⁻⁷ rad/s before converting')));
  const charts: VerifChart[] = [
    {
      title: tr('Déplacement du nœud ascendant au cours de 15 orbites', 'Ascending node shift over 15 orbits'),
      xLabel: 't [h]',
      yLabel: 'ΔΩ [°]',
      series: [
        { name: tr('noyau (J₂ activé)', 'kernel (J₂ on)'), x: on.t.map((s) => s / 3600), y: on.d },
        { name: tr('théorie séculaire', 'secular theory'), x: on.t.map((s) => s / 3600), y: on.t.map((s) => theory * s), dashed: true },
      ],
    },
    {
      title: tr('Résidu noyau − théorie séculaire', 'Residual kernel − secular theory'),
      xLabel: 't [h]',
      yLabel: tr('ΔΩ_noyau − ΔΩ_théorie [°]', 'ΔΩ_kernel − ΔΩ_theory [°]'),
      series: [{ name: tr('résidu', 'residual'), x: on.t.map((s) => s / 3600), y: on.d.map((dd, i) => dd - theory * on.t[i]!) }],
      note: tr('L\'oscillation à la période orbitale (et son double) est la signature des termes périodiques de J₂, que la formule séculaire moyenne.', 'The oscillation at the orbital period (and its double) is the signature of the periodic J₂ terms, which the secular formula averages out.'),
    },
  ];
  return finish('terre-precession-j2', t0, rows, charts);
}

function runCoriolisDrop(): VerifResult {
  const t0 = performance.now();
  const latDeg = 45;
  const h0 = 1000;
  const dt = 0.05;
  const kernelDrop = (rotation: boolean) => {
    const k = new RocketKernel();
    let v = k.reset(sphereVehicle(), scenario(vacuum({ earthJ2: true, earthRotation: rotation }), latDeg, h0, [0, 0, 0], 0.01), new NullController());
    const T = [0];
    const E = [0];
    const N = [0];
    let prevAlt = h0;
    let prevE = 0;
    let prevN = 0;
    let t = 0;
    for (let guard = 0; guard < 2000; guard += 1) {
      prevAlt = v.diag[DIAG_INDEX.ALT_M]!;
      prevE = v.diag[DIAG_INDEX.V_NED_E]!;
      prevN = v.diag[DIAG_INDEX.V_NED_N]!;
      v = k.step_frame(dt);
      t += dt;
      const a = v.diag[DIAG_INDEX.ALT_M]!;
      if (a <= 0) {
        const s = prevAlt / (prevAlt - a);
        const tc = t - dt + s * dt;
        T.push(tc);
        E.push(prevE + s * (v.diag[DIAG_INDEX.V_NED_E]! - prevE));
        N.push(prevN + s * (v.diag[DIAG_INDEX.V_NED_N]! - prevN));
        return { T, E, N, tContact: tc };
      }
      T.push(t);
      E.push(v.diag[DIAG_INDEX.V_NED_E]!);
      N.push(v.diag[DIAG_INDEX.V_NED_N]!);
    }
    throw new Error(tr('chute sans contact', 'drop without contact'));
  };
  const on = kernelDrop(true);
  const off = kernelDrop(false);
  const ref = dropInRotatingFrame(latDeg * DEG_TO_RAD, h0, WGS84_SOURCE.omega, 0.001);
  const gMean = somiglianaGravity(latDeg * DEG_TO_RAD) - 3.086e-6 * h0 / 2;
  const first = eastVelocityFirstOrder(WGS84_SOURCE.omega, gMean, latDeg * DEG_TO_RAD, ref.tContact);
  const relE = (on.E[on.E.length - 1]! - ref.vEastContact) / ref.vEastContact;
  const northOff = off.N[off.N.length - 1]!;
  const northOffPred = centrifugalNorthDrift(latDeg * DEG_TO_RAD, h0 / 2, WGS84_SOURCE.omega, off.tContact);
  const interp = (xs: number[], ys: number[], x: number) => {
    let i = 1;
    while (i < xs.length - 1 && xs[i]! < x) i += 1;
    const f = (x - xs[i - 1]!) / (xs[i]! - xs[i - 1]!);
    return ys[i - 1]! + f * (ys[i]! - ys[i - 1]!);
  };
  const rows: VerifRow[] = [
    { label: tr('Durée de chute : noyau (rotation ON) / repère tournant', 'Fall duration: kernel (rotation ON) / rotating frame'), value: `${fix(on.tContact, 4)} s / ${fix(ref.tContact, 4)} s`, verdict: 'info' },
    rowMax(tr('Vitesse vers l\'Est au contact : noyau contre repère tournant (écart relatif)', 'Eastward velocity at contact: kernel vs rotating frame (relative error)'), relE, 5e-4, tr('(relatif)', '(relative)'), tr(`noyau ${sci(on.E[on.E.length - 1]!, 4)} m/s ; repère tournant ${sci(ref.vEastContact, 4)} m/s`, `kernel ${sci(on.E[on.E.length - 1]!, 4)} m/s; rotating frame ${sci(ref.vEastContact, 4)} m/s`)),
    rowMax(tr('Formule de premier ordre ω g cos φ t² contre le repère tournant (écart relatif)', 'First-order formula ω g cos φ t² vs rotating frame (relative error)'), (first - ref.vEastContact) / ref.vEastContact, 1e-2, tr('(relatif)', '(relative)'), tr(`formule : ${sci(first, 4)} m/s ; le premier ordre néglige des termes en Ω²`, `formula: ${sci(first, 4)} m/s; the first order neglects Ω² terms`)),
    rowMax(tr('Vitesse vers le Nord, rotation ON (la verticale géodésique est la pesanteur effective)', 'Northward velocity, rotation ON (the geodetic vertical is the effective gravity)'), on.N[on.N.length - 1]!, 1e-3, 'm/s', tr('doit rester ≈ 0', 'must remain ≈ 0')),
    rowMax(
      tr('Sensibilité de la référence au gradient en air libre (3,0851 à 3,0877×10⁻⁶ s⁻² imprimés en V15), écart relatif sur v_Est', 'Sensitivity of the reference to the free-air gradient (3.0851 to 3.0877×10⁻⁶ s⁻² printed in V15), relative error on v_East'),
      (() => {
        const v = FREE_AIR_GRADIENTS_PRINTED.map((g) => dropInRotatingFrame(latDeg * DEG_TO_RAD, h0, WGS84_SOURCE.omega, 0.002, g).vEastContact);
        return (Math.max(...v) - Math.min(...v)) / ref.vEastContact;
      })(),
      1e-5,
      tr('(relatif)', '(relative)'),
      tr('la valeur 3,086×10⁻⁶ utilisée est la valeur usuelle, absente des pages lues : son choix n\'influence pas le résultat', 'the 3.086×10⁻⁶ value used is the usual one, absent from the pages read: its choice does not affect the result'),
    ),
    { label: tr('Interrupteur earthRotation = faux : vitesse Est', 'earthRotation switch = false: East velocity'), value: `${sci(off.E[off.E.length - 1]!)} m/s`, reference: tr('doit être nulle', 'must be zero'), verdict: Math.abs(off.E[off.E.length - 1]!) < 1e-9 ? 'pass' : 'fail', tolerance: '≤ 1e-9 m/s' },
    rowMax(tr('Interrupteur earthRotation = faux : dérive Nord mesurée contre ω² p sin φ · t prédit (écart relatif)', 'earthRotation switch = false: measured North drift vs predicted ω² p sin φ · t (relative error)'), (northOff - northOffPred) / northOffPred, 0.02, tr('(relatif)', '(relative)'), tr(`mesure ${fix(northOff, 4)} m/s ; prédiction ${fix(northOffPred, 4)} m/s — ce n\'est pas un bogue : sans rotation il n\'y a plus de force centrifuge`, `measured ${fix(northOff, 4)} m/s; prediction ${fix(northOffPred, 4)} m/s — this is not a bug: without rotation there is no more centrifugal force`)),
  ];
  const tt = on.T;
  const refAtT = tt.map((t) => interp(ref.t, ref.vEast, Math.min(t, ref.tContact)));
  const charts: VerifChart[] = [
    {
      title: tr('Vitesse vers l\'Est pendant la chute de 1 000 m à 45° de latitude', 'Eastward velocity during a 1,000 m drop at 45° latitude'),
      xLabel: 't [s]',
      yLabel: tr('v_Est [m/s]', 'v_East [m/s]'),
      series: [
        { name: tr('noyau (inertiel), rotation ON', 'kernel (inertial), rotation ON'), x: tt, y: on.E },
        { name: tr('repère tournant (référence)', 'rotating frame (reference)'), x: ref.t, y: ref.vEast, dashed: true },
        { name: tr('noyau, rotation OFF', 'kernel, rotation OFF'), x: off.T, y: off.E },
      ],
    },
    {
      title: tr('Résidu noyau − repère tournant sur la vitesse Est', 'Residual kernel − rotating frame on East velocity'),
      xLabel: 't [s]',
      yLabel: tr('écart [m/s]', 'error [m/s]'),
      series: [{ name: tr('résidu', 'residual'), x: tt, y: on.E.map((e, i) => e - refAtT[i]!) }],
      note: tr('Le résidu final inclut la petite différence de durée de chute (interpolation au contact) : ordre 10⁻⁵ m/s.', 'The final residual includes the small difference in fall duration (interpolation at contact): order 10⁻⁵ m/s.'),
    },
  ];
  return finish('terre-coriolis-chute', t0, rows, charts);
}

function runEarthHand(): VerifResult {
  const t0 = performance.now();
  const lat = 45 * DEG_TO_RAD;
  const s2 = Math.sin(lat) ** 2;
  const d = wgs84Derived();
  const num = 1 + d.k * s2;
  const den = Math.sqrt(1 - d.e2 * s2);
  const gS = somiglianaGravity(lat);
  const p = ecefOf(45, 0);
  const g = new Float64Array(3);
  gravityJ2Eci(p[0], p[1], p[2], g);
  const geff = Math.hypot(g[0]! + WGS84_SOURCE.omega ** 2 * p[0], g[1]! + WGS84_SOURCE.omega ** 2 * p[1], g[2]!);
  const gMean = gS - 3.086e-6 * 500;
  const tFall = Math.sqrt((2 * 1000) / gMean);
  const vE = eastVelocityFirstOrder(WGS84_SOURCE.omega, gMean, lat, tFall);
  const steps = [
    String.raw`\sin^2 45^\circ = ${s2.toFixed(6)}`,
    String.raw`\gamma(45^\circ) = \gamma_e\,\frac{1 + k\sin^2\varphi}{\sqrt{1 - e^2\sin^2\varphi}} = ${WGS84_SOURCE.gammaE}\times\frac{1 + ${d.k.toPrecision(9)}\times${s2.toFixed(3)}}{\sqrt{1 - ${d.e2.toPrecision(9)}\times${s2.toFixed(3)}}} = ${WGS84_SOURCE.gammaE}\times\frac{${num.toFixed(8)}}{${den.toFixed(8)}} = ${gS.toFixed(5)}\ \text{m/s}^2`,
    tr(String.raw`\text{Noyau : } \|\vec g_{J_2} + \omega^2 \vec p\| = ${geff.toFixed(5)}\ \text{m/s}^2 \quad(\text{écart } ${sci(geff - gS, 2)})`, String.raw`\text{Kernel: } \|\vec g_{J_2} + \omega^2 \vec p\| = ${geff.toFixed(5)}\ \text{m/s}^2 \quad(\text{error } ${sci(geff - gS, 2)})`),
    tr(String.raw`\text{Chute libre, } \vec v = (0,0,-g t) :\quad \vec\Omega\times\vec v = \omega\,(0,\cos\varphi,\sin\varphi)\times(0,0,-gt) = (-\omega g t\cos\varphi,\,0,\,0)`, String.raw`\text{Free fall, } \vec v = (0,0,-g t) :\quad \vec\Omega\times\vec v = \omega\,(0,\cos\varphi,\sin\varphi)\times(0,0,-gt) = (-\omega g t\cos\varphi,\,0,\,0)`),
    String.raw`a_E = -2(\vec\Omega\times\vec v)_E = 2\omega g t\cos\varphi \;\Rightarrow\; v_E = \omega g \cos\varphi\, t^2 ,\quad x_E = \tfrac13\,\omega g\cos\varphi\, t^3`,
    String.raw`t = \sqrt{2h/\bar g} = \sqrt{2\times1000/${gMean.toFixed(5)}} = ${tFall.toFixed(3)}\ \text{s}`,
    String.raw`v_E = \omega\,\bar g\cos\varphi\,t^2 = ${WGS84_SOURCE.omega}\times${gMean.toFixed(5)}\times${Math.cos(lat).toFixed(5)}\times${tFall.toFixed(3)}^2 = ${vE.toExponential(4)}\ \text{m/s}`,
  ];
  // --- 2. J₂ à partir du coefficient normalisé du document primaire (V1)
  const j2g = j2FromC20(WGS84_PRIMARY.c20Geometric);
  steps.push(
    tr(String.raw`\textbf{J}_2\ \text{depuis le document primaire :}\quad J_2 = -\sqrt5\,\bar C_{2,0} = \sqrt5\times${(-WGS84_PRIMARY.c20Geometric).toExponential(12)} = ${j2g.toExponential(10)}`, String.raw`\textbf{J}_2\ \text{from the primary document:}\quad J_2 = -\sqrt5\,\bar C_{2,0} = \sqrt5\times${(-WGS84_PRIMARY.c20Geometric).toExponential(12)} = ${j2g.toExponential(10)}`),
    tr(String.raw`\text{Noyau : } J_2 = ${WGS84_J2}\ (\text{GRS 80}) \Rightarrow \text{écart relatif } ${sci((WGS84_J2 - j2g) / j2g, 2)}`, String.raw`\text{Kernel: } J_2 = ${WGS84_J2}\ (\text{GRS 80}) \Rightarrow \text{relative error } ${sci((WGS84_J2 - j2g) / j2g, 2)}`),
  );
  // --- 3. k de la formule de gravité normale
  const dd = wgs84Derived();
  const kd = (dd.b * WGS84_PRIMARY.gammaP - WGS84_PRIMARY.a * WGS84_PRIMARY.gammaE) / (WGS84_PRIMARY.a * WGS84_PRIMARY.gammaE);
  steps.push(
    tr(String.raw`k = \frac{b\,\gamma_p - a\,\gamma_e}{a\,\gamma_e} = \frac{${dd.b.toFixed(4)}\times${WGS84_PRIMARY.gammaP} - ${WGS84_PRIMARY.a}\times${WGS84_PRIMARY.gammaE}}{${WGS84_PRIMARY.a}\times${WGS84_PRIMARY.gammaE}} = ${kd.toPrecision(10)}\quad(\text{imprimé : } ${WGS84_PRIMARY.k})`, String.raw`k = \frac{b\,\gamma_p - a\,\gamma_e}{a\,\gamma_e} = \frac{${dd.b.toFixed(4)}\times${WGS84_PRIMARY.gammaP} - ${WGS84_PRIMARY.a}\times${WGS84_PRIMARY.gammaE}}{${WGS84_PRIMARY.a}\times${WGS84_PRIMARY.gammaE}} = ${kd.toPrecision(10)}\quad(\text{printed: } ${WGS84_PRIMARY.k})`),
  );
  // --- 4. dérive du nœud (exemple 500 km, 51,6°)
  {
    const a500 = WGS84_PRIMARY.a + 500_000;
    const n = Math.sqrt(WGS84_PRIMARY.GM / a500 ** 3);
    const rate = nodalRegressionRate(WGS84_PRIMARY.GM, a500, 0, 51.6 * DEG_TO_RAD, WGS84_J2, WGS84_PRIMARY.a);
    steps.push(
      tr(String.raw`n = \sqrt{\mu/a^3} = ${n.toExponential(5)}\ \text{rad/s}\ ;\quad \dot\Omega = -\tfrac32 J_2\left(\frac{R_e}{a}\right)^2 n\cos i = -1{,}5\times${WGS84_J2}\times${((WGS84_PRIMARY.a / a500) ** 2).toFixed(6)}\times${n.toExponential(4)}\times${Math.cos(51.6 * DEG_TO_RAD).toFixed(5)} = ${((rate * 86400) / DEG_TO_RAD).toFixed(4)}\ °/\text{jour}`, String.raw`n = \sqrt{\mu/a^3} = ${n.toExponential(5)}\ \text{rad/s}\ ;\quad \dot\Omega = -\tfrac32 J_2\left(\frac{R_e}{a}\right)^2 n\cos i = -1.5\times${WGS84_J2}\times${((WGS84_PRIMARY.a / a500) ** 2).toFixed(6)}\times${n.toExponential(4)}\times${Math.cos(51.6 * DEG_TO_RAD).toFixed(5)} = ${((rate * 86400) / DEG_TO_RAD).toFixed(4)}\ °/\text{day}`),
    );
  }
  // --- 5. critère de comparaison aux outils NASA (cas 1, altitude)
  const env1 = getNasaEnvelope('atmos_01');
  if (env1) {
    const sp = Math.max(...env1.envelope_series.map((p) => (p['alt_m'] as { spread: number }).spread));
    steps.push(
      tr(String.raw`\text{Critère NASA : } \max_t\left|x_{\text{noyau}}(t) - \overline{x}_{\text{outils}}(t)\right| \le \max_t\left(\max_{\text{outils}} x - \min_{\text{outils}} x\right)`, String.raw`\text{NASA criterion: } \max_t\left|x_{\text{kernel}}(t) - \overline{x}_{\text{tools}}(t)\right| \le \max_t\left(\max_{\text{tools}} x - \min_{\text{tools}} x\right)`),
      tr(String.raw`\text{Cas 1, altitude : dispersion entre les 6 outils } = ${sp.toExponential(3)}\ \text{m} \;(\text{le noyau s'écarte de la moyenne de moins que cela, voir l'épreuve})`, String.raw`\text{Case 1, altitude: spread between the 6 tools } = ${sp.toExponential(3)}\ \text{m} \;(\text{the kernel deviates from the mean by less than this, see the test})`),
    );
  }
  // --- 6. matrice Nord-Est-Bas à 45° N, 30° E
  {
    const mm = new Float64Array(9);
    dcmEcefToNed(45 * DEG_TO_RAD, 30 * DEG_TO_RAD, mm);
    const ref = nedFromGeometry(45 * DEG_TO_RAD, 30 * DEG_TO_RAD);
    const bm = (v: ArrayLike<number>) => String.raw`\begin{pmatrix}${[0, 1, 2].map((r) => [0, 1, 2].map((c) => Number(v[3 * r + c]).toFixed(6)).join(' & ')).join(String.raw` \\ `)}\end{pmatrix}`;
    steps.push(
      tr(String.raw`C_{NED/ECEF}(45^\circ\text{N},30^\circ\text{E}) = ${bm(mm)}\quad(\text{lignes : Nord, Est, Bas})`, String.raw`C_{NED/ECEF}(45^\circ\text{N},30^\circ\text{E}) = ${bm(mm)}\quad(\text{rows: North, East, Down})`),
      tr(String.raw`\text{Construction géométrique (tangentes et normale de l'ellipsoïde) : } ${bm(ref)}`, String.raw`\text{Geometric construction (ellipsoid tangents and normal): } ${bm(ref)}`),
    );
  }
  const rows: VerifRow[] = [
    rowMax(tr('g à 45° : calcul à la main (Somigliana) contre noyau', 'g at 45°: hand calculation (Somigliana) vs kernel'), geff - gS, 2e-4, 'm/s²'),
    rowMax(tr('J₂ : −√5·C̄₂,₀ (V1) contre le noyau (GRS 80), écart relatif', 'J₂: −√5·C̄₂,₀ (V1) vs kernel (GRS 80), relative error'), (WGS84_J2 - j2g) / j2g, 1e-6, tr('(relatif)', '(relative)')),
    rowMax(tr('k : recalculé à la main contre k imprimé (tableau 3.4), écart relatif', 'k: recomputed by hand vs printed k (table 3.4), relative error'), (kd - WGS84_PRIMARY.k) / WGS84_PRIMARY.k, 1e-7, tr('(relatif)', '(relative)')),
    { label: tr('Vitesse Est de premier ordre, à la main', 'First-order East velocity, by hand'), value: `${sci(vE, 4)} m/s`, reference: tr('à comparer à l\'épreuve « chute libre »', 'to be compared with the “free fall” test'), verdict: 'info' },
  ];
  return finish('terre-calcul-main', t0, rows, [], steps);
}

import { NASA_RUNNERS, getNasaEnvelope } from './verification_runs_nasa.js';
import { ATMOSPHERE_RUNNERS } from './verification_runs_atmosphere.js';
import { MOUVEMENT_RUNNERS } from './verification_runs_mouvement.js';
import { FORCES_RUNNERS } from './verification_runs_forces.js';
import { MOTEUR_RUNNERS } from './verification_runs_moteur.js';
import { CGCP_RUNNERS } from './verification_runs_cgcp.js';
import { FLEXION_RUNNERS } from './verification_runs_flexion.js';
import { BALLOTTEMENT_RUNNERS } from './verification_runs_ballottement.js';
import { TAIL_WAGS_DOG_RUNNERS } from './verification_runs_tail_wags_dog.js';
import { ACTIONNEUR_RUNNERS } from './verification_runs_actionneur.js';
import { REGULATEUR_RUNNERS } from './verification_runs_regulateur.js';
import { CAPTEUR_RUNNERS } from './verification_runs_capteur.js';
import { PAS_DE_TIR_RUNNERS } from './verification_runs_pas_de_tir.js';
import { MARGES_RUNNERS } from './verification_runs_marges.js';
import { VENT_RUNNERS } from './verification_runs_vent.js';
import { STATEFLOW_RUNNERS } from './verification_runs_stateflow.js';
import { RETOUR_RUNNERS } from './verification_runs_retour.js';
import { MONTECARLO_RUNNERS } from './verification_runs_montecarlo.js';
import { TWD2_RUNNERS } from './verification_runs_twd2.js';
import { COUPLAGE_RUNNERS } from './verification_runs_couplage.js';
import { BANC_RUNNERS } from './verification_runs_banc.js';
import { PADSTAB_RUNNERS } from './verification_runs_padstab.js';
import { ORBITE_RUNNERS } from './verification_runs_orbite.js';
import { GAINS_RUNNERS } from './verification_runs_gains.js';
import { RESEAU_RUNNERS } from './verification_runs_reseau.js';

export const VERIFICATION_RUNNERS: Record<string, () => VerifResult> = {
  ...NASA_RUNNERS,
  ...ATMOSPHERE_RUNNERS,
  ...MOUVEMENT_RUNNERS,
  ...FORCES_RUNNERS,
  ...MOTEUR_RUNNERS,
  ...CGCP_RUNNERS,
  ...FLEXION_RUNNERS,
  ...BALLOTTEMENT_RUNNERS,
  ...TAIL_WAGS_DOG_RUNNERS,
  ...ACTIONNEUR_RUNNERS,
  ...REGULATEUR_RUNNERS,
  ...CAPTEUR_RUNNERS,
  ...PAS_DE_TIR_RUNNERS,
  ...MARGES_RUNNERS,
  ...VENT_RUNNERS,
  ...STATEFLOW_RUNNERS,
  ...RETOUR_RUNNERS,
  ...MONTECARLO_RUNNERS,
  ...TWD2_RUNNERS,
  ...COUPLAGE_RUNNERS,
  ...BANC_RUNNERS,
  ...PADSTAB_RUNNERS,
  ...ORBITE_RUNNERS,
  ...GAINS_RUNNERS,
  ...RESEAU_RUNNERS,
  'int-orbite-rk4': runIntegrationOrbit,
  'int-calcul-main': runIntegrationHand,
  'terre-constantes': runEarthConstants,
  'terre-geodesie': runGeodesy,
  'terre-matrice-ned': runNedMatrix,
  'terre-gravite-j2': runEarthGravity,
  'terre-precession-j2': runNodalPrecession,
  'terre-coriolis-chute': runCoriolisDrop,
  'terre-calcul-main': runEarthHand,
};
